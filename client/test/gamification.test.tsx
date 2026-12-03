import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GamificationSummary } from '@portal/shared';

const toastSpy = vi.hoisted(() => {
  const fn = vi.fn() as unknown as ((...a: unknown[]) => void) & { success: ReturnType<typeof vi.fn>; message: ReturnType<typeof vi.fn> };
  fn.success = vi.fn();
  fn.message = vi.fn();
  return fn;
});
vi.mock('sonner', () => ({ toast: toastSpy }));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DailyProblemCard, LevelCard, showRewards } from '@/features/student/gamification';

const summary: GamificationSummary = {
  enabled: true,
  today: '2026-11-26',
  timezone: 'Asia/Kolkata',
  level: { level: 12, xpTotal: 4556, levelStartXp: 3316, nextLevelXp: 5116, xpIntoLevel: 1240, xpForNextLevel: 1800 },
  streak: { current: 6, best: 9, activeToday: false, atRisk: true, freezesAvailable: 1, weeklyStreak: 2 },
  personalBests: { bestScorePct: 100, fastestPerfectSeconds: 95, mostXpInADay: 300 },
  xpToday: 0,
  dailyCap: 500,
  dailyProblem: null,
  missions: [],
  latestBadges: [],
  badgeCounts: { earned: 3, total: 15 },
};

const rewards = {
  xpGained: 95,
  capped: false,
  levelUp: { from: 4, to: 5 },
  newBadges: [{ key: 'first_quiz', name: 'First steps', description: 'Complete your first quiz.', icon: 'Footprints' }],
  missionsCompleted: [],
  streak: { current: 3, best: 3, extended: true, freezeUsed: false },
};

const setReducedMotion = (reduce: boolean) =>
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  toastSpy.success.mockClear();
  toastSpy.message.mockClear();
});

describe('student gamification UI', () => {
  it('shows level, the "1,240 / 1,800" XP bar and the streak', () => {
    render(<LevelCard g={summary} />);
    expect(screen.getByText('Level 12')).toBeTruthy();
    expect(screen.getByText('1,240 / 1,800')).toBeTruthy();
    const bar = screen.getByRole('progressbar', { name: /level 13/i });
    expect(bar.getAttribute('aria-valuenow')).toBe('1240');
    expect(bar.getAttribute('aria-valuemax')).toBe('1800');
    expect(screen.getByText('6')).toBeTruthy();
    expect(screen.getByText(/keep your streak/i)).toBeTruthy();
  });

  it('shows separate reward toasts, combined into one with reduced motion', () => {
    setReducedMotion(false);
    showRewards(rewards);
    expect(toastSpy.success).toHaveBeenCalledTimes(3); // XP, level up, badge
    toastSpy.success.mockClear();
    setReducedMotion(true);
    showRewards(rewards);
    expect(toastSpy.success).toHaveBeenCalledTimes(1);
    expect(String(toastSpy.success.mock.calls[0][0])).toContain('+95 XP');
  });

  it('shows nothing when the server sent no rewards (gamification off)', () => {
    showRewards(null);
    expect(toastSpy.success).not.toHaveBeenCalled();
  });

  it('after a wrong Problem of the Day answer, shows the correct answer, explanation and XP earned', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DailyProblemCard
          item={{ id: 'dp1', classId: 'c1', className: 'GRADE 11', day: '2026-12-03', available: true, subjectName: 'C Programming', topic: 'Pointers', difficulty: 'Medium', question: 'What does *p give for int *p = &a?', options: [{ id: 'A', text: 'The address of a' }, { id: 'B', text: 'The value of a' }], answered: true, result: { selectedOptionId: 'A', isCorrect: false, correctOptionId: 'B', explanation: 'Dereferencing reads the value stored at the address.', xpEarned: 5 } }}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText('Not quite +5 XP')).toBeTruthy();
    expect(screen.getByText(/Correct answer: B\. The value of a/)).toBeTruthy();
    expect(screen.getByText('Dereferencing reads the value stored at the address.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Submit answer' })).toBeNull();
  });
});
