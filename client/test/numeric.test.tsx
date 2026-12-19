import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StudentQuizPage } from '@/features/student/pages';
import { QuizEditorPage } from '@/features/teacher/QuizEditorPage';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const exam = { navigationPolicy: 'free', requireFullscreen: false, violationPolicy: 'WARNING_ONLY', violationLimit: 3, recoveryPolicy: 'ALLOW_RESUME', passingPercentage: 50 };
const base = { title: 'Lengths', subjectName: 'Mathematics', durationMinutes: 30, maxAttempts: 1, negativeMarking: 0, immediateFeedback: false, showCorrectAnswers: true, ...exam };
const numeric = { qid: 'q1', question: 'How long is the side in cm?', options: [], numeric: { unit: 'cm', unitRequired: true }, topic: 'Length', marks: 2, selectedOptionId: null as string | null, locked: false };
const session = { attemptId: 'att1', resumed: false, status: 'in_progress', deadlineAt: '2026-01-01T09:30:00Z', serverNow: '2026-01-01T09:00:00Z', remainingMs: 1_800_000 };

function show(path: string, at: string, element: React.ReactNode) {
  const router = createMemoryRouter([{ path, element }], { initialEntries: [at] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  document.cookie = 'tp_csrf=test';
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('answering with a number', () => {
  it('shows the unit, saves only a readable number and asks for a missing unit', async () => {
    const saves: Array<string | null> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
      const p = new URL(input, 'http://localhost').pathname;
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      if (p === '/api/student/quizzes/a1' && (init.method ?? 'GET') === 'GET') return json(200, { data: { quiz: { ...base, id: 'a1', startAt: '2026-01-01T09:00:00Z', dueAt: '2026-01-01T11:00:00Z', questionCount: 1, totalMarks: 2, marksPerQuestion: 2, uniformMarks: true, attemptsUsed: 0, passingMarks: 1, feedbackMode: 'END_OF_QUIZ', status: 'available', canStart: true }, attempts: [] } });
      if (/\/(start|resume)$/.test(p)) return json(200, { data: { ...session, sessionKey: body.sessionKey } });
      if (p === '/api/student/attempts/att1') return json(200, { data: { ...base, ...session, attemptNumber: 1, displayMode: 'one', totalMarks: 2, currentIndex: 0, violationCount: 0, feedbackMode: 'END_OF_QUIZ', questions: [numeric] } });
      if (p === '/api/student/attempts/att1/answers') {
        saves.push(body.selectedOptionId);
        return json(200, { data: { stale: false, question: { ...numeric, selectedOptionId: body.selectedOptionId, confidence: body.confidence ?? null } } });
      }
      return json(404, { error: { code: 'NOT_FOUND', message: p } });
    }));
    show('/student/quizzes/:id', '/student/quizzes/a1', <StudentQuizPage />);
    const user = userEvent.setup();
    for (const box of await screen.findAllByRole('checkbox')) await user.click(box);
    await user.click(screen.getByRole('button', { name: 'Enter examination' }));
    const input = await screen.findByRole('textbox', { name: 'How long is the side in cm?' });
    expect(screen.getByText('Write the unit (cm) with your answer.')).toBeTruthy();
    await user.type(input, 'abc');
    expect(screen.getByText(/Enter a number/)).toBeTruthy();
    expect(saves).toEqual([]);
    await user.clear(input);
    await user.type(input, '20');
    expect(screen.getByText('Add the unit, for example 20 cm.')).toBeTruthy();
    await user.type(input, ' cm');
    await waitFor(() => expect(saves.at(-1)).toBe('20 cm'));
    expect((input as HTMLInputElement).value).toBe('20 cm');
    expect(await screen.findByText(/how sure/i)).toBeTruthy(); // confidence is asked as for other questions
    // Text that stops being a number clears the saved answer instead of keeping the old one.
    await user.type(input, '+');
    await waitFor(() => expect(saves.at(-1)).toBeNull());
  });
});

describe('writing a number question', () => {
  it('edits the answer, unit and tolerance, and confirms the exact answer', async () => {
    let patched: any;
    let confirmed: unknown;
    const q = { qid: 'q1', sourceQuestionId: 's1', question: 'How long is the side in cm?', options: [{ id: 'A', text: '20 cm' }], correctOptionId: 'A', numeric: { answer: '20', unit: 'cm' }, explanation: 'Add the two lengths to get 20 cm.', topic: 'Length', difficulty: 'Easy', marks: 1 };
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
      const p = new URL(input, 'http://localhost').pathname;
      if (p === '/api/teacher/lookups') return json(200, { data: { classes: [], subjects: [], aiConfigured: true, aiProvider: 'mock' } });
      if (p.endsWith('/answer-checks')) return json(200, { data: { items: [{ qid: 'q1', status: confirmed ? 'confirmed' : 'differs', solvedValue: '22' }] } });
      if (p.endsWith('/confirm-answer')) { confirmed = JSON.parse(init.body as string); return json(200, { data: {} }); }
      if (p === '/api/teacher/quizzes/z1' && init.method === 'PATCH') { patched = JSON.parse(init.body as string); return json(200, { data: { quiz: {} } }); }
      if (p === '/api/teacher/quizzes/z1') return json(200, { data: { quiz: { ...base, id: 'z1', language: 'English', difficulty: 'Medium', marksPerQuestion: 1, displayMode: 'one', shuffleQuestions: true, status: 'draft', hasUnpublishedChanges: true, latestVersion: 0, assignments: [], questions: [q] } } });
      return json(404, { error: { code: 'NOT_FOUND', message: p } });
    }));
    show('/teacher/quizzes/:id', '/teacher/quizzes/z1', <QuizEditorPage />);
    const user = userEvent.setup();
    await screen.findByText(/got 22, not 20 cm/);
    await user.click(screen.getByRole('button', { name: 'Confirm 20 cm is correct' }));
    await waitFor(() => expect(confirmed).toEqual({ correctOptionId: 'A', numericAnswer: '20 cm' }));

    const card = within(screen.getByRole('article', { name: 'Question 1' }));
    expect(card.queryByRole('radio')).toBeNull();
    expect(screen.queryByText('Mostly true/false')).toBeNull();
    await user.type(card.getByLabelText('Accept a difference of (optional)'), '0.5');
    await user.click(card.getByRole('checkbox', { name: 'Students must write the unit too' }));
    await user.clear(card.getByLabelText('Correct number'));
    await user.type(card.getByLabelText('Correct number'), 'ten');
    expect(card.getByText(/must be a number/)).toBeTruthy();
    await user.clear(card.getByLabelText('Correct number'));
    await user.type(card.getByLabelText('Correct number'), '21');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patched?.questions[0].numeric).toEqual({ answer: '21', unit: 'cm', tolerance: '0.5', unitRequired: true }));
    await user.click(screen.getByRole('button', { name: 'Add question' }));
    expect(within(screen.getByRole('article', { name: 'Question 2' })).getAllByRole('radio')).toHaveLength(4);
  });
});
