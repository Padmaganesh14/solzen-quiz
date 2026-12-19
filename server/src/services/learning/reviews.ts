import type { Types } from 'mongoose';
import type { Difficulty, Flashcard, ReviewItemView } from '@portal/shared';
import { LEARNING } from '../../config/learning';
import { conflict, isDuplicateKeyError, notFound } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { ReviewItem, type ReviewItemDoc } from '../../models/Learning';
import { QuizAttempt, QuizVersion, StudentAnswer } from '../../models/Quiz';
import { addDays, dayKey } from '../gamification/time';
import { institutionGamification } from '../gamification/service';
import { sm2 } from './algorithms';
import { lockedVersionIds, studentPool, studentScope, type BankQuestion } from './pool';

type Id = Types.ObjectId;
const S = LEARNING.sm2;

export async function todayOf(institutionId: Id) {
  const { timezone } = await institutionGamification(institutionId);
  return dayKey(new Date(), timezone);
}

type Snapshot = Pick<BankQuestion, 'questionHash' | 'question' | 'options' | 'correctOptionId' | 'explanation' | 'topic'> & { subjectName?: string | null; difficulty?: Difficulty | null; quizVersionId?: Id | null; qid?: string | null; bankQuestionId?: Id | null };

const snapshotOf = (q: Snapshot) => ({
  questionHash: q.questionHash,
  quizVersionId: q.quizVersionId ?? null,
  qid: q.qid ?? null,
  bankQuestionId: q.bankQuestionId ?? null,
  subjectName: q.subjectName ?? undefined,
  question: q.question,
  options: q.options.map((o) => ({ id: o.id, text: o.text })),
  correctOptionId: q.correctOptionId,
  explanation: q.explanation,
  topic: q.topic,
  difficulty: q.difficulty ?? 'Medium',
});

/**
 * Records a miss (or "don't know"): creates the review item, or lapses an existing one with SM-2
 * quality `qualityWrong`. `eventKey` identifies the miss so re-running for the same event is a no-op.
 */
export async function recordMiss(institutionId: Id, studentId: Id, q: Snapshot, origin: 'attempt' | 'practice' | 'flashcard', eventKey: string, today: string) {
  const existing = await ReviewItem.findOne({ studentId, questionHash: q.questionHash }).lean();
  if (existing) {
    if ((existing as { lastEventKey?: string }).lastEventKey === eventKey) return;
    const next = sm2(existing, S.qualityWrong);
    await ReviewItem.updateOne(
      { _id: existing._id, rev: existing.rev },
      // Missed in a published quiz: the stored copy becomes the teacher-approved one.
      { $set: { ...next, ...(q.quizVersionId ? snapshotOf(q) : {}), dueDay: addDays(today, S.firstReviewDays), lastEventKey: eventKey }, $inc: { lapses: 1, rev: 1 } },
    );
    return;
  }
  try {
    await ReviewItem.create({ institutionId, studentId, ...snapshotOf(q), easiness: S.initialEasiness, repetitions: 0, intervalDays: S.firstReviewDays, dueDay: addDays(today, S.firstReviewDays), origin, lastEventKey: eventKey });
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err; // concurrent miss of the same question: one row
  }
}

/**
 * After an attempt is graded: every wrong answer enters the review schedule. Skipped for quizzes
 * that hide correct answers from students, since reviews reveal the answer.
 */
export async function scheduleAttemptMisses(attemptId: Id) {
  const attempt = await QuizAttempt.findById(attemptId).lean();
  if (!attempt || attempt.status !== 'submitted') return;
  const version = await QuizVersion.findById(attempt.quizVersionId).lean();
  if (!version || version.showCorrectAnswers === false) return;
  const wrong = await StudentAnswer.find({ attemptId, isCorrect: false }).select('qid').lean();
  if (!wrong.length) return;
  const today = await todayOf(attempt.institutionId);
  for (const w of wrong) {
    const q = version.questions.find((x) => x.qid === w.qid);
    if (!q || q.numeric) continue; // reviews are answered by choosing an option
    await recordMiss(attempt.institutionId, attempt.studentId, { ...q, subjectName: version.subjectName, quizVersionId: version._id, qid: q.qid } as Snapshot, 'attempt', `attempt:${attemptId}:${q.qid}`, today);
  }
}

const reviewView = (r: ReviewItemDoc): ReviewItemView => ({
  id: r._id.toString(),
  question: r.question,
  options: r.options.map((o) => ({ id: o.id, text: o.text })),
  topic: r.topic,
  subjectName: r.subjectName ?? undefined,
  dueDay: r.dueDay,
  repetitions: r.repetitions,
  intervalDays: r.intervalDays,
});

/**
 * Older releases could give students AI questions no teacher had approved; those items carry a
 * `bankQuestionId`. They are kept but never served, until the question appears in a published quiz.
 */
const APPROVED = { bankQuestionId: null };

/** Items whose source quiz is still open for one of the student's classes, and unapproved ones, are held back. */
async function lockFilter(institutionId: Id, studentId: Id) {
  const { classIds } = await studentScope(institutionId, studentId);
  const locked = await lockedVersionIds(institutionId, classIds);
  return { ...APPROVED, ...(locked.length ? { quizVersionId: { $nin: locked } } : {}) };
}

export async function dueReviews(institutionId: Id, studentId: Id) {
  const today = await todayOf(institutionId);
  const filter = { institutionId, studentId, dueDay: { $lte: today }, ...(await lockFilter(institutionId, studentId)) };
  const [items, total, upcoming] = await Promise.all([
    ReviewItem.find(filter).sort({ dueDay: 1, _id: 1 }).limit(S.maxDueItems).lean(),
    ReviewItem.countDocuments(filter),
    ReviewItem.countDocuments({ institutionId, studentId, ...APPROVED, dueDay: { $gt: today, $lte: addDays(today, 7) } }),
  ]);
  return { today, total, upcoming, items: (items as ReviewItemDoc[]).map(reviewView) };
}

