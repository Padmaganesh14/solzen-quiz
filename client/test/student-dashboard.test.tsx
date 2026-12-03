import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/lib/auth';
import { NAV } from '@/components/layout/nav';
import { StudentDashboard } from '@/features/student/pages';
import StudentRoutes from '@/features/student/routes';

type Call = { method: string; path: string; body: any };
const DAY = 86_400_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

const quiz = (id: string, title: string, status: string, startOffset: number, dueOffset: number, durationMinutes: number | null = 15) => ({
  id, title, subjectName: 'C Programming', startAt: iso(startOffset), dueAt: iso(dueOffset), questionCount: 10, durationMinutes, totalMarks: 10, maxAttempts: 1, attemptsUsed: 0, best: null, status,
});
const openQuiz = quiz('q1', 'C Programming Basics', 'available', -DAY, 5 * DAY);
const urgentQuiz = quiz('q2', 'OOP Assessment (C++)', 'available', -DAY, 20 * 3_600_000, 30);
const soonQuiz = quiz('q3', 'Java OOP and Exception Handling', 'upcoming', 2 * DAY, 9 * DAY, 30);

const potd = (answered = false) => ({
  id: 'dp1', classId: 'c1', className: 'GRADE 11', day: '2026-12-03', available: true, subjectName: 'Operating Systems', topic: 'Scheduling', difficulty: 'Medium',
  question: 'Which scheduling algorithm can starve long jobs?', options: [{ id: 'A', text: 'Round Robin' }, { id: 'B', text: 'Shortest Job First' }], answered,
  ...(answered ? { result: { selectedOptionId: 'B', isCorrect: true, correctOptionId: 'B', explanation: 'SJF keeps choosing short jobs.', xpEarned: 30 } } : {}),
});

function gamification(opts: { xp?: number; answered?: boolean; enabled?: boolean } = {}) {
  return {
    enabled: opts.enabled ?? true,
    today: '2026-12-03',
    timezone: 'Asia/Kolkata',
    level: { level: 4, xpTotal: opts.xp ?? 820, levelStartXp: 700, nextLevelXp: 1000, xpIntoLevel: (opts.xp ?? 820) - 700, xpForNextLevel: 300 },
    streak: { current: 7, best: 7, activeToday: Boolean(opts.answered), atRisk: !opts.answered, freezesAvailable: 1, weeklyStreak: 2 },
    personalBests: { bestScorePct: 90, fastestPerfectSeconds: null, mostXpInADay: 210 },
    xpToday: opts.answered ? 30 : 0,
    dailyCap: 500,
    dailyProblem: potd(opts.answered),
    missions: [{ id: 'm1', templateKey: 'quizzes', title: 'Complete 3 quizzes', description: 'Finish three assigned quizzes this week.', target: 3, progress: 1, xpReward: 100, completedAt: null }],
    latestBadges: [
      { key: 'first_quiz', name: 'First steps', description: '', icon: 'Footprints', earned: true, earnedAt: iso(-10 * DAY), progress: 1, target: 1 },
      { key: 'streak_7', name: 'On fire', description: '', icon: 'Flame', earned: true, earnedAt: iso(-DAY), progress: 7, target: 7 },
    ],
    badgeCounts: { earned: 5, total: 15 },
    weekXp: ['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'].map((day, i) => ({ day, xp: [40, 0, 95, 20, 0, 60, opts.answered ? 30 : 0][i] })),
  };
}

interface StubOptions { fail?: string[]; empty?: boolean; gamificationEnabled?: boolean }

