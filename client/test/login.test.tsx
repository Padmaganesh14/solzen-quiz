import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { Role } from '@portal/shared';
import { AuthProvider } from '@/lib/auth';
import { LoginPage } from '@/features/auth/LoginPage';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const Where = () => <p data-testid="where">{useLocation().pathname}</p>;

let loginReply: () => Response;
let sent: Array<Record<string, unknown>>;

beforeEach(() => {
  sent = [];
  document.cookie = 'tp_csrf=test-token';
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/auth/login')) {
      sent.push(JSON.parse(String(init?.body)));
      return loginReply();
    }
    if (url.includes('/auth/csrf')) return json(200, { data: { csrfToken: 'test-token' } });
    return json(401, { error: { code: 'UNAUTHORIZED', message: 'Sign in' } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <MemoryRouter>
          <Routes>
            <Route path="/" element={<LoginPage />} />
            <Route path="*" element={<Where />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return screen.findByLabelText(/^username/i);
}

async function signIn() {
  const user = userEvent.setup();
  await user.type(await open(), 'some.user');
  await user.type(screen.getByLabelText(/^password/i), 'Secret12345');
  await user.click(screen.getByRole('button', { name: 'Login' }));
}

describe('login page', () => {
  it('asks only for a username and password, with no account type', async () => {
    await open();
    expect(screen.queryByText(/signing in as/i)).toBeNull();
    expect(screen.queryByRole('listbox', { hidden: true })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([expect.stringMatching(/show password/i), 'Login']);
  });

  it.each<[Role, string]>([
    ['student', '/student/dashboard'],
    ['teacher', '/teacher/dashboard'],
    ['institution', '/institution/dashboard'],
    ['admin', '/admin/dashboard'],
  ])('sends a %s to %s using the role in the server response', async (role, home) => {
    loginReply = () => json(200, { data: { user: { id: '1', fullName: 'Some User', username: 'some.user', role, mustChangePassword: false } } });
    await signIn();
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(home));
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty('role');
  });

  it('shows the server message and stays on the page when the details are wrong', async () => {
    loginReply = () => json(401, { error: { code: 'UNAUTHORIZED', message: 'Invalid username or password' } });
    await signIn();
    expect((await screen.findByRole('alert')).textContent).toContain('Invalid username or password');
    expect(screen.queryByTestId('where')).toBeNull();
  });
});
