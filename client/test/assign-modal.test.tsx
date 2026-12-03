import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AssignModal } from '@/features/teacher/QuizEditorPage';

type Call = { method: string; path: string; body: any };

function stubApi(classes: Array<{ id: string; name: string; subjectIds: string[]; studentCount: number }>, lookupsStatus = 200) {
  const calls: Call[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const method = init.method ?? 'GET';
      calls.push({ method, path: url.pathname, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      if (url.pathname === '/api/auth/csrf') return json(200, { data: {} });
      if (url.pathname === '/api/teacher/lookups') return lookupsStatus === 200 ? json(200, { data: { classes, subjects: [], aiConfigured: true, aiProvider: 'mock' } }) : json(lookupsStatus, { error: { code: 'ERROR', message: 'Lookup failed' } });
      if (url.pathname === '/api/teacher/quizzes/quiz1/assign') return json(201, { data: { id: 'as1', assigned: 2, skipped: 0 } });
      return json(404, { error: { code: 'NOT_FOUND', message: `Unexpected ${method} ${url.pathname}` } });
    }),
  );
  return calls;
}

function renderModal(onClose = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AssignModal quizId="quiz1" title="Algebra check" open onClose={onClose} />
    </QueryClientProvider>,
  );
  return onClose;
}

describe('Assign quiz modal', () => {
  beforeEach(() => {
    document.cookie = 'tp_csrf=test';
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('lists the teacher’s classes and assigns the whole class', async () => {
    const calls = stubApi([{ id: 'c1', name: 'Grade 9 – A', subjectIds: [], studentCount: 2 }]);
    const user = userEvent.setup();
    const onClose = renderModal();
    const select = (await screen.findByLabelText('Class')) as HTMLSelectElement;
    await waitFor(() => expect(screen.getByRole('option', { name: 'Grade 9 – A (2 students)' })).toBeTruthy());
    await user.selectOptions(select, 'c1');
    await user.click(screen.getByRole('button', { name: 'Assign' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const assign = calls.find((c) => c.path.endsWith('/assign'))!;
    expect(assign.body).toMatchObject({ classId: 'c1', startAt: expect.any(String), dueAt: expect.any(String) });
    expect(assign.body.studentIds).toBeUndefined();
  });

  it('explains an empty class list instead of showing a silent empty dropdown', async () => {
    stubApi([]);
    renderModal();
    expect(await screen.findByText('You aren’t assigned to any classes yet')).toBeTruthy();
    expect((screen.getByLabelText('Class') as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Assign' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows a load error with a retry', async () => {
    stubApi([], 500);
    renderModal();
    expect(await screen.findByText('Couldn’t load your classes')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('blocks assigning a class with no students', async () => {
    stubApi([{ id: 'c1', name: 'Empty class', subjectIds: [], studentCount: 0 }]);
    const user = userEvent.setup();
    renderModal();
    await waitFor(() => expect(screen.getByRole('option', { name: 'Empty class (0 students)' })).toBeTruthy());
    await user.selectOptions(screen.getByLabelText('Class'), 'c1');
    expect(screen.getByText('This class has no students enrolled yet')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Assign' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
