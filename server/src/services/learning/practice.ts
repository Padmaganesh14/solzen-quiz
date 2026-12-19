import crypto from 'node:crypto';
import type { Types } from 'mongoose';
import { type PracticeSessionView, type StartPracticeInput, type StartRevisionInput } from '@portal/shared';
import { LEARNING } from '../../config/learning';
import { badRequest, conflict, isDuplicateKeyError, notFound } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { PracticeSession, type PracticeSessionDoc } from '../../models/Learning';
import { QuizAttempt, QuizVersion, StudentAnswer } from '../../models/Quiz';
import { normText } from '../ai/normalize';
import { onPracticeCompleted } from '../gamification/service';
import { nextDifficulty, pickNext, startingDifficulty } from './algorithms';
import { masteryFor, weakTopicsOf } from './mastery';
import { studentPool, type BankQuestion } from './pool';
import { recordMiss, todayOf } from './reviews';

type Id = Types.ObjectId;
type Item = PracticeSessionDoc['items'][number];

const itemOf = (q: Omit<BankQuestion, 'topicKey'> & { bankQuestionId?: Id | null }) => ({
  questionHash: q.questionHash,
  quizVersionId: q.quizVersionId ?? null,
  qid: q.qid ?? null,
  bankQuestionId: q.bankQuestionId ?? null,
  subjectName: q.subjectName,
  question: q.question,
  options: q.options.map((o) => ({ id: o.id, text: o.text })),
  correctOptionId: q.correctOptionId,
  explanation: q.explanation,
  topic: q.topic,
  difficulty: q.difficulty,
});

/** Student view: answers and explanations only for answered items. */
export function sessionView(s: PracticeSessionDoc): PracticeSessionView {
  return {
    id: s._id.toString(),
    kind: s.kind as 'adaptive' | 'revision',
    status: s.status as 'in_progress' | 'completed',
    title: s.title,
    targetCount: s.targetCount,
    answered: s.items.filter((i) => i.answeredAt).length,
    correct: s.correctCount,
    currentDifficulty: s.currentDifficulty ?? 'Medium',
    warnings: s.warnings ?? [],
    items: s.items.map((i: Item, index: number) => ({
      index,
      question: i.question,
      options: i.options.map((o) => ({ id: o.id, text: o.text })),
      topic: i.topic,
      difficulty: i.difficulty ?? 'Medium',
      subjectName: i.subjectName ?? undefined,
      ...(i.answeredAt && i.selectedOptionId
        ? { result: { selectedOptionId: i.selectedOptionId, isCorrect: Boolean(i.isCorrect), correctOptionId: i.correctOptionId, explanation: i.explanation } }
        : {}),
    })),
  };
}

/**
 * Older releases could add AI questions no teacher had approved (they carry a `bankQuestionId`).
 * Unanswered ones are withdrawn from an unfinished session. They were always added last, so the
 * positions of the other questions don't change. Answered ones stay as the student's history.
 */
async function withoutUnapproved(s: PracticeSessionDoc | null): Promise<PracticeSessionDoc | null> {
  if (!s || s.status !== 'in_progress' || !s.items.some((i) => i.bankQuestionId && !i.answeredAt)) return s;
  const keep = s.items.filter((i) => !i.bankQuestionId || i.answeredAt);
  const finished = keep.every((i) => i.answeredAt);
  const answered = s.items.filter((i) => i.answeredAt).length;
  const updated = await PracticeSession.findOneAndUpdate(
    // Guarded by the progress seen, so an answer saved meanwhile is never lost.
    { _id: s._id, status: 'in_progress', items: { $size: s.items.length }, correctCount: s.correctCount, [`items.${answered}.answeredAt`]: null },
    { $set: { items: keep, targetCount: keep.length, ...(finished ? { status: 'completed', completedAt: new Date() } : {}) } },
    { returnDocument: 'after' },
  ).lean();
  return (updated ?? (await PracticeSession.findById(s._id).lean())) as PracticeSessionDoc | null;
}

async function openSession(studentId: Id, kind: 'adaptive' | 'revision') {
  const s = await withoutUnapproved((await PracticeSession.findOne({ studentId, kind, status: 'in_progress' }).lean()) as PracticeSessionDoc | null);
  return s?.status === 'in_progress' ? s : null;
}

async function createSession(doc: Record<string, unknown> & { studentId: Id; kind: 'adaptive' | 'revision' }) {
  try {
    return (await PracticeSession.create(doc)).toObject() as PracticeSessionDoc;
  } catch (err) {
    // One open session per kind (partial unique index): a double click resumes the first.
    if (!isDuplicateKeyError(err)) throw err;
    const open = await openSession(doc.studentId, doc.kind);
    if (!open) throw err;
    return open;
  }
}

/** Mastery (0–1) by normalised topic, from the academic mastery rows (read-only). */
async function masteryMap(institutionId: Id, studentId: Id) {
  const rows = await masteryFor(institutionId, studentId);
  const map = new Map<string, number>();
  for (const r of rows) if (r.answered >= LEARNING.mastery.minAnswered) map.set(normText(r.topic), r.mastery / 100);
  return { rows, map };
}

