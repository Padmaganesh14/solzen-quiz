import { describe, expect, it } from 'vitest';
import { classBars, completionSummary, inPeriod, trendPoints, upcoming, type AnalyticsAssignment, type AssignmentRow } from '@/features/teacher/dashboard/data';

const NOW = new Date('2026-12-23T12:00:00Z').getTime();
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

const analytics: AnalyticsAssignment[] = [
  { id: 'a1', title: 'Fractions', className: 'Grade 9 – A', startAt: daysAgo(50), dueAt: daysAgo(45), assigned: 4, completed: 4, average: 80 },
  { id: 'a2', title: 'Ratios', className: 'Grade 9 – A', startAt: daysAgo(12), dueAt: daysAgo(10), assigned: 4, completed: 2, average: 50 },
  { id: 'a3', title: 'Cells', className: 'Grade 8 – B', startAt: daysAgo(5), dueAt: daysAgo(-2), assigned: 3, completed: 0, average: null },
  // A genuine score of 0% must stay 0, not be treated as missing.
  { id: 'a4', title: 'Forces', className: 'Grade 8 – B', startAt: daysAgo(3), dueAt: daysAgo(1), assigned: 2, completed: 1, average: 0 },
];

const row = (o: Partial<AssignmentRow>): AssignmentRow => ({ id: 'x', quizId: 'q', title: 'T', startAt: daysAgo(5), dueAt: daysAgo(-5), assigned: 0, completed: 0, average: null, status: 'published', ...o });

describe('teacher dashboard calculations', () => {
  it('filters by due date within the period', () => {
    expect(inPeriod(daysAgo(10), '30d', NOW)).toBe(true);
    expect(inPeriod(daysAgo(45), '30d', NOW)).toBe(false);
    expect(inPeriod(daysAgo(45), '90d', NOW)).toBe(true);
    expect(inPeriod(daysAgo(400), 'all', NOW)).toBe(true);
  });

  it('plots only assessments with submissions, oldest first, and counts the rest', () => {
    const { points, withoutResults } = trendPoints(analytics, { period: 'all', className: '' }, NOW);
    expect(points.map((p) => p.id)).toEqual(['a1', 'a2', 'a4']);
    expect(withoutResults).toBe(1);
    expect(points[1].completion).toBe(50);
    expect(points[2].average).toBe(0);
  });

  it('applies the class filter to the trend', () => {
    const { points } = trendPoints(analytics, { period: 'all', className: 'Grade 8 – B' }, NOW);
    expect(points.map((p) => p.id)).toEqual(['a4']);
  });

  it('weights class averages by submissions, matching the server mean of best scores', () => {
    const bars = classBars(analytics, [{ name: 'Grade 9 – A', studentCount: 4 }, { name: 'Grade 8 – B', studentCount: 3 }, { name: 'Grade 7 – C', studentCount: 5 }], 'all', NOW);
    const a = bars.find((b) => b.className === 'Grade 9 – A')!;
    // (80×4 + 50×2) / 6 = 70
    expect(a.average).toBeCloseTo(70);
    expect(a.submissions).toBe(6);
    expect(bars.find((b) => b.className === 'Grade 8 – B')!.average).toBe(0);
    // Assigned class without results: missing, not zero.
    expect(bars.find((b) => b.className === 'Grade 7 – C')!.average).toBeNull();
  });

  it('splits completion into submitted, still open and missed, ignoring scheduled quizzes', () => {
    const rows = [
      row({ id: '1', assigned: 4, completed: 4, status: 'completed', dueAt: daysAgo(3) }),
      row({ id: '2', assigned: 4, completed: 1, status: 'in_progress' }),
      row({ id: '3', assigned: 3, completed: 1, status: 'closed', dueAt: daysAgo(2) }),
      row({ id: '4', assigned: 5, completed: 0, status: 'scheduled', startAt: daysAgo(-3) }),
    ];
    const s = completionSummary(rows, { period: 'all', className: '' }, NOW);
    expect(s).toMatchObject({ submitted: 6, pending: 3, missed: 2, total: 11 });
    expect(s.rate).toBeCloseTo((6 / 11) * 100);
  });

  it('reports no rate (not 0%) when nothing is assigned', () => {
    expect(completionSummary([], { period: 'all', className: '' }, NOW).rate).toBeNull();
  });

  it('lists open and scheduled quizzes, soonest due first', () => {
    const rows = [row({ id: 'late', dueAt: daysAgo(-9) }), row({ id: 'done', status: 'closed' }), row({ id: 'soon', status: 'scheduled', dueAt: daysAgo(-2) })];
    expect(upcoming(rows).map((r) => r.id)).toEqual(['soon', 'late']);
  });
});

describe('trendHeadline', () => {
  const pt = (id: string, average: number) => ({ id, title: id, className: 'C', dueAt: '2026-12-01', average, completion: 100, completed: 1, assigned: 1 });
  it('reports the latest point and its change in whole points', async () => {
    const { trendHeadline } = await import('@/features/teacher/dashboard/data');
    expect(trendHeadline([])).toBeNull();
    expect(trendHeadline([pt('a', 61.6)])).toEqual({ latest: pt('a', 61.6), previous: null, delta: null });
    expect(trendHeadline([pt('a', 72.4), pt('b', 68.6)])!.delta).toBe(-3);
  });
});

describe('phase 5 helpers', () => {
  it('derives class codes only from clear grade-section names', async () => {
    const { classCode } = await import('@/features/teacher/dashboard/data');
    expect(classCode('Grade 9 – A')).toEqual({ code: '9-A', grade: '9', section: 'A' });
    expect(classCode('Class 10-b')?.code).toBe('10-B');
    expect(classCode('9A')?.code).toBe('9-A');
    expect(classCode('Grade 11 Section C')?.code).toBe('11-C');
    expect(classCode('Physics Olympiad')).toBeNull();
    expect(classCode('Grade 9')).toBeNull();
    expect(classCode('Grade 9 – Alpha')).toBeNull();
  });
  it('labels upcoming assessments from real counts', async () => {
    const { upcomingStatus } = await import('@/features/teacher/dashboard/data');
    expect(upcomingStatus({ status: 'scheduled', assigned: 4, completed: 0 })).toBe('scheduled');
    expect(upcomingStatus({ status: 'published', assigned: 4, completed: 4 })).toBe('completed');
    expect(upcomingStatus({ status: 'published', assigned: 4, completed: 1 })).toBe('open');
    expect(upcomingStatus({ status: 'published', assigned: 0, completed: 0 })).toBe('open');
  });
  it('reads attention reasons without inventing values', async () => {
    const { attentionReason } = await import('@/features/teacher/dashboard/data');
    expect(attentionReason('Average 42%')).toEqual({ kind: 'score', average: 42 });
    expect(attentionReason('2 overdue quizzes')).toEqual({ kind: 'overdue', count: 2 });
    expect(attentionReason('Something else')).toEqual({ kind: 'other', text: 'Something else' });
    expect(attentionReason(undefined)).toBeNull();
  });
});
