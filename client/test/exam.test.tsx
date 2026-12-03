import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { StudentQuizPage } from '@/features/student/pages';
import { AnswerSaver } from '@/features/student/examSession';

type Call = { method: string; path: string; body: any; headers: Record<string, string> };

const quizInfo = {
  quiz: {
    id: 'a1', title: 'Algebra final', subjectName: 'Mathematics', startAt: '2026-01-01T09:00:00Z', dueAt: '2026-01-01T11:00:00Z', questionCount: 2, totalMarks: 4, marksPerQuestion: 2, uniformMarks: true,
    durationMinutes: 30, maxAttempts: 1, attemptsUsed: 0, negativeMarking: 0.5, immediateFeedback: false, showCorrectAnswers: true, passingPercentage: 50, passingMarks: 2,
    navigationPolicy: 'free', requireFullscreen: false, violationPolicy: 'TERMINATE_ATTEMPT', violationLimit: 3, recoveryPolicy: 'ALLOW_RESUME', feedbackMode: 'END_OF_QUIZ', status: 'available', canStart: true,
  },
  attempts: [],
};
const question = (qid: string, text: string) => ({ qid, question: text, options: [{ id: 'A', text: 'Two' }, { id: 'B', text: 'Three' }], topic: 'Linear equations', marks: 2, selectedOptionId: null, locked: false, markedForReview: false });
const attemptView = {
  attemptId: 'att1', status: 'in_progress', title: 'Algebra final', subjectName: 'Mathematics', attemptNumber: 1, maxAttempts: 1, deadlineAt: '2026-01-01T09:30:00Z', serverNow: '2026-01-01T09:00:00Z', remainingMs: 30 * 60_000,
  durationMinutes: 30, displayMode: 'one', immediateFeedback: false, negativeMarking: 0.5, totalMarks: 4, currentIndex: 0, violationCount: 0, navigationPolicy: 'free', requireFullscreen: false,
  violationPolicy: 'TERMINATE_ATTEMPT', violationLimit: 3, recoveryPolicy: 'ALLOW_RESUME', passingPercentage: 50, feedbackMode: 'END_OF_QUIZ',
  questions: [question('q1', 'Solve x + 1 = 3. What is x?'), question('q2', 'Solve 2x = 6. What is x?')],
};
const session = (over: object = {}) => ({ attemptId: 'att1', resumed: false, status: 'in_progress', deadlineAt: attemptView.deadlineAt, serverNow: attemptView.serverNow, remainingMs: 30 * 60_000, ...over });

function stubApi(opts: { violation?: object } = {}) {
  const calls: Call[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const method = init.method ?? 'GET';
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
      calls.push({ method, path: url.pathname, body, headers });
      const p = url.pathname;
      if (p === '/api/auth/csrf') return json(200, { data: {} });
      if (p === '/api/student/quizzes/a1' && method === 'GET') return json(200, { data: quizInfo });
      if (p === '/api/student/quizzes/a1/start') return json(201, { data: session({ sessionKey: body.sessionKey }) });
      if (p === '/api/student/attempts/att1/resume') return json(200, { data: session({ sessionKey: body.sessionKey }) });
      if (p === '/api/student/attempts/att1' && method === 'GET') return json(200, { data: attemptView });
      if (p === '/api/student/attempts/att1/answers') return json(200, { data: { stale: false, question: { ...question(body.questionId, 'x'), question: attemptView.questions.find((q) => q.qid === body.questionId)!.question, selectedOptionId: body.selectedOptionId } } });
      if (p === '/api/student/attempts/att1/violations') return json(200, { data: opts.violation ?? { recorded: true, violationCount: 1, violationLimit: 3, policy: 'TERMINATE_ATTEMPT', terminated: false, message: 'Warning 1 of 3: Examination page hidden.' } });
      return json(404, { error: { code: 'NOT_FOUND', message: `Unexpected ${method} ${p}` } });
    }),
  );
  return calls;
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // useBlocker needs a data router.
  const router = createMemoryRouter(
    [
      { path: '/student/quizzes/:id', element: <StudentQuizPage /> },
      { path: '/student/results/:attemptId', element: <p>Result page</p> },
    ],
    { initialEntries: ['/student/quizzes/a1'] },
  );
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

async function enterExam(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByText('Algebra final');
  await user.click(screen.getByLabelText(/I have read and accept/));
  await user.click(screen.getByRole('button', { name: 'Enter examination' }));
  return screen.findByText('Solve x + 1 = 3. What is x?');
}