/* --------------------------------- Adaptive --------------------------------- */

/**
 * "Practise my weak topics": questions from the institution's published bank for the student's
 * subjects, weighted toward low-mastery topics, with difficulty adjusted after every answer.
 */
export async function startAdaptive(institutionId: Id, studentId: Id, input: StartPracticeInput) {
  const open = await openSession(studentId, 'adaptive');
  if (open) return open;
  const [{ pool }, { map }] = await Promise.all([studentPool(institutionId, studentId, { subjectName: input.subjectName, limit: LEARNING.practice.poolLimit }), masteryMap(institutionId, studentId)]);
  if (!pool.length) throw badRequest('There are no published questions to practise yet. Check back after your teachers publish quizzes.');
  const id = new (await import('mongoose')).Types.ObjectId();
  const assessed = [...map.values()];
  const difficulty = startingDifficulty(assessed.length ? assessed.reduce((s, m) => s + m, 0) / assessed.length : LEARNING.practice.unknownMastery);
  const first = pickNext(pool, new Set(), map, difficulty, `${id}:0`)!;
  return createSession({
    _id: id,
    institutionId,
    studentId,
    kind: 'adaptive',
    title: input.subjectName ? `${input.subjectName}: weak-topic practice` : 'Weak-topic practice',
    subjectName: input.subjectName,
    targetCount: Math.min(input.questionCount, pool.length),
    currentDifficulty: difficulty,
    items: [itemOf(first)],
    warnings: pool.length < input.questionCount ? [`There ${pool.length === 1 ? 'is only 1 approved question' : `are only ${pool.length} approved questions`} to practise right now. Your teacher can add more.`] : [],
  });
}

/* --------------------------------- Revision --------------------------------- */

/**
 * Revision from mistakes: the student's wrong answers in the last N days, existing questions first.
 * If there are too few, it tops up from the teacher-approved bank in the same topics. It never
 * generates questions: nothing reaches a student without a teacher's approval (requirements v1.0, Section 3).
 */
export async function startRevision(institutionId: Id, studentId: Id, input: StartRevisionInput) {
  const open = await openSession(studentId, 'revision');
  if (open) return open;
  const since = new Date(Date.now() - input.days * 86_400_000);
  const { pool } = await studentPool(institutionId, studentId, { limit: LEARNING.practice.poolLimit });
  const allowed = new Map(pool.map((q) => [q.questionHash, q]));

  const chosen: Array<ReturnType<typeof itemOf>> = [];
  const seen = new Set<string>();
  const add = (q: ReturnType<typeof itemOf>) => {
    if (seen.has(q.questionHash) || chosen.length >= input.questionCount) return;
    seen.add(q.questionHash);
    chosen.push(q);
  };

  // 1. Wrong answers in graded attempts (most recent first), only from quizzes that are no longer open.
  const attempts = await QuizAttempt.find({ institutionId, studentId, status: 'submitted', submittedAt: { $gte: since } }).sort({ submittedAt: -1 }).select('_id quizVersionId').lean();
  const wrong = await StudentAnswer.find({ institutionId, attemptId: { $in: attempts.map((a) => a._id) }, isCorrect: false }).select('attemptId qid').lean();
  const versions = await QuizVersion.find({ _id: { $in: attempts.map((a) => a.quizVersionId) }, institutionId }).lean();
  for (const a of attempts) {
    const v = versions.find((x) => x._id.equals(a.quizVersionId));
    if (!v || v.showCorrectAnswers === false) continue;
    for (const w of wrong.filter((x) => x.attemptId.equals(a._id))) {
      const q = v.questions.find((x) => x.qid === w.qid);
      if (q && allowed.has(q.questionHash)) add(itemOf({ ...(q as unknown as BankQuestion), subjectName: v.subjectName, quizVersionId: v._id }));
    }
  }
  // 2. Wrong answers in recent practice.
  const sessions = await PracticeSession.find({ institutionId, studentId, updatedAt: { $gte: since } }).sort({ updatedAt: -1 }).lean();
  for (const s of sessions) for (const i of s.items) if (i.isCorrect === false && allowed.has(i.questionHash)) add(itemOf(allowed.get(i.questionHash)!));

  const mistakes = chosen.length;
  const topics = [...new Set(chosen.map((q) => q.topic))];
  const warnings: string[] = [];
  // 3. Top up from the bank in the same topics.
  if (chosen.length < LEARNING.revision.minQuestions && topics.length) {
    const keys = new Set(topics.map(normText));
    for (const q of pool) if (keys.has(q.topicKey)) add(itemOf(q));
  }
  // Students only ever get questions a teacher has approved, so a short bank is reported, never filled by the AI.
  if (chosen.length && chosen.length < LEARNING.revision.minQuestions) {
    warnings.push(`There ${chosen.length === 1 ? 'is only 1 approved question' : `are only ${chosen.length} approved questions`} to revise on ${topics.length === 1 ? topics[0] : 'these topics'} right now. Your teacher can add more.`);
  }
  if (!chosen.length) throw badRequest(mistakes ? 'No questions are available for revision right now.' : 'No recent mistakes to revise. Nice work!');
  return createSession({
    institutionId,
    studentId,
    kind: 'revision',
    title: 'Revision from mistakes',
    targetCount: chosen.length,
    currentDifficulty: 'Medium',
    items: chosen,
    warnings,
  });
}

