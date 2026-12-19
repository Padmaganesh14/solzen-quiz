import type { Types } from 'mongoose';
import type { Difficulty, OptionId } from '@portal/shared';
import { escapeRegex } from '../../lib/http';
import { Class, Enrollment, Subject } from '../../models/Academic';
import { Quiz, QuizAssignment, QuizVersion } from '../../models/Quiz';
import { normText } from '../ai/normalize';

type Id = Types.ObjectId;

/** A question as served by practice, reviews, flashcards and the Problem of the Day. */
export interface BankQuestion {
  questionHash: string;
  quizVersionId: Id;
  qid: string;
  subjectName: string;
  question: string;
  options: Array<{ id: OptionId; text: string; misconceptionTag?: string }>;
  correctOptionId: OptionId;
  explanation: string;
  topic: string;
  topicKey: string;
  difficulty: Difficulty;
}

/**
 * Quiz versions that must not leak answers yet: assigned to any of these classes and not closed
 * (upcoming or still open). Their questions are excluded from every self-practice surface.
 */
export async function lockedVersionIds(institutionId: Id, classIds: Id[]) {
  if (!classIds.length) return [] as Id[];
  return QuizAssignment.find({ institutionId, classId: { $in: classIds }, closedAt: null, dueAt: { $gt: new Date() } }).distinct('quizVersionId') as Promise<Id[]>;
}

/**
 * Distinct questions (by hash) from the institution's published, non-archived quiz versions for the
 * given subjects. Always filtered by `institutionId`, so another tenant's questions can never appear.
 */
export async function bankPool(opts: { institutionId: Id; subjectIds: Id[]; subjectNames: string[]; excludeVersionIds?: Id[]; excludeHashes?: string[]; search?: string; limit: number }): Promise<BankQuestion[]> {
  if (!opts.subjectIds.length && !opts.subjectNames.length) return [];
  const quizIds = await Quiz.find({ institutionId: opts.institutionId, status: { $ne: 'archived' }, latestVersion: { $gt: 0 } }).distinct('_id');
  if (!quizIds.length) return [];
  const rows = await QuizVersion.aggregate<{ _id: string; versionId: Id; subjectName: string; q: Omit<BankQuestion, 'questionHash' | 'quizVersionId' | 'subjectName' | 'topicKey'> }>([
    {
      $match: {
        institutionId: opts.institutionId,
        quizId: { $in: quizIds },
        ...(opts.excludeVersionIds?.length ? { _id: { $nin: opts.excludeVersionIds } } : {}),
        $or: [{ subjectId: { $in: opts.subjectIds } }, { subjectName: { $in: opts.subjectNames } }],
      },
    },
    { $sort: { createdAt: -1 } },
    { $unwind: '$questions' },
    // Practice, reviews and flashcards work with options to choose from; numeric questions are used in quizzes only.
    { $match: { 'questions.numeric': null } },
    ...(opts.search ? [{ $match: { 'questions.question': { $regex: escapeRegex(opts.search), $options: 'i' } } }] : []),
    { $group: { _id: '$questions.questionHash', versionId: { $first: '$_id' }, subjectName: { $first: '$subjectName' }, q: { $first: '$questions' } } },
    ...(opts.excludeHashes?.length ? [{ $match: { _id: { $nin: opts.excludeHashes } } }] : []),
    { $sort: { _id: 1 } },
    { $limit: opts.limit },
  ]);
  return rows.map((r) => ({
    questionHash: r._id,
    quizVersionId: r.versionId,
    qid: r.q.qid,
    subjectName: r.subjectName,
    question: r.q.question,
    options: r.q.options.map((o) => ({ id: o.id, text: o.text, ...(o.misconceptionTag ? { misconceptionTag: o.misconceptionTag } : {}) })),
    correctOptionId: r.q.correctOptionId,
    explanation: r.q.explanation,
    topic: r.q.topic,
    topicKey: normText(r.q.topic),
    difficulty: r.q.difficulty,
  }));
}

/** The student's active classes and their subjects (ids and names). */
export async function studentScope(institutionId: Id, studentId: Id) {
  const classIds = await Enrollment.find({ institutionId, studentId }).distinct('classId');
  const classes = await Class.find({ _id: { $in: classIds }, institutionId, status: 'active' }).select('subjectIds').lean();
  const subjectIds = [...new Map(classes.flatMap((c) => c.subjectIds).map((id) => [id.toString(), id])).values()];
  const subjects = await Subject.find({ _id: { $in: subjectIds }, institutionId }).select('name').lean();
  return { classIds: classes.map((c) => c._id), subjectIds: subjects.map((s) => s._id), subjectNames: subjects.map((s) => s.name) };
}

/** Practice pool for a student: their class subjects, minus questions of still-open assignments. */
export async function studentPool(institutionId: Id, studentId: Id, opts: { subjectName?: string; excludeHashes?: string[]; limit: number }) {
  const scope = await studentScope(institutionId, studentId);
  let { subjectIds, subjectNames } = scope;
  if (opts.subjectName) {
    const key = normText(opts.subjectName);
    const keep = subjectNames.map((n, i) => ({ n, id: subjectIds[i] })).filter((x) => normText(x.n) === key);
    subjectIds = keep.map((x) => x.id);
    subjectNames = keep.map((x) => x.n);
  }
  const locked = await lockedVersionIds(institutionId, scope.classIds);
  const pool = await bankPool({ institutionId, subjectIds, subjectNames, excludeVersionIds: locked, excludeHashes: opts.excludeHashes, limit: opts.limit });
  return { pool, locked, scope };
}
