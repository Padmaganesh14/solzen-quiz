import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalFeedbackPanel } from '@/features/student/feedbackUi';
import { ExplanationsPage } from '@/features/teacher/ExplanationsPage';

const content = {
  tips: [{ type: 'faster_method', text: 'Tip one.' }, { type: 'trap_to_avoid', text: 'Tip two.' }, { type: 'exam_pattern', text: 'Tip three.' }],
  whyRight: ['Subtract one.', 'You get two.'],
  wrongOptions: [{ optionText: 'Three', thinking: 'You added.', idea: 'Undo the addition.', workedStep: '3 - 1 = 2.' }],
  basics: { idea: 'Balance both sides.', workedStep: '4 - 1 = 3.', buildingBlock: 'Subtraction' },
  check: { question: 'x + 1 = 5?', options: ['1', '2', '3', '4'].map((text, i) => ({ id: 'ABCD'[i], text })), correctOptionId: 'D', explanation: '5 - 1 = 4.' },
  revise: 'Revise equations.',
};
const item = (over: object) => ({ key: 'k1', number: 1, question: 'x + 1 = 3?', options: [{ id: 'A', text: 'Two' }, { id: 'B', text: 'Three' }], correctOptionId: 'A', band: '9-10', language: 'en', state: 'ready', issues: [], reports: 0, edited: false, content, ...over });

type Call = { method: string; path: string; body: any };
let calls: Call[];
let items: unknown[];
beforeEach(() => {
  document.cookie = 'tp_csrf=test';
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const path = new URL(input, 'http://localhost').pathname;
      const method = init.method ?? 'GET';
      calls.push({ method, path, body: init.body ? JSON.parse(init.body as string) : undefined });
      return new Response(JSON.stringify({ data: method === 'GET' ? { title: 'Algebra', items } : {} }), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const wrap = (node: React.ReactNode, path = '/') => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[path]}>{node}</MemoryRouter></QueryClientProvider>);
const renderPage = () => wrap(<Routes><Route path="/teacher/quizzes/:id/explanations" element={<ExplanationsPage />} /></Routes>, '/teacher/quizzes/z1/explanations');

describe('teacher explanations page', () => {
  it('lets a teacher keep a reported explanation', async () => {
    items = [item({ state: 'hidden', reports: 3 }), item({ key: 'k2', number: 2 })];
    renderPage();
    const first = within(await screen.findByRole('article', { name: 'Question 1, English, Class 9-10' }));
    expect(screen.getByText('1 explanation needs you')).toBeTruthy();
    expect(first.getByText('3 reports')).toBeTruthy();
    await userEvent.setup().click(first.getByRole('button', { name: /keep it/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/api/teacher/quizzes/z1/explanations/k1/keep')).toBe(true));
    expect(within(screen.getByRole('article', { name: /Question 2/ })).queryByRole('button', { name: /keep it/ })).toBeNull();
  });

  it('saves an edited draft only when every part is filled in', async () => {
    items = [item({ state: 'needs_review', issues: ['revise: empty'], content: { ...content, revise: '' } })];
    renderPage();
    const user = userEvent.setup();
    expect(await screen.findByText('revise: empty')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.type(screen.getByLabelText('What to revise next'), 'Revise balancing.');
    expect(save.disabled).toBe(false);
    await user.click(save);
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')).toEqual({ method: 'PUT', path: '/api/teacher/quizzes/z1/explanations/k1', body: { ...content, revise: 'Revise balancing.' } }));
  });
});

describe('student report', () => {
  const fb = { case: 'wrong_sure' as const, confidence: 'sure' as const, language: 'en' as const, source: 'ai' as const, verdict: 'Not quite. The answer is A.', explanation: { idea: 'Undo it.', workedStep: '3 - 1 = 2.' } };
  it('reports an explanation once', async () => {
    wrap(<PersonalFeedbackPanel fb={fb} attemptId="att1" qid="q1" />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Report a mistake' }));
    expect(await screen.findByText('Reported. Thank you.')).toBeTruthy();
    expect(calls).toEqual([{ method: 'POST', path: '/api/student/attempts/att1/report', body: { questionId: 'q1', language: 'en' } }]);
    expect(screen.queryByRole('button', { name: 'Report a mistake' })).toBeNull();
  });

  it('offers no report on interim feedback', () => {
    wrap(<PersonalFeedbackPanel fb={{ ...fb, source: 'interim', explanation: undefined }} attemptId="att1" qid="q1" />);
    expect(screen.queryByRole('button', { name: 'Report a mistake' })).toBeNull();
  });
});