/* ---------------------------------- Answers ---------------------------------- */

/**
 * Grades the current item on the server (never trusting client scores), schedules a review for a
 * miss, then picks the next adaptive question or completes the session. Only practice records
 * change: assignment attempts and academic mastery are untouched.
 */
export async function answerPractice(institutionId: Id, studentId: Id, sessionId: Id, index: number, selectedOptionId: string) {
  const session = await withoutUnapproved((await PracticeSession.findOne({ _id: sessionId, institutionId, studentId }).lean()) as PracticeSessionDoc | null);
  if (!session) throw notFound('Practice session not found');
  if (session.status !== 'in_progress') throw conflict('This practice session is finished');
  const item = session.items[index];
  if (!item || item.answeredAt) throw conflict('This question has already been answered');
  if (!item.options.some((o) => o.id === selectedOptionId)) throw badRequest('Unknown option');
  const isCorrect = selectedOptionId === item.correctOptionId;

  // Atomic: only the first answer to this item applies.
  const answered = (await PracticeSession.findOneAndUpdate(
    { _id: session._id, status: 'in_progress', [`items.${index}.answeredAt`]: null },
    { $set: { [`items.${index}.selectedOptionId`]: selectedOptionId, [`items.${index}.isCorrect`]: isCorrect, [`items.${index}.answeredAt`]: new Date() }, $inc: { correctCount: isCorrect ? 1 : 0 } },
    { returnDocument: 'after' },
  ).lean()) as PracticeSessionDoc | null;
  if (!answered) throw conflict('This question has already been answered');

  if (!isCorrect) {
    const today = await todayOf(institutionId);
    await recordMiss(institutionId, studentId, item as never, 'practice', `practice:${session._id}:${index}`, today).catch((err) => logger.error({ err }, 'review scheduling failed'));
  }

  let current = answered;
  const done = answered.items.filter((i) => i.answeredAt).length;
  if (answered.kind === 'adaptive' && done < answered.targetCount && answered.items.length === index + 1) {
    const difficulty = nextDifficulty(answered.currentDifficulty ?? 'Medium', isCorrect);
    const [{ pool }, { map }] = await Promise.all([studentPool(institutionId, studentId, { subjectName: answered.subjectName ?? undefined, limit: LEARNING.practice.poolLimit }), masteryMap(institutionId, studentId)]);
    const next = pickNext(pool, new Set(answered.items.map((i) => i.questionHash)), map, difficulty, `${answered._id}:${index + 1}`);
    if (next) {
      // Guarded by the item count, so a retried request can't push twice.
      current = ((await PracticeSession.findOneAndUpdate({ _id: answered._id, items: { $size: index + 1 } }, { $push: { items: itemOf(next) }, $set: { currentDifficulty: difficulty } }, { returnDocument: 'after' }).lean()) ?? answered) as PracticeSessionDoc;
    } else {
      current = ((await PracticeSession.findOneAndUpdate({ _id: answered._id }, { $set: { targetCount: done } }, { returnDocument: 'after' }).lean()) ?? answered) as PracticeSessionDoc;
    }
  }

  let rewards = null;
  const allDone = current.items.filter((i) => i.answeredAt).length >= current.targetCount;
  if (allDone) {
    const completed = await PracticeSession.findOneAndUpdate({ _id: current._id, status: 'in_progress' }, { $set: { status: 'completed', completedAt: new Date() } }, { returnDocument: 'after' }).lean();
    if (completed) current = completed as PracticeSessionDoc;
    rewards = await onPracticeCompleted(current); // idempotent: a retry returns the stored rewards
  }
  return { session: sessionView(current), result: { isCorrect, correctOptionId: item.correctOptionId, explanation: item.explanation }, rewards };
}

export async function getSession(institutionId: Id, studentId: Id, id: Id) {
  const s = await withoutUnapproved((await PracticeSession.findOne({ _id: id, institutionId, studentId }).lean()) as PracticeSessionDoc | null);
  if (!s) throw notFound('Practice session not found');
  return sessionView(s);
}

export async function recentSessions(institutionId: Id, studentId: Id) {
  const rows = (await PracticeSession.find({ institutionId, studentId }).sort({ createdAt: -1 }).limit(10).lean()) as PracticeSessionDoc[];
  return rows.map((s) => ({ id: s._id.toString(), kind: s.kind, title: s.title, status: s.status, answered: s.items.filter((i) => i.answeredAt).length, targetCount: s.targetCount, correct: s.correctCount, createdAt: (s as unknown as { createdAt: Date }).createdAt }));
}

/** Weak topics from academic mastery, for the practice page. */
export async function weakTopicsFor(institutionId: Id, studentId: Id) {
  return weakTopicsOf(await masteryFor(institutionId, studentId));
}

export const newCorrelationId = () => crypto.randomUUID();
