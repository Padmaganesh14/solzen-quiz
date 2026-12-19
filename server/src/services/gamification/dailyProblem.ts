import crypto from 'node:crypto';
import type { Types } from 'mongoose';
import type { DailyProblemView, Difficulty, OptionId } from '@portal/shared';
import { GAMIFICATION } from '../../config/gamification';
import { badRequest, conflict, isDuplicateKeyError, notFound } from '../../lib/errors';
import { Class, Enrollment, Subject } from '../../models/Academic';
import { DailyProblem, DailyProblemResponse, XpEvent, type DailyProblemDoc } from '../../models/Gamification';
import { Quiz, QuizVersion } from '../../models/Quiz';
import { lockedVersionIds } from '../learning/pool';
import { addDays, dayIndex } from './time';

type Id = Types.ObjectId;
interface ClassLike {
  _id: Id;
  name: string;
  subjectIds: Id[];
}

interface Candidate {
  _id: string; // questionHash
  versionId: Id;
  subjectName: string;
  q: { qid: string; question: string; options: Array<{ id: OptionId; text: string }>; correctOptionId: OptionId; explanation: string; topic: string; difficulty: Difficulty };
}

async function classSubjects(institutionId: Id, klass: ClassLike) {
  const subjects = await Subject.find({ _id: { $in: klass.subjectIds }, institutionId }).select('name').lean();
  return { ids: subjects.map((s) => s._id), names: subjects.map((s) => s.name) };
}

/**
 * Distinct questions (by hash) from the institution's published quiz versions for the class's
 * subjects. Excludes archived quizzes, quizzes the class still has open or upcoming, and optionally
 * questions this class saw in the last 30 days.
 */
export async function candidatePool(institutionId: Id, klass: ClassLike, day: string, opts: { excludeRecent?: boolean; search?: string; limit?: number } = {}) {
  const { ids, names } = await classSubjects(institutionId, klass);
  if (!ids.length) return [];
  const quizIds = await Quiz.find({ institutionId, status: { $ne: 'archived' }, latestVersion: { $gt: 0 } }).distinct('_id');
  if (!quizIds.length) return [];
  const exclude =
    opts.excludeRecent === false
      ? []
      : await DailyProblem.find({ institutionId, classId: klass._id, day: { $gte: addDays(day, -GAMIFICATION.dailyProblem.noRepeatDays), $lt: day } }).distinct('questionHash');
  const search = opts.search?.trim();
  // Never reveal answers of a quiz this class still has open (or upcoming).
  const locked = await lockedVersionIds(institutionId, [klass._id]);
  return QuizVersion.aggregate<Candidate>([
    { $match: { institutionId, quizId: { $in: quizIds }, ...(locked.length ? { _id: { $nin: locked } } : {}), $or: [{ subjectId: { $in: ids } }, { subjectName: { $in: names } }] } },
    { $sort: { createdAt: -1 } },
    { $unwind: '$questions' },
    { $match: { 'questions.numeric': null } }, // answered by choosing an option
    ...(search ? [{ $match: { 'questions.question': { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } } }] : []),
    { $group: { _id: '$questions.questionHash', versionId: { $first: '$_id' }, subjectName: { $first: '$subjectName' }, q: { $first: '$questions' } } },
    { $match: { _id: { $nin: exclude } } },
    { $sort: { _id: 1 } },
    { $limit: opts.limit ?? GAMIFICATION.dailyProblem.candidateLimit },
  ]);
}

/** Deterministic index into a pool for (class, day): same inputs, same question. */
export function pickIndex(classId: string, day: string, size: number) {
  const h = crypto.createHash('sha256').update(`${classId}:${day}`).digest();
  return h.readUInt32BE(0) % size;
}

const snapshot = (c: Candidate) => ({
  quizVersionId: c.versionId,
  qid: c.q.qid,
  questionHash: c._id,
  subjectName: c.subjectName,
  question: c.q.question,
  options: c.q.options.map((o) => ({ id: o.id, text: o.text })),
  correctOptionId: c.q.correctOptionId,
  explanation: c.q.explanation,
  topic: c.q.topic,
  difficulty: c.q.difficulty,
});

/**
 * The class's problem for `day`. With `create`, picks one lazily on the first request; the unique
 * {classId, day} index makes concurrent first requests converge on a single row.
 */
export async function dailyProblemFor(institutionId: Id, klass: ClassLike, day: string, create: boolean): Promise<DailyProblemDoc | null> {
  const existing = await DailyProblem.findOne({ institutionId, classId: klass._id, day }).lean();
  if (existing || !create) return existing as DailyProblemDoc | null;
  const pool = await candidatePool(institutionId, klass, day);
  if (!pool.length) return null;
  const pick = pool[pickIndex(klass._id.toString(), day, pool.length)];
  try {
    const created = await DailyProblem.create({ institutionId, classId: klass._id, day, pickedBy: 'auto', ...snapshot(pick) });
    return created.toObject() as DailyProblemDoc;
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    return (await DailyProblem.findOne({ institutionId, classId: klass._id, day }).lean()) as DailyProblemDoc | null;
  }
}

