import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/lib/auth';
import { RequireAuth } from '@/app/guards';
import { NAV } from '@/components/layout/nav';
import { StudentDashboard } from '@/features/student/pages';
import StudentRoutes from '@/features/student/routes';
import { StudentShell } from '@/features/student/shell/StudentShell';
import { StudentThemed } from '@/features/student/shell/StudentThemed';
import { ChangePasswordPage } from '@/features/auth/SetPasswordPage';
import { countdown, dueLabel, groupQuizzes, nextMilestones, timeLeft, weekActivity, type QuizItem } from '@/features/student/dashboard/data';

type Call = { method: string; path: string; body: any };
const DAY = 86_400_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

const quiz = (id: string, title: string, status: string, startOffset: number, dueOffset: number, durationMinutes: number | null = 15) => ({
  id, title, subjectName: 'C Programming', startAt: iso(startOffset), dueAt: iso(dueOffset), questionCount: 10, durationMinutes, totalMarks: 10, maxAttempts: 1, attemptsUsed: 0, best: null, status,
});
const openQuiz = quiz('q1', 'C Programming Basics', 'available', -DAY, 5 * DAY);
const urgentQuiz = quiz('q2', 'OOP Assessment (C++)', 'available', -DAY, 20 * 3_600_000, 30);
const soonQuiz = quiz('q3', 'Java OOP and Exception Handling', 'upcoming', 2 * DAY, 9 * DAY, 30);
const doneQuiz = { ...quiz('q4', 'Java Fundamentals', 'retake_available', -9 * DAY, 3 * DAY), maxAttempts: 2, attemptsUsed: 1, best: 80, lastAttemptId: 'a1' };
const missedQuiz = quiz('q5', 'Networks Basics', 'missed', -9 * DAY, -2 * DAY, null);

const badges = [
  { key: 'first_quiz', name: 'First steps', description: 'Finish a quiz', icon: 'Footprints', earned: true, earnedAt: iso(-10 * DAY), progress: 1, target: 1 },
  { key: 'quiz_10', name: 'Ten done', description: 'Finish 10 quizzes', icon: 'Trophy', earned: false, progress: 9, target: 10 },
  { key: 'xp_5000', name: 'High flyer', description: 'Earn 5,000 XP', icon: 'Rocket', earned: false, progress: 820, target: 5000 },
];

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

interface StubOptions { fail?: string[]; empty?: boolean; gamificationEnabled?: boolean; role?: string }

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
      if (p === '/api/auth/me') return json(200, { data: { user: { id: 'u1', fullName: 'Ganesh Kumar', username: 'ganesh2007', role: opts.role ?? 'student', institutionName: 'Ganesh Institution', gamificationEnabled: true, mustChangePassword: false } } });
      if (opts.empty) {
        if (p === '/api/student/overview') return json(200, { data: { counts: { assigned: 0, pending: 0, completed: 0, upcoming: 0 }, average: null, deadlines: [], recent: [], revisionTopics: [] } });
        if (p === '/api/student/progress') return json(200, { data: { progress: { timeline: [], subjects: [], topics: [], completion: { assigned: 0, completed: 0, overdue: 0, pending: 0 }, improvement: [], average: null, revisionTopics: [] } } });
        if (p === '/api/student/quizzes') return json(200, { data: { items: [] } });
        if (p === '/api/student/mastery') return json(200, { data: { items: [], weakTopics: [] } });
        if (p === '/api/student/gamification') return json(200, { data: { ...gamification({ xp: 0, enabled: opts.gamificationEnabled }), missions: [], latestBadges: [], badgeCounts: { earned: 0, total: 15 }, dailyProblem: null } });
      }
      if (p === '/api/student/overview') return json(200, { data: { counts: { assigned: 12, pending: 2, completed: 9, upcoming: 1 }, average: 71, deadlines: [urgentQuiz, openQuiz], recent: [{ attemptId: 'a1', title: 'Java Fundamentals', percentage: 80, submittedAt: iso(-3 * DAY) }], revisionTopics: ['Pointers'] } });
      if (p === '/api/student/progress') return json(200, { data: { progress: { timeline: [{ attemptId: 'a1', title: 'Java Fundamentals', subject: 'Java Programming', date: iso(-3 * DAY), percentage: 80, attemptNumber: 1 }, { attemptId: 'a2', title: 'C Pointers', subject: 'C Programming', date: iso(-10 * DAY), percentage: 40, attemptNumber: 1 }].reverse(), subjects: [{ name: 'C Programming', accuracy: 62.4, correct: 5, total: 8 }], topics: [], completion: { assigned: 15, completed: 9, overdue: 1, pending: 5 }, improvement: [], average: 71, revisionTopics: ['Pointers'], studySeconds: 7500, studySecondsWeek: 1500, answers: { correct: 63, incorrect: 21, unanswered: 6 }, accuracy: 75 } } });
      if (p === '/api/student/quizzes') return json(200, { data: { items: [openQuiz, urgentQuiz, soonQuiz, doneQuiz, missedQuiz] } });
      if (p === '/api/student/study-plan') {
        const practise = { kind: 'practice', title: 'Practise Pointers', detail: 'Weak topic', link: '/student/practice' };
        return json(200, { data: { today: '2026-12-03', days: opts.empty ? [] : [{ day: '2026-12-03', items: [{ kind: 'review', title: '4 reviews due', detail: 'A few minutes', link: '/student/practice' }, practise] }, { day: '2026-12-04', items: [practise] }] } });
      }
      if (p === '/api/student/badges') return json(200, { data: { enabled: true, items: opts.empty ? [] : badges } });
      if (p === '/api/notifications') return json(200, { data: { unread: 1, items: [{ id: 'n1', title: 'New quiz assigned', link: '/student/quizzes/q1', readAt: null, createdAt: iso(-3_600_000) }] } });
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

