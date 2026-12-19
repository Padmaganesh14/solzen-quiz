import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalFeedbackPanel } from '@/features/student/feedbackUi';
import { StudentQuizPage, StudentResultPage } from '@/features/student/pages';

type Call = { method: string; path: string; search: string; body: any };

const quizInfo = {
  quiz: {
    id: 'a1', title: 'Algebra final', subjectName: 'Mathematics', startAt: '2026-01-01T09:00:00Z', dueAt: '2026-01-01T11:00:00Z', questionCount: 2, totalMarks: 4, marksPerQuestion: 2, uniformMarks: true,
    durationMinutes: 30, maxAttempts: 1, attemptsUsed: 0, negativeMarking: 0, immediateFeedback: false, showCorrectAnswers: true, passingPercentage: null, passingMarks: null,
    navigationPolicy: 'free', requireFullscreen: false, violationPolicy: 'WARNING_ONLY', violationLimit: 3, recoveryPolicy: 'ALLOW_RESUME', feedbackMode: 'END_OF_QUIZ', status: 'available', canStart: true,
  },
  attempts: [],
};
const question = (qid: string, text: string) => ({ qid, question: text, options: [{ id: 'A', text: 'Two' }, { id: 'B', text: 'Three' }], topic: 'Linear equations', marks: 2, selectedOptionId: null, locked: false, markedForReview: false, confidence: null, language: 'en' });
const attemptView = {
  attemptId: 'att1', status: 'in_progress', title: 'Algebra final', subjectName: 'Mathematics', attemptNumber: 1, maxAttempts: 1, deadlineAt: '2026-01-01T09:30:00Z', serverNow: '2026-01-01T09:00:00Z', remainingMs: 30 * 60_000,
  durationMinutes: 30, displayMode: 'one', immediateFeedback: false, negativeMarking: 0, totalMarks: 4, currentIndex: 0, violationCount: 0, navigationPolicy: 'free', requireFullscreen: false,
  violationPolicy: 'WARNING_ONLY', violationLimit: 3, recoveryPolicy: 'ALLOW_RESUME', passingPercentage: null, feedbackMode: 'END_OF_QUIZ',
  questions: [question('q1', 'Solve x + 1 = 3. What is x?'), question('q2', 'Solve 2x = 6. What is x?')],
};
const session = (key: string) => ({ attemptId: 'att1', resumed: false, status: 'in_progress', deadlineAt: attemptView.deadlineAt, serverNow: attemptView.serverNow, remainingMs: 30 * 60_000, sessionKey: key });

const personal = {
  rightSure: { case: 'right_sure', confidence: 'sure', language: 'en', source: 'ai', verdict: 'Correct. The answer is B.', tip: { type: 'self_check', text: 'Self-check: put 2 back into the equation.' } },
  wrongSure: {
    case: 'wrong_sure', confidence: 'sure', language: 'en', source: 'ai', verdict: 'Not quite. The answer is B.',
    explanation: { thinking: 'You subtracted on the wrong side.', idea: 'Do the same to both sides.', workedStep: '2x = 6, so x = 3.' },
    revise: 'Revise solving one-step equations.',
    check: { question: 'Solve x + 4 = 9.', language: 'en', options: [{ id: 'A', text: '5' }, { id: 'B', text: '13' }, { id: 'C', text: '4' }, { id: 'D', text: '9' }] },
  },
};
const result = (lang: string, answered = false) => ({
  attempt: { id: 'att1', assignmentId: 'a1', title: 'Algebra final', subjectName: 'Mathematics', attemptNumber: 1, submittedAt: '2026-01-01T09:20:00Z', timeTakenSeconds: 600, autoSubmitted: false, submissionReason: 'manual', terminated: false, terminationReason: null, violationCount: 0, score: 2, maxScore: 4, percentage: 50, passingPercentage: null, passed: null, correctCount: 1, incorrectCount: 1, unansweredCount: 0, negativeMarking: 0, showCorrectAnswers: true, feedbackMode: 'END_OF_QUIZ' },
  topics: [], strengths: [], revisionTopics: [], previousAttempts: [], feedbackLanguage: lang,
  questions: [
    { ...question('q1', 'Solve x + 1 = 3. What is x?'), selectedOptionId: 'B', feedback: { isCorrect: true, marksAwarded: 2, correctOptionId: 'B', explanation: 'x = 2.', personal: lang === 'ta' ? { ...personal.rightSure, language: 'ta', verdict: 'சரி. விடை B.', tip: { type: 'self_check', text: 'சுய சோதனை: விடையை மீண்டும் பொருத்துங்கள்.' } } : personal.rightSure } },
    { ...question('q2', 'Solve 2x = 6. What is x?'), selectedOptionId: 'A', feedback: { isCorrect: false, marksAwarded: 0, correctOptionId: 'B', explanation: 'x = 3.', personal: { ...personal.wrongSure, check: { ...personal.wrongSure.check, ...(lang === 'ta' && !answered ? { language: 'ta', question: 'x + 5 = 9 எனில் x என்ன?', options: ['1', '2', '3', '4'].map((t, i) => ({ id: 'ABCD'[i], text: `விடை ${t}` })) } : {}), ...(answered ? { answered: { selectedOptionId: 'A', isCorrect: true, correctOptionId: 'A', explanation: '9 − 4 = 5.' } } : {}) } } } },
  ],
});