function stubApi(opts: StubOptions = {}) {
  const calls: Call[] = [];
  let answered = false;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const method = init.method ?? 'GET';
      const p = url.pathname;
      calls.push({ method, path: p, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      if (opts.fail?.some((f) => p.startsWith(f))) return json(500, { error: { code: 'INTERNAL', message: 'The server had a problem' } });
      if (p === '/api/auth/csrf') return json(200, { data: {} });
      if (p === '/api/auth/me') return json(200, { data: { user: { id: 'u1', fullName: 'Ganesh Kumar', username: 'ganesh2007', role: 'student', institutionName: 'Ganesh Institution', gamificationEnabled: true, mustChangePassword: false } } });
      if (opts.empty) {
        if (p === '/api/student/overview') return json(200, { data: { counts: { assigned: 0, pending: 0, completed: 0, upcoming: 0 }, average: null, deadlines: [], recent: [], revisionTopics: [] } });
        if (p === '/api/student/progress') return json(200, { data: { progress: { timeline: [], subjects: [], topics: [], completion: { assigned: 0, completed: 0, overdue: 0, pending: 0 }, improvement: [], average: null, revisionTopics: [] } } });
        if (p === '/api/student/quizzes') return json(200, { data: { items: [] } });
        if (p === '/api/student/mastery') return json(200, { data: { items: [], weakTopics: [] } });
        if (p === '/api/student/gamification') return json(200, { data: { ...gamification({ xp: 0, enabled: opts.gamificationEnabled }), missions: [], latestBadges: [], badgeCounts: { earned: 0, total: 15 }, dailyProblem: null } });
      }
      if (p === '/api/student/overview') return json(200, { data: { counts: { assigned: 12, pending: 2, completed: 9, upcoming: 1 }, average: 71, deadlines: [urgentQuiz, openQuiz], recent: [{ attemptId: 'a1', title: 'Java Fundamentals', percentage: 80, submittedAt: iso(-3 * DAY) }], revisionTopics: ['Pointers'] } });
      if (p === '/api/student/progress') return json(200, { data: { progress: { timeline: [{ attemptId: 'a1', title: 'Java Fundamentals', subject: 'Java Programming', date: iso(-3 * DAY), percentage: 80, attemptNumber: 1 }, { attemptId: 'a2', title: 'C Pointers', subject: 'C Programming', date: iso(-10 * DAY), percentage: 40, attemptNumber: 1 }], subjects: [], topics: [], completion: { assigned: 12, completed: 9, overdue: 1, pending: 2 }, improvement: [], average: 71, revisionTopics: ['Pointers'], studySeconds: 7500, studySecondsWeek: 1500, answers: { correct: 63, incorrect: 21, unanswered: 6 }, accuracy: 75 } } });
      if (p === '/api/student/quizzes') return json(200, { data: { items: [openQuiz, urgentQuiz, soonQuiz] } });
      if (p === '/api/student/mastery') return json(200, { data: { items: [{ subjectName: 'C Programming', topic: 'Pointers', mastery: 28, confidence: 0.6, level: 'weak', answered: 10, correct: 3 }, { subjectName: 'Python Programming', topic: 'Lists', mastery: 92, confidence: 0.8, level: 'mastered', answered: 8, correct: 8 }], weakTopics: [] } });
      if (p === '/api/student/gamification') return json(200, { data: gamification({ answered, xp: answered ? 850 : 820, enabled: opts.gamificationEnabled }) });
      if (p === '/api/student/daily-problem' && method === 'POST') {
        const already = answered;
        answered = true;
        return json(200, { data: { alreadyAnswered: already, problem: potd(true), rewards: already ? null : { xpGained: 30, capped: false, newBadges: [], missionsCompleted: [], streak: { current: 8, best: 8, extended: true, freezeUsed: false } } } });
      }
      if (p === '/api/student/reviews/due') return json(200, { data: { today: '2026-12-03', total: 4, upcoming: 6, items: [] } });
      if (p === '/api/student/recommendations') return json(200, { data: { text: 'Revise pointers, then try a practice set.', source: 'rules' } });
      return json(404, { error: { code: 'NOT_FOUND', message: `Unexpected ${method} ${p}` } });
    }),
  );
  return calls;
}

function renderAt(path: string, mode: 'dashboard' | 'routes' = 'dashboard') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            {mode === 'dashboard' ? <Route path="/student/dashboard" element={<StudentDashboard />} /> : <Route path="/student/*" element={<StudentRoutes />} />}
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

