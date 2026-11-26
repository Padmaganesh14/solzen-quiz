import type { StreakView } from '@portal/shared';
import { GAMIFICATION } from '../../config/gamification';
import { addDays, daysBetween, weekStart } from './time';

/** The streak fields of StudentStats. Pure state; persistence is the caller's job. */
export interface StreakState {
  currentStreak: number;
  bestStreak: number;
  lastActiveDay: string | null;
  streakFreezes: number;
  /** ISO week (Monday) in which freezes were last refilled. */
  freezeWeek: string | null;
  weeklyStreak: number;
  bestWeeklyStreak: number;
  /** ISO week the `weekActiveDays` counter refers to. */
  activeWeek: string | null;
  weekActiveDays: number;
  /** Most recent ISO week that reached the weekly active-day target. */
  lastQualifiedWeek: string | null;
}

export const emptyStreak = (): StreakState => ({
  currentStreak: 0,
  bestStreak: 0,
  lastActiveDay: null,
  streakFreezes: GAMIFICATION.streak.maxFreezes,
  freezeWeek: null,
  weeklyStreak: 0,
  bestWeeklyStreak: 0,
  activeWeek: null,
  weekActiveDays: 0,
  lastQualifiedWeek: null,
});

export interface ActiveDayResult {
  state: StreakState;
  /** False when the day was already counted (or is older than the last active day). */
  newDay: boolean;
  freezeUsed: boolean;
  /** Active again after `comebackDaysAway`+ whole days without activity. */
  comeback: boolean;
}

const freezesFor = (s: StreakState, week: string) => (s.freezeWeek === week ? s.streakFreezes : GAMIFICATION.streak.maxFreezes);

/**
 * Records activity on `day`:
 * - gap of 1 day: streak + 1;
 * - gap of 2 days with a freeze available: the freeze covers the missed day and the streak continues (+1);
 * - otherwise the streak restarts at 1.
 * Freezes refill (to the maximum) at the start of each ISO week.
 */
export function applyActiveDay(prev: StreakState, day: string): ActiveDayResult {
  const s: StreakState = { ...prev };
  const week = weekStart(day);
  s.streakFreezes = freezesFor(s, week);
  s.freezeWeek = week;

  if (s.lastActiveDay && daysBetween(s.lastActiveDay, day) <= 0) {
    // Same day, or an out-of-order older event: nothing changes.
    return { state: { ...prev }, newDay: false, freezeUsed: false, comeback: false };
  }

  let freezeUsed = false;
  let comeback = false;
  const gap = s.lastActiveDay ? daysBetween(s.lastActiveDay, day) : null;
  if (gap === 1) s.currentStreak += 1;
  else if (gap === 2 && s.streakFreezes > 0) {
    s.streakFreezes -= 1;
    s.currentStreak += 1;
    freezeUsed = true;
  } else {
    s.currentStreak = 1;
    if (gap !== null && gap - 1 >= GAMIFICATION.streak.comebackDaysAway) comeback = true;
  }
  s.bestStreak = Math.max(s.bestStreak, s.currentStreak);
  s.lastActiveDay = day;

  if (s.activeWeek !== week) {
    s.activeWeek = week;
    s.weekActiveDays = 0;
  }
  s.weekActiveDays += 1;
  if (s.weekActiveDays === GAMIFICATION.streak.weeklyActiveDays) {
    s.weeklyStreak = s.lastQualifiedWeek === addDays(week, -7) ? s.weeklyStreak + 1 : 1;
    s.lastQualifiedWeek = week;
    s.bestWeeklyStreak = Math.max(s.bestWeeklyStreak, s.weeklyStreak);
  }
  return { state: s, newDay: true, freezeUsed, comeback };
}

/** The streak as it stands on `today`: a broken streak reads 0 even before the next activity resets it. */
export function streakView(s: StreakState, today: string): StreakView {
  const freezesAvailable = freezesFor(s, weekStart(today));
  const gap = s.lastActiveDay ? daysBetween(s.lastActiveDay, today) : null;
  const alive = gap !== null && (gap <= 1 || (gap === 2 && freezesAvailable > 0));
  const week = weekStart(today);
  const weeklyAlive = s.lastQualifiedWeek === week || s.lastQualifiedWeek === addDays(week, -7);
  return {
    current: alive ? s.currentStreak : 0,
    best: s.bestStreak,
    activeToday: gap === 0,
    atRisk: alive && gap !== 0,
    freezesAvailable,
    weeklyStreak: weeklyAlive ? s.weeklyStreak : 0,
  };
}

/** Consecutive-day counter without freezes (Problem-of-the-Day run). */
export function applyConsecutive(prev: { count: number; lastDay: string | null }, day: string) {
  if (prev.lastDay && daysBetween(prev.lastDay, day) <= 0) return { ...prev };
  const gap = prev.lastDay ? daysBetween(prev.lastDay, day) : null;
  return { count: gap === 1 ? prev.count + 1 : 1, lastDay: day };
}
