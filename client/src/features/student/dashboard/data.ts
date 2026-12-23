import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { BadgeView, PlanDay, Recommendation, ReviewItemView } from '@portal/shared';
import type { Progress } from '@/features/common/ProgressView';
import { api } from '@/lib/api';

/* Every figure on the dashboard comes from these existing endpoints. Query keys match the other student pages, so caches are shared. */

export type QuizStatus = 'available' | 'in_progress' | 'retake_available' | 'completed' | 'upcoming' | 'missed';
export interface QuizItem {
  id: string;
  title: string;
  subjectName?: string;
  startAt: string;
  dueAt: string;
  questionCount: number;
  durationMinutes: number | null;
  totalMarks: number;
  maxAttempts: number;
  attemptsUsed: number;
  best: number | null;
  lastAttemptId?: string;
  status: QuizStatus;
}

export const useQuizzes = () => useQuery({ queryKey: ['student', 'quizzes'], queryFn: () => api.get<{ items: QuizItem[] }>('/student/quizzes') });
export const useProgress = () => useQuery({ queryKey: ['student', 'progress'], queryFn: () => api.get<{ progress: Progress }>('/student/progress') });
export const useStudyPlan = () => useQuery({ queryKey: ['student', 'study-plan'], queryFn: () => api.get<{ today: string; days: PlanDay[] }>('/student/study-plan') });
export const useDueReviews = () => useQuery({ queryKey: ['student', 'reviews'], queryFn: () => api.get<{ today: string; total: number; upcoming: number; items: ReviewItemView[] }>('/student/reviews/due') });
export const useRecommendation = () => useQuery({ queryKey: ['student', 'recommendations'], queryFn: () => api.get<Recommendation>('/student/recommendations'), staleTime: 10 * 60_000 });
export const useBadges = (enabled: boolean) => useQuery({ queryKey: ['student', 'achievements', 'badges'], queryFn: () => api.get<{ enabled: boolean; items: BadgeView[] }>('/student/badges'), enabled });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** The current time, refreshed every minute so remaining times stay right on an open page. */
export function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), MINUTE);
    return () => clearInterval(t);
  }, []);
  return now;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** "45 minutes left", "20 hours left", "5 days left". Rounds down, so it never promises extra time. */
export function timeLeft(dueAt: string, now: number) {
  const ms = new Date(dueAt).getTime() - now;
  if (ms <= 0) return 'Deadline passed';
  if (ms < HOUR) return `${plural(Math.max(1, Math.floor(ms / MINUTE)), 'minute')} left`;
  if (ms < 2 * DAY) return `${plural(Math.floor(ms / HOUR), 'hour')} left`;
  return `${plural(Math.floor(ms / DAY), 'day')} left`;
}

/** Card countdown: "45m", "6h 20m", "4d 23h". Rounds down like timeLeft. */
export function countdown(dueAt: string, now: number) {
  const m = Math.floor((new Date(dueAt).getTime() - now) / MINUTE);
  if (m < 1) return m < 0 ? 'Closed' : '<1m';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** Short warning for a close deadline, by local calendar day; null when there is no rush. */
export function dueLabel(dueAt: string, now: number) {
  const due = new Date(dueAt);
  const today = new Date(now);
  const days = Math.round((new Date(due.getFullYear(), due.getMonth(), due.getDate()).getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / DAY);
  return days < 0 || due.getTime() <= now ? null : days === 0 ? 'Due today' : days === 1 ? 'Due tomorrow' : days <= 3 ? 'Due soon' : null;
}

export const isUrgent = (q: QuizItem, now: number) => {
  const ms = new Date(q.dueAt).getTime() - now;
  return (q.status === 'available' || q.status === 'in_progress') && ms > 0 && ms <= DAY;
};

export interface QuizGroups { due: QuizItem[]; upcoming: QuizItem[]; completed: QuizItem[]; missed: QuizItem[] }

/**
 * Groups by the status the server worked out. `due` holds every open quiz, nearest deadline first.
 * Completed is newest first.
 */
export function groupQuizzes(items: QuizItem[], submittedAt: Map<string, string>): QuizGroups {
  const at = (s?: string) => (s ? new Date(s).getTime() : 0);
  const done = (q: QuizItem) => at(submittedAt.get(q.lastAttemptId ?? '')) || at(q.dueAt);
  const pick = (...s: QuizStatus[]) => items.filter((q) => s.includes(q.status));
  return {
    due: pick('available', 'in_progress').sort((a, b) => at(a.dueAt) - at(b.dueAt)),
    upcoming: pick('upcoming').sort((a, b) => at(a.startAt) - at(b.startAt)),
    completed: pick('completed', 'retake_available').sort((a, b) => done(b) - done(a)),
    missed: pick('missed').sort((a, b) => at(b.dueAt) - at(a.dueAt)),
  };
}

export const submittedDates = (p?: Progress) => new Map((p?.timeline ?? []).map((t) => [t.attemptId, t.date]));

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

/** Quizzes submitted on each of the last seven local calendar days, ending today. */
export function weekActivity(timeline: Progress['timeline'], now: number) {
  const key = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const counts = new Map<string, number>();
  for (const t of timeline) counts.set(key(new Date(t.date)), (counts.get(key(new Date(t.date))) ?? 0) + 1);
  const today = new Date(now);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + i);
    return { label: i === 6 ? 'Today' : dayFmt.format(d), date: dateFmt.format(d), count: counts.get(key(d)) ?? 0 };
  });
}

/** Unearned badges the student is closest to, by share of the target reached. */
export const nextMilestones = (badges: BadgeView[], n = 3) =>
  badges.filter((b) => !b.earned && b.target > 0).sort((a, b) => b.progress / b.target - a.progress / a.target).slice(0, n);

/** The first few distinct things in the server's study plan, soonest day first. */
export function planSteps(days: PlanDay[], n = 3) {
  const seen = new Set<string>();
  return days
    .flatMap((d) => d.items.map((i) => ({ ...i, day: d.day })))
    .filter((i) => !seen.has(i.link + i.title) && seen.add(i.link + i.title))
    .slice(0, n);
}

/** "2h 5m", "45m". */
export function formatStudy(seconds: number) {
  const m = Math.round(seconds / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}