function renderAt(path: string, mode: 'dashboard' | 'routes' | 'shell' = 'dashboard') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            {mode === 'dashboard' ? <Route path="/student/dashboard" element={<StudentDashboard />} /> : mode === 'routes' ? <Route path="/student/*" element={<StudentRoutes />} /> : (
              <Route element={<StudentShell />}><Route path="/student/*" element={<StudentRoutes />} /></Route>
            )}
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

  it('puts the sections in the agreed order', async () => {
    stubApi();
    renderAt('/student/dashboard');
    await screen.findByText('Level 4');
    await screen.findByRole('heading', { name: 'Daily challenge' });
    const order = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(order.slice(0, 6)).toEqual(['Upcoming quizzes', 'Learning progress', 'Recent results', 'Achievements', 'Recommended next steps', 'Daily challenge']);
    // The charts belong to Learning progress, below the figures.
    const learning = within(screen.getByRole('region', { name: 'Learning progress' }));
    expect(learning.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Score trend', 'Subject performance', 'Recent learning activity']);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/Ganesh$/);
  });

  it('shows open quizzes soonest first with their details and a Start action', async () => {
    stubApi();
    renderAt('/student/dashboard');
    expect(await screen.findByText(/You have 2 open quizzes/)).toBeTruthy();
    const panel = screen.getByRole('tabpanel');
    const cards = within(panel).getAllByRole('article');
    expect(cards).toHaveLength(2);
    const next = within(cards[0]);
    for (const t of ['Due in', 'Not started', 'OOP Assessment (C++)', 'C Programming', '10 questions', '30 min', '0 of 1 attempt used']) expect(next.getByText(t)).toBeTruthy();
    expect(next.getByText(/^Due (today|tomorrow)$/)).toBeTruthy();
    expect(next.getByText(/^(19h 59m|20h 0m)$/)).toBeTruthy();
    expect(next.getByRole('link', { name: /^Start/ }).getAttribute('href')).toBe('/student/quizzes/q2');
    expect(within(cards[1]).queryByText(/^Due (today|tomorrow|soon)$/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Continue learning' }).getAttribute('href')).toBe('/student/quizzes/q2');
  });

  it('moves between quiz groups by click and keyboard', async () => {
    stubApi();
    const user = userEvent.setup();
    renderAt('/student/dashboard');
    await user.click(await screen.findByRole('tab', { name: /Recently completed 1/ }));
    let panel = within(screen.getByRole('tabpanel'));
    expect(panel.getByText('Best score')).toBeTruthy();
    expect(panel.getByText('80%')).toBeTruthy();
    expect(panel.getByRole('link', { name: /^Retake/ }).getAttribute('href')).toBe('/student/quizzes/q4');
    expect(panel.getByRole('link', { name: /^Review quiz/ }).getAttribute('href')).toBe('/student/results/a1');
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement?.id).toBe('quiz-tab-missed');
    panel = within(screen.getByRole('tabpanel'));
    expect(panel.getByText('Networks Basics')).toBeTruthy();
    expect(panel.getByText('No time limit')).toBeTruthy();
    expect(panel.queryByRole('link', { name: /^(Start|Retake|Continue)/ })).toBeNull();
    await user.click(screen.getByRole('tab', { name: /Opening later 1/ }));
    panel = within(screen.getByRole('tabpanel'));
    expect(panel.getByText(/^Opens /)).toBeTruthy();
    expect(panel.queryByRole('link', { name: /^Start/ })).toBeNull();
  });

  it('shows progress, results, achievements and next steps from the API', async () => {
    stubApi();
    renderAt('/student/dashboard');
    expect(await screen.findByText('63 of 84 answers correct')).toBeTruthy();
    expect(screen.getByText('75%')).toBeTruthy();
    expect(await screen.findByText('Level 4')).toBeTruthy();
    expect(screen.getByText('820 XP')).toBeTruthy();
    expect(screen.getByText('60%')).toBeTruthy();
    expect(screen.getByText('9 of 15 opened quizzes completed')).toBeTruthy();
    expect(screen.getByText('120 / 300')).toBeTruthy();
    expect(screen.getByText('7 days')).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'C Programming accuracy' }).getAttribute('aria-valuenow')).toBe('62');
    const results = within(screen.getByRole('region', { name: 'Recent results' }));
    expect(results.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/student/progress', '/student/results/a1', '/student/results/a2']);
    expect(screen.getByText('5 of 15 badges earned')).toBeTruthy();
    expect(screen.getByText('On fire')).toBeTruthy();
    expect(await screen.findByText('Ten done')).toBeTruthy();
    expect(screen.getByText('9 / 10')).toBeTruthy();
    const steps = within(screen.getByRole('region', { name: 'Recommended next steps' }));
    expect(await steps.findByText('Revise pointers, then try a practice set.')).toBeTruthy();
    expect((await steps.findByText('4 reviews due')).closest('a')!.getAttribute('href')).toBe('/student/practice');
    expect(steps.getAllByText('Practise Pointers')).toHaveLength(1);
    expect(screen.getByText('Complete 3 quizzes')).toBeTruthy();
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

  it('keeps every other section when the quiz list fails', async () => {
    stubApi({ fail: ['/api/student/quizzes'] });
    renderAt('/student/dashboard');
    expect(await screen.findByText('The server had a problem')).toBeTruthy();
    expect(screen.getByRole('button', { name: /try again/i })).toBeTruthy();
    expect(await screen.findByText('Level 4')).toBeTruthy();
    expect(await screen.findByText('63 of 84 answers correct')).toBeTruthy();
  });

  it('keeps the quizzes when progress, the study plan and reviews fail', async () => {
    stubApi({ fail: ['/api/student/progress', '/api/student/study-plan', '/api/student/reviews'] });
    renderAt('/student/dashboard');
    expect(await screen.findByText('OOP Assessment (C++)')).toBeTruthy();
    expect((await screen.findAllByText('The server had a problem')).length).toBeGreaterThanOrEqual(2);
  });

  it('has friendly empty states for a new student', async () => {
    stubApi({ empty: true });
    renderAt('/student/dashboard');
    expect(await screen.findByText('No quizzes assigned yet')).toBeTruthy();
    expect(screen.getByText(/You have no quizzes waiting/)).toBeTruthy();
    expect(await screen.findByText('No scores yet')).toBeTruthy();
    expect(screen.getByText('No results yet')).toBeTruthy();
    expect(await screen.findByText('Your first badge is waiting')).toBeTruthy();
    expect(screen.getByText(/You’re not in a class yet/)).toBeTruthy();
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('hides gamification panels when the institution turned XP off', async () => {
    const calls = stubApi({ empty: true, gamificationEnabled: false });
    renderAt('/student/dashboard');
    expect(await screen.findByText('Average score')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Achievements' })).toBeNull());
    expect(screen.queryByText(/Level \d/)).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Daily challenge' })).toBeNull();
    expect(calls.some((c) => c.path === '/api/student/badges')).toBe(false);
  });

  it('gives students their own shell and removes the theme on leaving', async () => {
    stubApi();
    const user = userEvent.setup();
    renderAt('/student/dashboard', 'shell');
    await screen.findAllByRole('link', { name: 'My Quizzes' });
    const nav = screen.getAllByRole('navigation', { name: 'Main' })[0];
    expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(['Dashboard', 'My Quizzes', 'Practice', 'Progress', 'Achievements', 'Profile']);
    expect(within(nav).getByRole('link', { name: 'Dashboard' }).getAttribute('aria-current')).toBe('page');
    expect(document.documentElement.classList.contains('theme-student')).toBe(true);
    await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    expect(screen.getByText('New quiz assigned')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^Account menu/ }));
    expect(screen.queryByText('New quiz assigned')).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    cleanup();
    expect(document.documentElement.classList.contains('theme-student')).toBe(false);
  });

  it('turns the student theme off while an examination is open', async () => {
    stubApi();
    renderAt('/student/quizzes/q1?attempt=a9', 'shell');
    await screen.findAllByRole('link', { name: 'My Quizzes' });
    expect(document.documentElement.classList.contains('theme-student')).toBe(false);
    cleanup();
    renderAt('/student/quizzes/q1', 'shell');
    await waitFor(() => expect(document.documentElement.classList.contains('theme-student')).toBe(true));
  });

  it.each([['student', true], ['teacher', false]])('themes the shared change-password page only for students: %s', async (role, themed) => {
    stubApi({ role });
    const { container } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AuthProvider>
          <MemoryRouter><RequireAuth><StudentThemed><ChangePasswordPage /></StudentThemed></RequireAuth></MemoryRouter>
        </AuthProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('heading', { name: 'Change password' })).toBeTruthy();
    expect(document.documentElement.classList.contains('theme-student')).toBe(themed);
    expect(Boolean(container.querySelector('.s-shell'))).toBe(themed);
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

describe('Student dashboard data', () => {
  const now = new Date(2026, 11, 3, 15, 0).getTime();
  const at = (ms: number) => new Date(now + ms).toISOString();

  it('never overstates the time left', () => {
    expect(timeLeft(at(90_000), now)).toBe('1 minute left');
    expect(timeLeft(at(119 * 60_000), now)).toBe('1 hour left');
    expect(timeLeft(at(47.9 * 3_600_000), now)).toBe('47 hours left');
    expect(timeLeft(at(2.9 * DAY), now)).toBe('2 days left');
    expect(timeLeft(at(-1), now)).toBe('Deadline passed');
  });

  it('formats the card countdown and the deadline warning', () => {
    expect(countdown(at(45.9 * 60_000), now)).toBe('45m');
    expect(countdown(at(6 * 3_600_000 + 20.9 * 60_000), now)).toBe('6h 20m');
    expect(countdown(at(4 * DAY + 23.9 * 3_600_000), now)).toBe('4d 23h');
    expect(countdown(at(-5 * 60_000), now)).toBe('Closed');
    // now is 15:00, so 8 hours is still today and 10 hours is tomorrow.
    expect([8, 10, 72, 120, -1].map((h) => dueLabel(at(h * 3_600_000), now))).toEqual(['Due today', 'Due tomorrow', 'Due soon', null, null]);
  });

  it('sorts open quizzes by nearest deadline and completed ones newest first', () => {
    const q = (id: string, status: string, due: number, lastAttemptId?: string) => ({ ...quiz(id, id, status, 0, due), lastAttemptId }) as unknown as QuizItem;
    const g = groupQuizzes([q('a', 'available', DAY), q('b', 'in_progress', 5 * DAY), q('c', 'completed', -DAY, 'x'), q('d', 'retake_available', 9 * DAY, 'y'), q('e', 'missed', -DAY)], new Map([['x', at(-DAY)], ['y', at(-3 * DAY)]]));
    expect(g.due.map((x) => x.id)).toEqual(['a', 'b']);
    expect(g.completed.map((x) => x.id)).toEqual(['c', 'd']);
    expect(g.missed.map((x) => x.id)).toEqual(['e']);
  });

  it('counts submissions on local calendar days', () => {
    const t = (ms: number) => ({ attemptId: String(ms), title: '', date: at(ms), percentage: 1, attemptNumber: 1 });
    const week = weekActivity([t(-3_600_000), t(-16 * 3_600_000), t(-7 * DAY)], now);
    expect(week).toHaveLength(7);
    expect(week.map((d) => d.count)).toEqual([0, 0, 0, 0, 0, 1, 1]);
  });

  it('picks the closest unearned badges', () => {
    expect(nextMilestones(badges.map((b) => ({ ...b, earnedAt: b.earnedAt ?? null }))).map((b) => b.key)).toEqual(['quiz_10', 'xp_5000']);
  });
});
