import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuizEditorPage } from '@/features/teacher/QuizEditorPage';

const question = (qid: string, text: string) => ({ qid, sourceQuestionId: 's1', question: text, options: [{ id: 'A', text: 'Two' }, { id: 'B', text: 'Three' }], correctOptionId: 'A', explanation: 'Subtract one from both sides to get two.', topic: 'Equations', difficulty: 'Easy', marks: 1 });
const quiz = {
  id: 'z1', title: 'Algebra check', subjectName: 'Mathematics', language: 'English', difficulty: 'Medium', marksPerQuestion: 1, negativeMarking: 0, durationMinutes: null, maxAttempts: 1, immediateFeedback: false, showCorrectAnswers: true, displayMode: 'one',
  passingPercentage: 40, navigationPolicy: 'free', requireFullscreen: false, violationPolicy: 'WARNING_ONLY', violationLimit: 3, recoveryPolicy: 'ALLOW_RESUME', status: 'draft', hasUnpublishedChanges: true, latestVersion: 0, assignments: [],
  questions: [question('q1', 'Solve x + 1 = 3. What is x?'), question('q2', 'Solve x + 2 = 5. What is x?')],
};

describe('quiz editor: check answer', () => {
  let confirmed: unknown;
  beforeEach(() => {
    document.cookie = 'tp_csrf=test';
    confirmed = undefined;
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init: RequestInit = {}) => {
        const p = new URL(input, 'http://localhost').pathname;
        if (p === '/api/teacher/lookups') return json(200, { data: { classes: [], subjects: [], aiConfigured: true, aiProvider: 'mock' } });
        if (p === '/api/teacher/quizzes/z1') return json(200, { data: { quiz } });
        if (p === '/api/teacher/quizzes/z1/answer-checks') return json(200, { data: { items: [{ qid: 'q1', status: 'agrees' }, confirmed ? { qid: 'q2', status: 'confirmed' } : { qid: 'q2', status: 'differs', solvedOptionId: 'B' }] } });
        if (p === '/api/teacher/quizzes/z1/questions/q2/confirm-answer') {
          confirmed = JSON.parse(init.body as string);
          return json(200, { data: { qid: 'q2', status: 'confirmed' } });
        }
        return json(404, { error: { code: 'NOT_FOUND', message: p } });
      }),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
  const renderPage = async () => {
    const router = createMemoryRouter([{ path: '/teacher/quizzes/:id', element: <QuizEditorPage /> }], { initialEntries: ['/teacher/quizzes/z1'] });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByText(/got B, not A/);
    return within(screen.getByRole('article', { name: 'Question 2' }));
  };

  it('shows where the check disagrees and lets the teacher confirm', async () => {
    const second = await renderPage();
    expect(screen.getByText('Mostly true/false')).toBeTruthy(); // both questions have two options; only a notice
    expect(within(screen.getByRole('article', { name: 'Question 1' })).getByText('Answer checked')).toBeTruthy();
    await userEvent.setup().click(second.getByRole('button', { name: 'Confirm A is correct' }));
    await waitFor(() => expect(second.getByText('Answer confirmed')).toBeTruthy());
    expect(confirmed).toEqual({ correctOptionId: 'A' });
    expect(second.queryByText(/got B, not A/)).toBeNull();
  });

  it('hides the stored check once the question is edited', async () => {
    const second = await renderPage();
    await userEvent.setup().click(second.getByLabelText('Mark option B correct'));
    expect(second.queryByText(/We solved this question separately/)).toBeNull();
  });
});
