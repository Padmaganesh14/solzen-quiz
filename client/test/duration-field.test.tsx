import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuizBuilderPage } from '@/features/teacher/QuizBuilderPage';

function stubApi() {
  const saved: any[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const p = new URL(input, 'http://localhost').pathname;
      if (p === '/api/auth/csrf') return json(200, { data: {} });
      if (p === '/api/teacher/lookups') return json(200, { data: { classes: [], subjects: [], aiConfigured: true, aiProvider: 'gemini' } });
      if (p === '/api/teacher/materials') return json(200, { data: { items: [] } });
      if (p === '/api/teacher/quizzes' && init.method === 'POST') {
        saved.push(JSON.parse(init.body as string));
        return json(201, { data: { quiz: { id: 'q1' } } });
      }
      return json(404, { error: { code: 'NOT_FOUND', message: p } });
    }),
  );
  return saved;
}

async function setup() {
  const saved = stubApi();
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/c']}>
        <Routes>
          <Route path="/c" element={<QuizBuilderPage />} />
          <Route path="/teacher/quizzes/:id/edit" element={<p>Editor</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await user.type(screen.getByLabelText(/Quiz title/), 'Timed quiz');
  await waitFor(() => expect(screen.getByRole('option', { name: 'Python Programming' })).toBeTruthy());
  await user.selectOptions(screen.getByLabelText(/Subject/), 'Python Programming');
  return { user, saved };
}

describe('Examination duration field', () => {
  beforeEach(() => {
    document.cookie = 'tp_csrf=test';
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('offers presets and saves the chosen duration', async () => {
    const { user, saved } = await setup();
    const select = screen.getByLabelText('Duration') as HTMLSelectElement;
    expect(select.value).toBe('none');
    for (const m of [10, 15, 30, 45, 60]) expect(screen.getByRole('option', { name: `${m} minutes` })).toBeTruthy();
    await user.selectOptions(select, '45');
    await user.click(screen.getByRole('button', { name: /Write questions manually/ }));
    await screen.findByText('Editor');
    expect(saved[0].settings.durationMinutes).toBe(45);
  });

  it('accepts a custom duration', async () => {
    const { user, saved } = await setup();
    await user.selectOptions(screen.getByLabelText('Duration'), 'custom');
    const custom = screen.getByLabelText('Custom duration (minutes)');
    await user.clear(custom);
    await user.type(custom, '25');
    await user.click(screen.getByRole('button', { name: /Write questions manually/ }));
    await screen.findByText('Editor');
    expect(saved[0].settings.durationMinutes).toBe(25);
  });
});
