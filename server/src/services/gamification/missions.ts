import crypto from 'node:crypto';
import { GAMIFICATION, type MissionTemplateKey } from '../../config/gamification';

/** An award-producing activity, as seen by mission rules. */
export type MissionEvent =
  | { kind: 'attempt'; xpEligible: boolean; correctCount: number; percentage: number; perfect: boolean; topics: string[]; newDay: boolean; currentStreak: number }
  | { kind: 'daily_problem'; correct: boolean; newDay: boolean; currentStreak: number }
  /** Self-directed practice: counts for day-based missions (active days, streak) only. */
  | { kind: 'practice'; newDay: boolean; currentStreak: number };

export interface MissionTemplate {
  key: MissionTemplateKey;
  title: (target: number, params: { topic?: string }) => string;
  description: (target: number, params: { topic?: string }) => string;
  /** Needs a weak topic to target. */
  needsWeakTopic?: boolean;
  /** New progress value after the event (missions only move forward). */
  apply: (progress: number, e: MissionEvent, params: { topic?: string }) => number;
}

const T = GAMIFICATION.missions.templates;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// Repeat attempts of the same quiz on the same day do not count, so missions cannot be farmed.
const counted = (e: MissionEvent) => e.kind !== 'attempt' || e.xpEligible;

export const MISSION_TEMPLATES: MissionTemplate[] = [
  {
    key: 'complete_quizzes',
    title: (n) => `Complete ${plural(n, 'quiz', 'quizzes')}`,
    description: (n) => `Finish ${plural(n, 'quiz', 'quizzes')} this week.`,
    apply: (p, e) => (e.kind === 'attempt' && counted(e) ? p + 1 : p),
  },
  {
    key: 'weak_topic_quizzes',
    needsWeakTopic: true,
    title: (n, { topic }) => `Practise ${topic} in ${plural(n, 'quiz', 'quizzes')}`,
    description: (n, { topic }) => `${topic} is one of your revision topics. Complete ${plural(n, 'quiz', 'quizzes')} that cover it.`,
    apply: (p, e, { topic }) => (e.kind === 'attempt' && counted(e) && topic && e.topics.some((t) => t.toLowerCase() === topic.toLowerCase()) ? p + 1 : p),
  },
  {
    key: 'streak_days',
    title: (n) => `Keep a ${n}-day streak`,
    description: (n) => `Practise on ${n} days in a row.`,
    apply: (p, e) => Math.max(p, e.currentStreak),
  },
  {
    key: 'daily_problems',
    title: (n) => `Answer ${plural(n, 'Problem of the Day', 'Problems of the Day')}`,
    description: (n) => `Answer the Problem of the Day on ${plural(n, 'day')} this week.`,
    apply: (p, e) => (e.kind === 'daily_problem' ? p + 1 : p),
  },
  {
    key: 'high_scores',
    title: (n) => `Score ${T.high_scores.minPercentage}%+ ${n === 2 ? 'twice' : `${n} times`}`,
    description: (n) => `Score at least ${T.high_scores.minPercentage}% in ${plural(n, 'quiz', 'quizzes')}.`,
    apply: (p, e) => (e.kind === 'attempt' && counted(e) && e.percentage >= T.high_scores.minPercentage ? p + 1 : p),
  },
  {
    key: 'active_days',
    title: (n) => `Practise on ${n} days`,
    description: (n) => `Complete a quiz or a Problem of the Day on ${plural(n, 'day')} this week.`,
    apply: (p, e) => (e.newDay ? p + 1 : p),
  },
  {
    key: 'correct_answers',
    title: (n) => `Get ${n} answers right`,
    description: (n) => `Answer ${n} questions correctly across quizzes and Problems of the Day.`,
    apply: (p, e) => (e.kind === 'attempt' ? (counted(e) ? p + e.correctCount : p) : e.kind === 'daily_problem' && e.correct ? p + 1 : p),
  },
  {
    key: 'perfect_score',
    title: () => 'Get a perfect score',
    description: () => 'Answer every question in a quiz correctly.',
    apply: (p, e) => (e.kind === 'attempt' && counted(e) && e.perfect ? p + 1 : p),
  },
];

export const TEMPLATE_BY_KEY = new Map(MISSION_TEMPLATES.map((t) => [t.key, t]));

const rank = (seed: string, key: string) => crypto.createHash('sha256').update(`${seed}:${key}`).digest('hex');

/**
 * Chooses this week's missions deterministically from (studentId, weekStart). The same student
 * and week always get the same templates for the same eligibility.
 */
export function chooseMissions(studentId: string, weekStart: string, weakTopic: string | null) {
  const seed = `${studentId}:${weekStart}`;
  return MISSION_TEMPLATES.filter((t) => !t.needsWeakTopic || weakTopic)
    .sort((a, b) => rank(seed, a.key).localeCompare(rank(seed, b.key)))
    .slice(0, GAMIFICATION.missions.perWeek)
    .map((t, slot) => ({ templateKey: t.key, slot, target: T[t.key].target, xpReward: T[t.key].xp, params: t.needsWeakTopic ? { topic: weakTopic! } : {} }));
}

export function missionText(key: string, target: number, params: { topic?: string | null } | undefined) {
  const t = TEMPLATE_BY_KEY.get(key as MissionTemplateKey);
  const p = { topic: params?.topic ?? undefined };
  return t ? { title: t.title(target, p), description: t.description(target, p) } : { title: key, description: '' };
}