/** Grades a due review on the server and reschedules it with SM-2. One answer per due date. */
export async function answerReview(institutionId: Id, studentId: Id, id: Id, selectedOptionId: string) {
  const today = await todayOf(institutionId);
  const item = (await ReviewItem.findOne({ _id: id, institutionId, studentId, ...(await lockFilter(institutionId, studentId)) }).lean()) as ReviewItemDoc | null;
  if (!item) throw notFound('Review not found');
  if (item.dueDay > today) throw conflict('This review is not due yet');
  if (!item.options.some((o) => o.id === selectedOptionId)) throw notFound('Unknown option');
  const isCorrect = selectedOptionId === item.correctOptionId;
  const next = sm2(item, isCorrect ? S.qualityCorrect : S.qualityWrong);
  const dueDay = addDays(today, next.intervalDays);
  // Optimistic concurrency: a double submit finds rev changed and is rejected.
  const updated = await ReviewItem.findOneAndUpdate(
    { _id: item._id, rev: item.rev, dueDay: { $lte: today } },
    { $set: { ...next, dueDay, lastReviewedAt: new Date() }, $inc: { rev: 1, ...(isCorrect ? {} : { lapses: 1 }) } },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) throw conflict('This review was already answered');
  return { isCorrect, correctOptionId: item.correctOptionId, explanation: item.explanation, nextDueDay: dueDay, intervalDays: next.intervalDays };
}

/* -------------------------------- Flashcards -------------------------------- */

const optionText = (q: { options: Array<{ id: string; text: string }>; correctOptionId: string }) => q.options.find((o) => o.id === q.correctOptionId)?.text ?? '';

/**
 * Flashcards built from bank questions and explanations: due reviews first, then the student's
 * weak topics, then the rest of their subjects. Questions of still-open quizzes are excluded.
 */
export async function flashcards(institutionId: Id, studentId: Id, opts: { subjectName?: string; topic?: string; limit: number; weakTopicKeys: string[] }): Promise<Flashcard[]> {
  const today = await todayOf(institutionId);
  const [{ pool }, scheduled] = await Promise.all([
    studentPool(institutionId, studentId, { subjectName: opts.subjectName, limit: LEARNING.practice.poolLimit }),
    ReviewItem.find({ institutionId, studentId, ...(await lockFilter(institutionId, studentId)) }).lean(),
  ]);
  const byHash = new Map((scheduled as ReviewItemDoc[]).map((r) => [r.questionHash, r]));
  const topicKey = opts.topic?.trim().toLowerCase();
  const matches = (t: string) => !topicKey || t.toLowerCase() === topicKey;
  const weak = new Set(opts.weakTopicKeys);
  const cards: Flashcard[] = [];
  const push = (q: { questionHash: string; question: string; options: Array<{ id: string; text: string }>; correctOptionId: string; explanation: string; topic: string; subjectName?: string | null }) => {
    if (cards.some((c) => c.id === q.questionHash)) return;
    const r = byHash.get(q.questionHash);
    cards.push({ id: q.questionHash, front: q.question, back: optionText(q), explanation: q.explanation, topic: q.topic, subjectName: q.subjectName ?? undefined, scheduled: Boolean(r), dueDay: r?.dueDay ?? null });
  };
  (scheduled as ReviewItemDoc[]).filter((r) => r.dueDay <= today && matches(r.topic)).forEach(push);
  pool.filter((q) => weak.has(q.topicKey) && matches(q.topic)).forEach(push);
  pool.filter((q) => matches(q.topic)).forEach(push);
  return cards.slice(0, opts.limit);
}

/**
 * Know / Don't know. "Don't know" schedules (or lapses) the question; "Know" advances an existing,
 * due review item and is otherwise a no-op, so known cards do not flood the review queue.
 */
export async function gradeFlashcard(institutionId: Id, studentId: Id, questionHash: string, known: boolean) {
  const today = await todayOf(institutionId);
  const lock = await lockFilter(institutionId, studentId);
  const existing = (await ReviewItem.findOne({ institutionId, studentId, questionHash, ...lock }).lean()) as ReviewItemDoc | null;
  if (known) {
    if (!existing || existing.dueDay > today) return { scheduled: Boolean(existing), dueDay: existing?.dueDay ?? null };
    const next = sm2(existing, S.qualityKnown);
    const dueDay = addDays(today, next.intervalDays);
    await ReviewItem.updateOne({ _id: existing._id, rev: existing.rev }, { $set: { ...next, dueDay, lastReviewedAt: new Date() }, $inc: { rev: 1 } });
    return { scheduled: true, dueDay };
  }
  let snapshot: Snapshot | null = existing as unknown as Snapshot | null;
  if (!snapshot) {
    const { pool } = await studentPool(institutionId, studentId, { limit: LEARNING.practice.poolLimit });
    snapshot = pool.find((q) => q.questionHash === questionHash) ?? null;
  }
  if (!snapshot) throw notFound('Flashcard not found');
  await recordMiss(institutionId, studentId, snapshot, 'flashcard', `flashcard:${today}:${questionHash}`, today);
  return { scheduled: true, dueDay: addDays(today, S.firstReviewDays) };
}

export async function safeScheduleAttemptMisses(attemptId: Id) {
  try {
    await scheduleAttemptMisses(attemptId);
  } catch (err) {
    logger.error({ err, attemptId: attemptId.toString() }, 'Review scheduling failed');
  }
}
