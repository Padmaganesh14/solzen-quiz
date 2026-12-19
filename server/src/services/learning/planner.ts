import type { Types } from 'mongoose';
import type { PlanDay } from '@portal/shared';
import { LEARNING } from '../../config/learning';
import { ReviewItem } from '../../models/Learning';
import { QuizAssignment, QuizAttempt } from '../../models/Quiz';
import { institutionGamification } from '../gamification/service';
import { addDays, dayKey, daysBetween } from '../gamification/time';
import { masteryFor, weakTopicsOf } from './mastery';

type Id = Types.ObjectId;

export interface PlanInput {
  today: string;
  /** Pending assignments with their due day (institution time zone). */
  assignments: Array<{ id: string; title: string; dueDay: string }>;
  /** Number of reviews due per day; overdue reviews are counted on `today`. */
  reviewsByDay: Map<string, number>;
  weakTopics: string[];
  hasRecentMistakes: boolean;
}

/**
 * Rule-based weekly plan (no AI):
 * 1. each pending assignment goes on the day before it is due (or today if that has passed);
 * 2. due reviews go on the day they fall due;
 * 3. weak-topic practice fills the lightest days, one topic per day in rotation;
 * 4. one revision-from-mistakes slot on the lightest remaining day, if there are recent mistakes.
 * At most `maxItemsPerDay` items per day.
 */
export function buildPlan(input: PlanInput): PlanDay[] {
  const { days, maxItemsPerDay } = LEARNING.planner;
  const plan: PlanDay[] = Array.from({ length: days }, (_, i) => ({ day: addDays(input.today, i), items: [] }));
  const at = (day: string) => plan[Math.max(0, Math.min(days - 1, daysBetween(input.today, day)))];
  const fits = (d: PlanDay) => d.items.length < maxItemsPerDay;

  for (const a of [...input.assignments].sort((x, y) => x.dueDay.localeCompare(y.dueDay))) {
    if (daysBetween(input.today, a.dueDay) >= days + 1) continue;
    const slot = at(addDays(a.dueDay, -1));
    const target = fits(slot) ? slot : plan.find(fits);
    target?.items.push({ kind: 'assignment', title: a.title, detail: a.dueDay === input.today ? 'Due today' : `Due ${a.dueDay}`, link: `/student/quizzes/${a.id}` });
  }
  for (const d of plan) {
    const n = input.reviewsByDay.get(d.day) ?? 0;
    if (n && fits(d)) d.items.push({ kind: 'review', title: `Review ${n} question${n === 1 ? '' : 's'}`, detail: 'Spaced repetition: a few minutes', link: '/student/practice' });
  }
  const lightest = () => [...plan].filter(fits).sort((a, b) => a.items.length - b.items.length || a.day.localeCompare(b.day));
  if (input.hasRecentMistakes) {
    const d = lightest()[0];
    d?.items.push({ kind: 'revision', title: 'Revise your recent mistakes', detail: 'A short set built from questions you missed', link: '/student/practice' });
  }
  if (input.weakTopics.length) {
    let t = 0;
    for (const d of lightest().slice(0, Math.min(days, input.weakTopics.length * 2))) {
      const topic = input.weakTopics[t++ % input.weakTopics.length];
      d.items.push({ kind: 'practice', title: `Practise ${topic}`, detail: 'Adaptive practice, about 10 minutes', link: '/student/practice' });
    }
  }
  return plan;
}

export async function studyPlanFor(institutionId: Id, studentId: Id) {
  const { timezone } = await institutionGamification(institutionId);
  const today = dayKey(new Date(), timezone);
  const now = new Date();
  const horizon = new Date(now.getTime() + LEARNING.planner.days * 86_400_000);
  const [assignments, rows, reviews, recentWrong] = await Promise.all([
    QuizAssignment.find({ institutionId, studentIds: studentId, closedAt: null, dueAt: { $gt: now }, startAt: { $lte: horizon } }).select('title dueAt').lean(),
    masteryFor(institutionId, studentId),
    ReviewItem.find({ institutionId, studentId, bankQuestionId: null, dueDay: { $lte: addDays(today, LEARNING.planner.days - 1) } }).select('dueDay').lean(),
    ReviewItem.exists({ institutionId, studentId, updatedAt: { $gte: new Date(now.getTime() - LEARNING.revision.defaultDays * 86_400_000) }, lapses: { $gte: 0 } }),
  ]);
  const done = new Set((await QuizAttempt.find({ institutionId, studentId, status: 'submitted', assignmentId: { $in: assignments.map((a) => a._id) } }).distinct('assignmentId')).map(String));
  const reviewsByDay = new Map<string, number>();
  for (const r of reviews) {
    const d = r.dueDay < today ? today : r.dueDay;
    reviewsByDay.set(d, (reviewsByDay.get(d) ?? 0) + 1);
  }
  return {
    today,
    days: buildPlan({
      today,
      assignments: assignments.filter((a) => !done.has(a._id.toString())).map((a) => ({ id: a._id.toString(), title: a.title, dueDay: dayKey(a.dueAt, timezone) })),
      reviewsByDay,
      weakTopics: weakTopicsOf(rows).map((r) => r.topic),
      hasRecentMistakes: Boolean(recentWrong),
    }),
  };
}
