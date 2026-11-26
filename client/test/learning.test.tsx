import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PracticeSessionView } from '@portal/shared';
import { MasteryList } from '@/features/common/Mastery';
import { PracticeSessionPage } from '@/features/student/learning';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const baseSession = (answered: boolean): PracticeSessionView => ({
  id: 's1',
  kind: 'adaptive',
  status: answered ? 'completed' : 'in_progress',
  title: 'Weak-topic practice',
  targetCount: 1,
  answered: answered ? 1 : 0,
  correct: answered ? 1 : 0,
  currentDifficulty: 'Medium',
  warnings: [],
  items: [
    {
      index: 0,
      question: 'What is 3/4 + 1/8?',
      options: [
        { id: 'A', text: '4/12' },
        { id: 'B', text: '7/8' },
      ],
      topic: 'Fractions',
      difficulty: 'Medium',
      ...(answered ? { result: { selectedOptionId: 'B', isCorrect: true, correctOptionId: 'B', explanation: 'Convert 3/4 to 6/8, then add 1/8.' } } : {}),
    },
  ],
});

describe('Phase B client', () => {
  it('lists topic mastery with levels', () => {
    render(<MasteryList rows={[
      { subjectName: 'Mathematics', topic: 'Fractions', mastery: 42, confidence: 0.6, answered: 9, correct: 4, level: 'weak', lastPractisedAt: null },
      { subjectName: 'Science', topic: 'Forces', mastery: 88, confidence: 0.8, answered: 12, correct: 11, level: 'mastered', lastPractisedAt: null },
    ]} />);
    expect(screen.getByText('Needs work')).toBeTruthy();
    expect(screen.getByText('Mastered')).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Fractions mastery' }).getAttribute('aria-valuenow')).toBe('42');
  });

  it('plays a practice question and reveals the answer only after it is checked', async () => {
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    let answered = false;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const method = init.method ?? 'GET';
      calls.push({ method, path: url.pathname, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      if (url.pathname === '/api/auth/csrf') return json(200, { data: {} });
      if (url.pathname === '/api/student/practice/s1' && method === 'GET') return json(200, { data: { session: baseSession(answered) } });
      if (url.pathname === '/api/student/practice/s1/answer') return (answered = true), json(200, { data: { session: baseSession(true), result: { isCorrect: true }, rewards: null } });
      return json(404, { error: { code: 'NOT_FOUND', message: 'nope' } });
    }));
    document.cookie = 'tp_csrf=test';
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/student/practice/s1']}>
          <Routes><Route path="/student/practice/:id" element={<PracticeSessionPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('What is 3/4 + 1/8?')).toBeTruthy();
    expect(screen.queryByText(/Convert 3\/4/)).toBeNull();
    await userEvent.click(screen.getByLabelText(/7\/8/));
    await userEvent.click(screen.getByRole('button', { name: /check answer/i }));
    await waitFor(() => expect(screen.getByText(/Convert 3\/4/)).toBeTruthy());
    expect(calls.find((c) => c.path.endsWith('/answer'))?.body).toEqual({ index: 0, selectedOptionId: 'B' });
  });
});