function stubApi() {
  const calls: Call[] = [];
  let checked = false;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const method = init.method ?? 'GET';
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, path: url.pathname, search: url.search, body });
      const p = url.pathname;
      if (p === '/api/auth/csrf') return json(200, { data: {} });
      if (p === '/api/student/quizzes/a1' && method === 'GET') return json(200, { data: quizInfo });
      if (p === '/api/student/quizzes/a1/start') return json(201, { data: session(body.sessionKey) });
      if (p === '/api/student/attempts/att1/resume') return json(200, { data: session(body.sessionKey) });
      if (p === '/api/student/attempts/att1' && method === 'GET') return json(200, { data: attemptView });
      if (p === '/api/student/attempts/att1/translations') return json(200, { data: { language: 'ta', missing: 1, items: { q1: { question: 'x + 1 = 3 எனில் x என்ன?', options: [{ id: 'A', text: 'இரண்டு' }, { id: 'B', text: 'மூன்று' }] } } } });
      if (p === '/api/student/attempts/att1/answers') {
        const q = attemptView.questions.find((x) => x.qid === body.questionId)!;
        return json(200, { data: { stale: false, question: { ...q, selectedOptionId: body.selectedOptionId, confidence: body.confidence ?? null, language: body.language ?? 'en' } } });
      }
      if (p === '/api/student/attempts/att1/result') return json(200, { data: result(url.searchParams.get('lang') ?? 'en', checked) });
      if (p === '/api/student/attempts/att1/check') {
        checked = true;
        return json(200, { data: { selectedOptionId: body.selectedOptionId, isCorrect: true, correctOptionId: 'A', explanation: '9 − 4 = 5.', alreadyAnswered: false, language: 'en' } });
      }
      return json(404, { error: { code: 'NOT_FOUND', message: `Unexpected ${method} ${p}` } });
    }),
  );
  return calls;
}

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: '/student/quizzes/:id', element: <StudentQuizPage /> },
      { path: '/student/results/:attemptId', element: <StudentResultPage /> },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const saves = (calls: Call[]) => calls.filter((c) => c.path.endsWith('/answers'));

describe('attempt: how sure, and Read in Tamil', () => {
  beforeEach(() => {
    document.cookie = 'tp_csrf=test';
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('asks how sure the student is after an answer and saves it with the answer', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderAt('/student/quizzes/a1');
    await screen.findByText('Algebra final');
    await user.click(screen.getByLabelText(/I have read and accept/));
    await user.click(screen.getByRole('button', { name: 'Enter examination' }));
    await screen.findByText('Solve x + 1 = 3. What is x?');

    expect(screen.queryByText('How sure are you?')).toBeNull(); // only after answering
    await user.click(screen.getByLabelText(/Three/));
    await screen.findByText('How sure are you?');
    await waitFor(() => expect(saves(calls)).toHaveLength(1));
    expect(saves(calls)[0].body).toMatchObject({ questionId: 'q1', selectedOptionId: 'B', confidence: null, language: 'en', timeMs: expect.any(Number) });

    await user.click(screen.getByLabelText('Guessed'));
    await waitFor(() => expect(saves(calls)).toHaveLength(2));
    expect(saves(calls)[1].body).toMatchObject({ questionId: 'q1', selectedOptionId: 'B', confidence: 'guessed' });
    expect((screen.getByLabelText('Guessed') as HTMLInputElement).checked).toBe(true);

    // A different answer asks again.
    await user.click(screen.getByLabelText(/Two/));
    await waitFor(() => expect(saves(calls)).toHaveLength(3));
    expect(saves(calls)[2].body).toMatchObject({ selectedOptionId: 'A', confidence: null });
    expect((screen.getByLabelText('Guessed') as HTMLInputElement).checked).toBe(false);
  });

  it('shows the question in Tamil, records the language, and says when Tamil is not ready', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderAt('/student/quizzes/a1');
    await screen.findByText('Algebra final');
    await user.click(screen.getByLabelText(/I have read and accept/));
    await user.click(screen.getByRole('button', { name: 'Enter examination' }));
    await screen.findByText('Solve x + 1 = 3. What is x?');

    await user.click(screen.getByRole('button', { name: 'தமிழில் படிக்க' }));
    const heading = await screen.findByText('x + 1 = 3 எனில் x என்ன?');
    expect(heading.getAttribute('lang')).toBe('ta');
    expect(calls.some((c) => c.path.endsWith('/translations') && c.search === '?lang=ta')).toBe(true);
    await user.click(screen.getByLabelText(/மூன்று/));
    await waitFor(() => expect(saves(calls)).toHaveLength(1));
    expect(saves(calls)[0].body).toMatchObject({ questionId: 'q1', selectedOptionId: 'B', language: 'ta' });

    // Question 2 has no Tamil yet: English stays, with a note.
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('Solve 2x = 6. What is x?');
    await user.click(screen.getByRole('button', { name: 'தமிழில் படிக்க' }));
    expect(await screen.findByText(/Tamil isn’t ready for this question yet/)).toBeTruthy();
    expect(screen.getByText('Solve 2x = 6. What is x?')).toBeTruthy();
    // It was read in English, so that is what is recorded.
    await user.click(screen.getByLabelText(/Three/));
    await waitFor(() => expect(saves(calls)).toHaveLength(2));
    expect(saves(calls)[1].body).toMatchObject({ questionId: 'q2', language: 'en' });
  });

  it('records Tamil for an answered question once the Tamil text arrives', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderAt('/student/quizzes/a1');
    await screen.findByText('Algebra final');
    await user.click(screen.getByLabelText(/I have read and accept/));
    await user.click(screen.getByRole('button', { name: 'Enter examination' }));
    await user.click(await screen.findByLabelText(/Three/));
    await waitFor(() => expect(saves(calls)).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'தமிழில் படிக்க' }));
    await screen.findByText('x + 1 = 3 எனில் x என்ன?');
    await waitFor(() => expect(saves(calls).at(-1)!.body).toMatchObject({ questionId: 'q1', selectedOptionId: 'B', language: 'ta' }));
  });
});

