import { describe, expect, it } from 'vitest';
import { GAMIFICATION } from '../src/config/gamification';
import { BADGES } from '../src/services/gamification/badges';
import { levelFor, levelProgress, xpForLevel } from '../src/services/gamification/levels';
import { chooseMissions, MISSION_TEMPLATES } from '../src/services/gamification/missions';
import { applyActiveDay, applyConsecutive, emptyStreak, streakView } from '../src/services/gamification/streak';
import { addDays, dayKey, daysBetween, isValidDay, weekStart } from '../src/services/gamification/time';

describe('levels', () => {
  it('follows round(100 * n^1.5) cumulative XP, starting at level 1', () => {
    expect(xpForLevel(1)).toBe(0);
    expect(xpForLevel(2)).toBe(100);
    expect(xpForLevel(3)).toBe(283);
    expect(xpForLevel(5)).toBe(800);
    expect(xpForLevel(11)).toBe(3162);
    expect(levelFor(0)).toBe(1);
    expect(levelFor(99)).toBe(1);
    expect(levelFor(100)).toBe(2);
    expect(levelFor(799)).toBe(4);
    expect(levelFor(800)).toBe(5);
  });

  it('reports progress within the level for the "1,240 / 1,800" bar', () => {
    const p = levelProgress(1000);
    expect(p).toEqual({ level: 5, xpTotal: 1000, levelStartXp: 800, nextLevelXp: 1118, xpIntoLevel: 200, xpForNextLevel: 318 });
    expect(levelProgress(-5).xpTotal).toBe(0);
  });
});

describe('calendar days and time zones', () => {
  it('maps an instant to the institution’s local day', () => {
    // 18:45 UTC is 00:15 the next day in Kolkata (UTC+5:30) but still the same day in London and LA.
    const t = new Date('2026-03-10T18:45:00Z');
    expect(dayKey(t, 'Asia/Kolkata')).toBe('2026-03-11');
    expect(dayKey(t, 'Europe/London')).toBe('2026-03-10');
    expect(dayKey(new Date('2026-03-10T05:00:00Z'), 'America/Los_Angeles')).toBe('2026-03-09');
  });

  it('does day arithmetic across month, year and DST boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(daysBetween('2026-02-27', '2026-03-01')).toBe(2);
    expect(daysBetween('2026-03-07', '2026-03-09')).toBe(2); // US DST starts 2026-03-08
    expect(weekStart('2026-11-26')).toBe('2026-11-23'); // Thursday -> Monday
    expect(weekStart('2026-11-23')).toBe('2026-11-23');
    expect(weekStart('2027-01-03')).toBe('2026-12-28'); // Sunday belongs to the previous ISO week
    expect(isValidDay('2026-02-30')).toBe(false);
    expect(isValidDay('2026-02-28')).toBe(true);
  });
});

describe('streaks', () => {
  const run = (days: string[]) => days.reduce((s, d) => applyActiveDay(s, d).state, emptyStreak());

  it('extends on consecutive days and ignores repeat activity on the same day', () => {
    const s = run(['2026-11-02', '2026-11-03', '2026-11-03', '2026-11-04']);
    expect(s.currentStreak).toBe(3);
    expect(s.bestStreak).toBe(3);
  });

  it('uses the weekly freeze for a single missed day, then resets on the next gap', () => {
    let s = run(['2026-11-02', '2026-11-03']); // Mon, Tue
    const frozen = applyActiveDay(s, '2026-11-05'); // missed Wed
    expect(frozen.freezeUsed).toBe(true);
    expect(frozen.state.currentStreak).toBe(3);
    expect(frozen.state.streakFreezes).toBe(0);
    s = applyActiveDay(frozen.state, '2026-11-07').state; // missed Fri, no freeze left this week
    expect(s.currentStreak).toBe(1);
    expect(s.bestStreak).toBe(3);
  });

  it('refills the freeze in a new ISO week', () => {
    let s = run(['2026-11-02', '2026-11-04']); // freeze used in week of 2 Nov
    expect(s.streakFreezes).toBe(0);
    s = run(['2026-11-02', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08']);
    const next = applyActiveDay(s, '2026-11-10'); // Tue of the next week, missed Mon
    expect(next.freezeUsed).toBe(true);
    expect(next.state.currentStreak).toBe(s.currentStreak + 1);
  });

  it('resets after a gap of 3+ days and flags a comeback after a week away', () => {
    const a = applyActiveDay(run(['2026-11-02']), '2026-11-05');
    expect(a.state.currentStreak).toBe(1);
    expect(a.comeback).toBe(false);
    const b = applyActiveDay(run(['2026-11-02']), '2026-11-10'); // 7 whole days away
    expect(b.comeback).toBe(true);
  });

  it('counts consecutive ISO weeks with at least 3 active days', () => {
    const s = run(['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-09', '2026-11-11', '2026-11-13']);
    expect(s.weeklyStreak).toBe(2);
    const broken = run(['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-16', '2026-11-17', '2026-11-18']);
    expect(broken.weeklyStreak).toBe(1);
  });

  it('reads a broken streak as 0 before the next activity', () => {
    const s = run(['2026-11-02', '2026-11-03']);
    expect(streakView(s, '2026-11-03')).toMatchObject({ current: 2, activeToday: true, atRisk: false });
    expect(streakView(s, '2026-11-04')).toMatchObject({ current: 2, activeToday: false, atRisk: true });
    expect(streakView(s, '2026-11-05').current).toBe(2); // freeze still available
    expect(streakView(s, '2026-11-06').current).toBe(0);
  });

  it('counts the Problem-of-the-Day run without freezes', () => {
    let p = { count: 0, lastDay: null as string | null };
    for (const d of ['2026-11-01', '2026-11-02', '2026-11-03']) p = applyConsecutive(p, d);
    expect(p.count).toBe(3);
    expect(applyConsecutive(p, '2026-11-05').count).toBe(1);
  });
});

describe('badge and mission definitions', () => {
  it('defines at least 12 badges with unique keys', () => {
    expect(BADGES.length).toBeGreaterThanOrEqual(12);
    expect(new Set(BADGES.map((b) => b.key)).size).toBe(BADGES.length);
  });

  it('defines at least 6 mission templates, all tuned in config', () => {
    expect(MISSION_TEMPLATES.length).toBeGreaterThanOrEqual(6);
    for (const t of MISSION_TEMPLATES) expect(GAMIFICATION.missions.templates[t.key]).toBeDefined();
  });

  it('chooses 3 missions deterministically per student and week', () => {
    const a = chooseMissions('64b000000000000000000001', '2026-11-23', 'Fractions');
    expect(a).toHaveLength(3);
    expect(chooseMissions('64b000000000000000000001', '2026-11-23', 'Fractions')).toEqual(a);
    expect(new Set(a.map((m) => m.templateKey)).size).toBe(3);
    // Without a weak topic the weak-topic template is never chosen.
    for (let i = 0; i < 20; i++) {
      const picks = chooseMissions(`64b0000000000000000000${String(i).padStart(2, '0')}`, '2026-11-23', null);
      expect(picks.some((m) => m.templateKey === 'weak_topic_quizzes')).toBe(false);
    }
  });
});