/** Teacher override for today or a future day. Refused once any student has answered that day's problem. */
export async function overrideDailyProblem(institutionId: Id, klass: ClassLike, day: string, input: { quizVersionId: Id; qid: string }, teacherId: Id) {
  const version = await QuizVersion.findOne({ _id: input.quizVersionId, institutionId }).lean();
  if (!version) throw notFound('Question not found');
  const q = version.questions.find((x) => x.qid === input.qid);
  if (!q) throw notFound('Question not found');
  const { ids, names } = await classSubjects(institutionId, klass);
  const subjectOk = (version.subjectId && ids.some((id) => id.equals(version.subjectId!))) || names.includes(version.subjectName);
  if (!subjectOk) throw badRequest('Choose a question from one of this class’s subjects');
  const existing = await DailyProblem.findOne({ institutionId, classId: klass._id, day }).select('_id').lean();
  if (existing && (await DailyProblemResponse.exists({ dailyProblemId: existing._id }))) {
    throw conflict('Students have already answered this day’s problem, so it can no longer be changed');
  }
  const fields = {
    pickedBy: teacherId.toString(),
    ...snapshot({ _id: q.questionHash, versionId: version._id, subjectName: version.subjectName, q: q as Candidate['q'] }),
  };
  const update = () =>
    DailyProblem.findOneAndUpdate({ institutionId, classId: klass._id, day }, { $set: fields, $setOnInsert: { institutionId, classId: klass._id, day } }, { upsert: true, returnDocument: 'after' }).lean();
  try {
    return (await update()) as DailyProblemDoc;
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    return (await update()) as DailyProblemDoc; // lost an upsert race; the row exists now
  }
}

/** The student's classes that can have a Problem of the Day, in a stable order (by id). */
export async function studentClasses(institutionId: Id, studentId: Id) {
  const classIds = await Enrollment.find({ institutionId, studentId }).distinct('classId');
  return Class.find({ _id: { $in: classIds }, institutionId, status: 'active' }).select('name subjectIds').sort({ _id: 1 }).lean();
}

/**
 * A student sees one Problem of the Day. In several classes, it rotates across them by day:
 * class index = (days since epoch) mod (number of classes), so every class comes round in turn.
 */
export function rotatedClass<T extends { _id: Id }>(classes: T[], day: string): T | null {
  if (!classes.length) return null;
  return classes[dayIndex(day) % classes.length];
}

export async function todaysClassFor(institutionId: Id, studentId: Id, day: string) {
  return rotatedClass(await studentClasses(institutionId, studentId), day);
}

/** Student-facing view: the answer and explanation appear only once the student has answered. */
/** XP the ledger awarded for one Problem-of-the-Day answer. */
export async function dailyProblemXp(studentId: Id, responseId: Id) {
  const [row] = await XpEvent.aggregate<{ xp: number }>([{ $match: { studentId, sourceType: 'daily_problem', sourceId: responseId } }, { $group: { _id: null, xp: { $sum: '$amount' } } }]);
  return row?.xp ?? 0;
}

export function studentView(klass: { _id: Id; name: string }, day: string, dp: DailyProblemDoc | null, response: { selectedOptionId: string; isCorrect: boolean } | null, xpEarned?: number): DailyProblemView {
  if (!dp) return { id: null, classId: klass._id.toString(), className: klass.name, day, available: false, answered: false };
  return {
    id: dp._id.toString(),
    classId: klass._id.toString(),
    className: klass.name,
    day,
    available: true,
    subjectName: dp.subjectName ?? undefined,
    topic: dp.topic ?? undefined,
    difficulty: dp.difficulty ?? undefined,
    question: dp.question,
    options: dp.options.map((o) => ({ id: o.id, text: o.text })),
    answered: Boolean(response),
    ...(response
      ? { result: { selectedOptionId: response.selectedOptionId, isCorrect: response.isCorrect, correctOptionId: dp.correctOptionId, explanation: dp.explanation, ...(xpEarned !== undefined ? { xpEarned } : {}) } }
      : {}),
  };
}

/** The student's single problem for `day` (null when they are in no active class). */
export async function studentDailyProblem(institutionId: Id, studentId: Id, day: string): Promise<DailyProblemView | null> {
  const klass = await todaysClassFor(institutionId, studentId, day);
  if (!klass) return null;
  const dp = await dailyProblemFor(institutionId, klass, day, true);
  const response = dp ? await DailyProblemResponse.findOne({ studentId, dailyProblemId: dp._id }).lean() : null;
  return studentView(klass, day, dp, response, response ? await dailyProblemXp(studentId, response._id) : undefined);
}