describe('result: personalised feedback', () => {
  beforeEach(() => {
    document.cookie = 'tp_csrf=test';
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('does not carry a Check yourself choice over to the other language’s question', async () => {
    stubApi();
    const user = userEvent.setup();
    renderAt('/student/results/att1');
    const button = (name: string) => within(screen.getByRole('region', { name: 'Check yourself' })).getByRole('button', { name }) as HTMLButtonElement;
    await user.click(within(await screen.findByRole('region', { name: 'Check yourself' })).getByLabelText(/13/));
    expect(button('Check').disabled).toBe(false);
    await user.click(screen.getByRole('button', { name: 'தமிழ்' }));
    await screen.findByText('x + 5 = 9 எனில் x என்ன?');
    expect(button('சரிபார்').disabled).toBe(true);
  });

  it('shows the wrong idea behind the chosen option until the full feedback is ready', () => {
    const interim = { case: 'wrong_sure' as const, confidence: 'sure' as const, language: 'en' as const, source: 'interim' as const, verdict: 'Not quite. The answer is B.', wrongIdea: 'adds instead of subtracting', revise: 'Revise Linear equations.' };
    render(<QueryClientProvider client={new QueryClient()}><PersonalFeedbackPanel fb={interim} attemptId="att1" qid="q2" /></QueryClientProvider>);
    expect(screen.getByText('Not quite. The answer is B.')).toBeTruthy();
    expect(screen.getByText('Adds instead of subtracting')).toBeTruthy();
    expect(screen.getByText('Revise Linear equations.')).toBeTruthy();
  });

  it('shows each case, switches to Tamil, and answers Check yourself once', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderAt('/student/results/att1');

    expect(await screen.findByText('Correct. The answer is B.')).toBeTruthy();
    expect(screen.getByText('Self-check: put 2 back into the equation.')).toBeTruthy();
    expect(screen.getByText('Not quite. The answer is B.')).toBeTruthy();
    for (const t of ['Your thinking', 'The idea', 'Worked step', 'Check yourself', 'Next']) expect(screen.getAllByText(t).length).toBeGreaterThan(0);
    expect(screen.getByText('You subtracted on the wrong side.')).toBeTruthy();
    expect(screen.getByText('Revise solving one-step equations.')).toBeTruthy();

    const check = screen.getByRole('region', { name: 'Check yourself' });
    const btn = within(check).getByRole('button', { name: 'Check' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    await user.click(within(check).getByLabelText(/5/));
    await user.click(btn);
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/check'))).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/check'))!.body).toEqual({ questionId: 'q2', selectedOptionId: 'A', language: 'en' });
    expect(await screen.findByText('9 − 4 = 5.')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Check yourself' })).queryByRole('button', { name: 'Check' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'தமிழ்' }));
    const verdict = await screen.findByText('சரி. விடை B.');
    expect(verdict.closest('[lang="ta"]')).toBeTruthy();
    expect(calls.some((c) => c.path.endsWith('/result') && c.search === '?lang=ta')).toBe(true);
  });
});