describe('Student dashboard', () => {
  beforeEach(() => {
    document.cookie = 'tp_csrf=test';
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the student’s real counts, deadlines, XP, badges, mastery and missions', async () => {
    stubApi();
    renderAt('/student/dashboard');
    expect(await screen.findByText(/Ganesh$/)).toBeTruthy();
    expect(await screen.findByText(/You have 2 quizzes to do/)).toBeTruthy();
    // Deadlines: soonest first, with the relative due time.
    const deadlines = (await screen.findByText('Upcoming deadlines')).closest('section')!;
    const titles = within(deadlines).getAllByText(/C Programming Basics|OOP Assessment/).map((n) => n.textContent);
    expect(titles[0]).toMatch(/OOP Assessment/);
    expect(within(deadlines).getAllByText(/Due in 20 hours/).length).toBeGreaterThan(0);
    // Quizzes that have not opened yet.
    expect(within(deadlines).getByText('Opening soon')).toBeTruthy();
    expect(within(deadlines).getByText(/Java OOP and Exception Handling · 30 min/)).toBeTruthy();
    // XP, level, streak, badges.
    expect(await screen.findByText('Level 4')).toBeTruthy();
    expect(screen.getByText('120 / 300')).toBeTruthy();
    expect(screen.getByText('7')).toBeTruthy();
    expect(screen.getByText(/of 15 badges/).textContent).toMatch(/5 of 15 badges/);
    expect(screen.getByText('On fire')).toBeTruthy();
    // Mastery and missions.
    expect(await screen.findByText('1 of 2 topics mastered · weakest first')).toBeTruthy();
    expect(screen.getByText('Pointers', { selector: 'p' })).toBeTruthy();
    expect(screen.getByText('Complete 3 quizzes')).toBeTruthy();
    // Reviews due today.
    expect(await screen.findByText('4 reviews')).toBeTruthy();
    // Statistic cards, from /student/progress.
    const stats = screen.getByRole('region', { name: 'Summary' });
    expect(within(stats).getByText('75%')).toBeTruthy();
    expect(within(stats).getByText('63 of 84 answers correct')).toBeTruthy();
    expect(within(stats).getByText('2h 5m')).toBeTruthy();
    expect(within(stats).getByText('25m this week, in quizzes')).toBeTruthy();
    expect(within(stats).getByText('75% of 12 opened · 2 to do')).toBeTruthy();
    // Weekly XP chart in the XP card.
    expect(screen.getByText('Last 7 days')).toBeTruthy();
    expect(screen.getByRole('list', { name: /XP per day for the last 7 days/ }).getAttribute('aria-label')).toMatch(/95/);
    expect(screen.getByText('Today')).toBeTruthy();
  });

  it('submits the Problem of the Day once and refreshes XP from the server', async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderAt('/student/dashboard');
    expect(await screen.findByText('Which scheduling algorithm can starve long jobs?')).toBeTruthy();
    for (const label of ['Operating Systems', 'Scheduling', 'Medium']) expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    const submit = screen.getByRole('button', { name: 'Submit answer' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    await user.click(screen.getByLabelText(/Shortest Job First/));
    await user.dblClick(submit);
    // Feedback with the explanation and the XP actually earned for this answer.
    expect(await screen.findByText('Correct! +30 XP')).toBeTruthy();
    expect(screen.getByText('SJF keeps choosing short jobs.')).toBeTruthy();
    expect(calls.filter((c) => c.path === '/api/student/daily-problem' && c.method === 'POST')).toHaveLength(1);
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ dailyProblemId: 'dp1', selectedOptionId: 'B' });
    // XP comes back from the server, not from the client.
    expect(await screen.findByText('150 / 300')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Submit answer' })).toBeNull();
  });

  it('shows the actual error and a retry when the overview API fails', async () => {
    stubApi({ fail: ['/api/student/overview'] });
    renderAt('/student/dashboard');
    expect(await screen.findByText('The server had a problem')).toBeTruthy();
    expect(screen.getByRole('button', { name: /try again|retry/i })).toBeTruthy();
  });

  it('keeps working when a secondary panel fails', async () => {
    stubApi({ fail: ['/api/student/mastery', '/api/student/reviews'] });
    renderAt('/student/dashboard');
    expect(await screen.findByText('Level 4')).toBeTruthy();
    expect(await screen.findByText(/Reviews couldn’t load/)).toBeTruthy();
    expect((await screen.findAllByText('The server had a problem')).length).toBeGreaterThan(0);
  });

  it('has friendly empty states for a new student', async () => {
    stubApi({ empty: true });
    renderAt('/student/dashboard');
    expect(await screen.findByText('You’re all caught up. Nice work.')).toBeTruthy();
    expect(await screen.findByText('Complete a quiz to earn your first badge')).toBeTruthy();
    expect(await screen.findByText('Complete assigned quizzes to see your topic mastery.')).toBeTruthy();
    expect(screen.getByText(/You’re not in a class yet/)).toBeTruthy();
    expect(screen.queryByText('Opening soon')).toBeNull();
  });

  it('hides gamification panels when the institution turned XP off', async () => {
    stubApi({ empty: true, gamificationEnabled: false });
    renderAt('/student/dashboard');
    expect(await screen.findByText('Complete assigned quizzes to see your topic mastery.')).toBeTruthy();
    expect(screen.queryByText(/Level \d/)).toBeNull();
    expect(screen.queryByText(/This week’s missions/)).toBeNull();
  });

  it('every student sidebar link opens a real page', async () => {
    stubApi();
    for (const item of NAV.student) {
      renderAt(item.to, 'routes');
      await waitFor(() => expect(document.body.textContent?.length).toBeGreaterThan(0));
      expect(screen.queryByText('This page doesn’t exist.')).toBeNull();
      cleanup();
    }
  });
});
