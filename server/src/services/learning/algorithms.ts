import crypto from 'node:crypto';
import type { MasteryLevel } from '@portal/shared';
import { LEARNING } from '../../config/learning';

/* Pure functions: mastery, SM-2 scheduling and adaptive selection. Unit-tested with fixtures. */

const M = LEARNING.mastery;

/**
 * Exponentially weighted accuracy over outcomes in time order (1 = correct, 0 = wrong):
 * m1 = x1, m_n = m_{n-1} + a_n (x_n - m_{n-1}) with a_n = max(alpha, 1/n). With alpha = 0.25 the
 * first four answers are a plain average; after that each new answer moves mastery by 25% of the gap.
 * Confidence = 1 - exp(-n / scale).
 */
export function computeMastery(outcomes: number[]) {
  let m = 0;
  outcomes.forEach((x, i) => {
    const n = i + 1;
    const a = Math.max(M.alpha, 1 / n);
    m = n === 1 ? x : m + a * (x - m);
  });
  const answered = outcomes.length;
  return {
    mastery: answered ? m : 0,
    confidence: 1 - Math.exp(-answered / M.confidenceScale),
    answered,
    correct: outcomes.filter((x) => x === 1).length,
  };
}

export function masteryLevel(r: { mastery: number; confidence: number; answered: number }): MasteryLevel {
  if (r.answered < M.minAnswered) return 'not_started';
  if (r.mastery >= M.masteredAt && r.confidence >= M.masteredMinConfidence) return 'mastered';
  if (r.mastery < M.weakBelow) return 'weak';
  return 'developing';
}

export interface Sm2State {
  easiness: number;
  repetitions: number;
  intervalDays: number;
}

/**
 * SM-2 (Wozniak, 1990). Quality q in 0..5. q < 3 restarts the repetitions with a 1-day interval;
 * otherwise intervals go 1, 6, then round(previous * EF). EF is updated on every review:
 * EF' = max(1.3, EF + 0.1 - (5 - q)(0.08 + (5 - q) 0.02)).
 */
export function sm2(prev: Sm2State, quality: number): Sm2State {
  const q = Math.max(0, Math.min(5, Math.round(quality)));
  const easiness = Math.max(LEARNING.sm2.minEasiness, prev.easiness + 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02));
  if (q < 3) return { easiness, repetitions: 0, intervalDays: 1 };
  const repetitions = prev.repetitions + 1;
  const intervalDays = repetitions === 1 ? 1 : repetitions === 2 ? 6 : Math.round(prev.intervalDays * prev.easiness);
  return { easiness, repetitions, intervalDays };
}

/* ------------------------------ Adaptive picks ------------------------------ */

export const DIFFICULTY_ORDER = ['Easy', 'Medium', 'Hard'] as const;
export type Level = (typeof DIFFICULTY_ORDER)[number];

/** One step harder after a correct answer, one step easier after a wrong one. */
export function nextDifficulty(current: string, correct: boolean): Level {
  const i = Math.max(0, DIFFICULTY_ORDER.indexOf(current as Level));
  return DIFFICULTY_ORDER[Math.max(0, Math.min(2, i + (correct ? 1 : -1)))];
}

export function startingDifficulty(mastery: number): Level {
  if (mastery < LEARNING.practice.startEasyBelow) return 'Easy';
  if (mastery > LEARNING.practice.startHardAbove) return 'Hard';
  return 'Medium';
}

/** Deterministic pseudo-random number in [0, 1) from a seed string. */
export function seededRandom(seed: string) {
  return crypto.createHash('sha256').update(seed).digest().readUInt32BE(0) / 2 ** 32;
}

export interface PoolQuestion {
  questionHash: string;
  topic: string;
  topicKey: string;
  difficulty: string;
}

/**
 * Picks the next adaptive question. Topic chosen at random weighted by (1 - mastery) + floor, so weak
 * topics dominate; within the topic, the unused question closest to the target difficulty.
 */
export function pickNext<T extends PoolQuestion>(pool: T[], used: Set<string>, masteryByTopic: Map<string, number>, difficulty: string, seed: string): T | null {
  const available = pool.filter((q) => !used.has(q.questionHash));
  if (!available.length) return null;
  const topics = [...new Set(available.map((q) => q.topicKey))].sort();
  const weights = topics.map((t) => 1 - (masteryByTopic.get(t) ?? LEARNING.practice.unknownMastery) + LEARNING.practice.topicWeightFloor);
  const total = weights.reduce((s, w) => s + w, 0);
  let r = seededRandom(`${seed}:topic`) * total;
  let topic = topics[topics.length - 1];
  for (let i = 0; i < topics.length; i++) {
    r -= weights[i];
    if (r < 0) {
      topic = topics[i];
      break;
    }
  }
  const target = Math.max(0, DIFFICULTY_ORDER.indexOf(difficulty as Level));
  const inTopic = available.filter((q) => q.topicKey === topic);
  const distance = (q: T) => Math.abs(Math.max(0, DIFFICULTY_ORDER.indexOf(q.difficulty as Level)) - target);
  const best = Math.min(...inTopic.map(distance));
  const closest = inTopic.filter((q) => distance(q) === best).sort((a, b) => a.questionHash.localeCompare(b.questionHash));
  return closest[Math.floor(seededRandom(`${seed}:question`) * closest.length)];
}