describe('examination flow', () => {
  beforeEach(() => {
    document.cookie = 'tp_csrf=test';
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shows the configured instructions and starts nothing until the student accepts', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Algebra final');
    for (const text of ['Mathematics', '30 min', '−0.5 per wrong answer', '50% (2 marks)', '0 of 1 used']) expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByText(/Answers and explanations are shown after you submit/)).toBeTruthy();
    expect(screen.getByText(/After 3 violations the examination ends/)).toBeTruthy();
    const enter = screen.getByRole('button', { name: 'Enter examination' }) as HTMLButtonElement;
    expect(enter.disabled).toBe(true);
    await user.click(enter);
    expect(calls.some((c) => c.path.endsWith('/start'))).toBe(false);

    await user.click(screen.getByLabelText(/I have read and accept/));
    await user.click(enter);
    await screen.findByText('Solve x + 1 = 3. What is x?');
    const start = calls.filter((c) => c.path.endsWith('/start'));
    expect(start).toHaveLength(1);
    expect(start[0].body).toEqual({ sessionKey: expect.stringMatching(/^[0-9a-f]{48}$/), acceptInstructions: true });
    // The exam page re-attaches with the same in-memory key, so the server sees the same page, not a reload.
    const resume = calls.find((c) => c.path.endsWith('/resume'))!;
    expect(resume.body.sessionKey).toBe(start[0].body.sessionKey);
    expect(screen.getByRole('timer').textContent).toMatch(/30:00|29:5\d/);
  });

  it('autosaves answers with the session key and a sequence number', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await enterExam(user);
    const key = calls.find((c) => c.path.endsWith('/start'))!.body.sessionKey;
    await user.click(screen.getByLabelText(/Three/));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/answers'))).toBe(true));
    const save = calls.find((c) => c.path.endsWith('/answers'))!;
    expect(save.method).toBe('PUT');
    expect(save.headers['x-exam-session']).toBe(key);
    expect(save.body).toMatchObject({ questionId: 'q1', selectedOptionId: 'B', seq: expect.any(Number) });
    expect(save.body).not.toHaveProperty('isCorrect');
    expect((await screen.findAllByText('All answers saved')).length).toBeGreaterThan(0);
  });

  it('reports a hidden page and leaves when the server ends the examination', async () => {
    const calls = stubApi({ violation: { recorded: true, violationCount: 3, violationLimit: 3, policy: 'TERMINATE_ATTEMPT', terminated: true, message: 'Your examination has ended.' } });
    const user = userEvent.setup();
    const router = renderPage();
    await enterExam(user);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => {
      fireEvent(document, new Event('visibilitychange'));
    });
    visibility.mockRestore();
    await waitFor(() => expect(router.state.location.pathname).toBe('/student/results/att1'));
    const v = calls.find((c) => c.path.endsWith('/violations'))!;
    expect(v.body.type).toBe('VISIBILITY_HIDDEN');
    expect(v.headers['x-exam-session']).toBeTruthy();
  });
});

describe('AnswerSaver', () => {
  afterEach(() => vi.useRealTimers());

  it('retries network failures with back-off and sends only the latest choice', async () => {
    vi.useFakeTimers();
    const sent: Array<{ qid: string; selectedOptionId: string | null; seq: number }> = [];
    let fail = 2;
    const statuses: string[] = [];
    const saver = new AnswerSaver(
      async (job) => {
        sent.push(job);
        if (fail-- > 0) throw new ApiError(503, 'SERVER_UNAVAILABLE', 'offline');
        return job.selectedOptionId;
      },
      { status: (s) => statuses.push(s), saved: () => undefined, fatal: () => { throw new Error('not fatal'); } },
    );
    saver.enqueue('q1', 'A');
    await vi.advanceTimersByTimeAsync(0);
    saver.enqueue('q1', 'C'); // changed while offline
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses).toContain('retrying');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(saver.unsaved).toBe(0);
    expect(sent.at(-1)!.selectedOptionId).toBe('C');
    // Sequence numbers only grow, so the server can discard a late retry of an older choice.
    expect(sent.map((j) => j.seq)).toEqual([...sent.map((j) => j.seq)].sort((a, b) => a - b));
    expect(statuses.at(-1)).toBe('saved');
  });

  it('stops retrying and reports when the server refuses the save', async () => {
    const fatal = vi.fn();
    const saver = new AnswerSaver(async () => { throw new ApiError(410, 'EXPIRED', 'Time is up.'); }, { status: () => undefined, saved: () => undefined, fatal });
    saver.enqueue('q1', 'A');
    await waitFor(() => expect(fatal).toHaveBeenCalledTimes(1));
    expect(saver.unsaved).toBe(0);
  });
});
