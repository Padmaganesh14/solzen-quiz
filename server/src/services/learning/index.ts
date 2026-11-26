import type { Types } from 'mongoose';
import { logger } from '../../lib/logger';
import { recomputeMastery } from './mastery';
import { safeScheduleAttemptMisses } from './reviews';

/**
 * Academic mastery and adaptive learning (Phase B).
 * `onAttemptGradedLearning` runs after every graded assignment attempt (manual submit, timer
 * auto-submit or expiry). It recomputes mastery and schedules reviews for missed questions. It never
 * throws and is idempotent: mastery is a full recompute, and each miss is keyed by attempt and question.
 */
export async function onAttemptGradedLearning(attempt: { _id: Types.ObjectId; institutionId: Types.ObjectId; studentId: Types.ObjectId }) {
  try {
    await recomputeMastery(attempt.institutionId, attempt.studentId);
  } catch (err) {
    logger.error({ err, attemptId: attempt._id.toString() }, 'Mastery recompute failed');
  }
  await safeScheduleAttemptMisses(attempt._id);
}

export * from './algorithms';
export { recomputeMastery, ensureMastery, masteryFor, weakTopicsOf, groupMastery } from './mastery';
export { dueReviews, answerReview, flashcards, gradeFlashcard, recordMiss, scheduleAttemptMisses } from './reviews';
export { startAdaptive, startRevision, answerPractice, getSession, recentSessions, weakTopicsFor } from './practice';
export { buildPlan, studyPlanFor } from './planner';
export { buildStudentPrompt, buildClassPrompt, fallbackStudent, fallbackClass, recommendationFor } from './recommendations';
export { misconceptions } from './misconceptions';
export { lockedVersionIds, studentPool, studentScope, bankPool } from './pool';
