/**
 * Examination attempts: start, recovery, autosave, navigation, violations and final grading.
 *
 * Everything that matters is decided here on the server: availability, eligibility, attempt
 * limits, the deadline, which page may write to an attempt, which answers may still change and
 * the score. Browser events reported by the client only ever make the policy stricter for the
 * student (a recorded violation, an earlier end); they can never extend time or change marks.
 */
import { Types } from 'mongoose';
import { checkNumeric, feedbackCaseOf, feedbackModeOf, numericText, readNumericAnswer, type Confidence, type ContentLanguage, type NavigationPolicy, type RecoveryPolicy, type SubmissionReason, type ViolationInput, type ViolationPolicy, type ViolationResponse, type ViolationType } from '@portal/shared';
import { AppError, badRequest, conflict, forbidden, isDuplicateKeyError, notFound } from '../lib/errors';
import { randomToken, safeEqual, sha256 } from '../lib/crypto';
import { logger } from '../lib/logger';
import { QuizAssignment, QuizAttempt, QuizVersion, StudentAnswer, type QuizAssignmentDoc, type QuizVersionDoc } from '../models';
import { DEFAULT_CLASS_BAND, type ClassBand } from '@portal/shared';
import { reportFeedback } from './feedback/review';
import { notify } from './notify';
import { loadFeedback, servable, type VersionQuestion } from './feedback/service';
import { assignTips, personalFeedback, type AnswerState } from './feedback/view';
import { fingerprintText } from './ai/fingerprint';
import { feedbackPolicy, gradeAnswer, gradeAttempt, isRight } from './grading';
import { onAttemptGradedLearning } from './learning';
import { onAttemptGraded } from './gamification';

export type Attempt = InstanceType<typeof QuizAttempt>;
type Version = QuizVersionDoc;
interface Ctx { institutionId: Types.ObjectId; userId: Types.ObjectId }

/** Answers submitted within this grace period after the deadline are still accepted (network latency). */
export const GRACE_MS = 30_000;
/** Browser events closer together than this are one incident (blur + visibilitychange fire together). */
export const VIOLATION_DEDUPE_MS = 1_500;
const MAX_STORED_VIOLATIONS = 200;

export const VIOLATION_LABELS: Record<ViolationType, string> = {
  BACK_NAVIGATION: 'Browser back navigation',
  VISIBILITY_HIDDEN: 'Examination page hidden',
  FULLSCREEN_EXIT: 'Left full screen',
  TAB_SWITCH: 'Switched to another tab or window',
  REFRESH: 'Page reloaded or reopened',
  NAVIGATION_AWAY: 'Tried to leave the examination',
};

/* --------------------------------- Policy ---------------------------------- */

/**
 * The examination policy of a published version. Versions are read with `.lean()`, so versions
 * published before examination mode existed have no such fields and fall back to the old,
 * unrestricted behaviour (and no pass mark).
 */
export function examPolicyOf(v: Partial<Version>) {
  return {
    passingPercentage: typeof v.passingPercentage === 'number' ? v.passingPercentage : null,
    navigationPolicy: (v.navigationPolicy ?? 'free') as NavigationPolicy,
    requireFullscreen: Boolean(v.requireFullscreen),
    violationPolicy: (v.violationPolicy ?? 'WARNING_ONLY') as ViolationPolicy,
    violationLimit: Math.max(1, v.violationLimit ?? 3),
    recoveryPolicy: (v.recoveryPolicy ?? 'ALLOW_RESUME') as RecoveryPolicy,
    feedbackMode: feedbackModeOf(v),
  };
}

/**
 * The version behind an attempt (or an assignment). With shuffling on, an attempt sees the
 * questions in its own order, worked out from its id: every request, including the checks of
 * forward-only navigation, then agrees on the order without storing it.
 */
export const versionOf = async (of: { _id: Types.ObjectId; quizVersionId: Types.ObjectId; attemptNumber?: number }) => {
  const v = await QuizVersion.findById(of.quizVersionId).lean();
  if (!v) throw notFound('Quiz version not found');
  if (v.shuffleQuestions && of.attemptNumber !== undefined) {
    const rank = new Map(v.questions.map((q) => [q.qid, sha256(`${of._id}:${q.qid}`)]));
    v.questions.sort((a, b) => (rank.get(a.qid)! < rank.get(b.qid)! ? -1 : 1));
  }
  return v as Version;
};

export async function myAttempt(ctx: Ctx, id: Types.ObjectId, withSession = false) {
  // Scoped by institution AND owner: another student's (or institution's) attempt is simply not found.
  const q = QuizAttempt.findOne({ _id: id, institutionId: ctx.institutionId, studentId: ctx.userId });
  const attempt = withSession ? await q.select('+sessionKeyHash') : await q;
  if (!attempt) throw notFound('Attempt not found');
  return attempt;
}

const remainingOf = (attempt: { deadlineAt: Date }, now = Date.now()) => Math.max(0, attempt.deadlineAt.getTime() - now);
const isOverdue = (attempt: { deadlineAt: Date }, now = Date.now()) => attempt.deadlineAt.getTime() + GRACE_MS < now;

/* -------------------------------- Grading ---------------------------------- */

/**
 * Grades every answer from the stored key and closes the attempt. Idempotent and race-safe: the
 * status filter lets exactly one caller close it; everyone else gets the already-closed attempt.
 */
export async function finalizeAttempt(attempt: Attempt, version: Version, reason: SubmissionReason, terminationReason?: string) {
  const answers = await StudentAnswer.find({ attemptId: attempt._id }).lean();
  const selected = new Map(answers.map((a) => [a.qid, a.selectedOptionId]));
  const confidenceOf = new Map(answers.map((a) => [a.qid, (a.confidence ?? null) as Confidence | null]));
  const result = gradeAttempt(version.questions, selected, version.negativeMarking);
  const passing = examPolicyOf(version).passingPercentage;
  const now = new Date();
  const closed = await QuizAttempt.findOneAndUpdate(
    { _id: attempt._id, status: 'in_progress' },
    {
      status: 'submitted',
      submittedAt: now,
      autoSubmitted: reason !== 'manual',
      submissionReason: reason,
      ...(terminationReason ? { terminated: true, terminationReason, terminatedAt: now } : {}),
      score: result.score,
      maxScore: result.maxScore,
      percentage: result.percentage,
      passed: passing === null ? null : result.percentage >= passing,
      correctCount: result.correctCount,
      incorrectCount: result.incorrectCount,
      unansweredCount: result.unansweredCount,
      topicStats: result.topicStats,
    },
    { returnDocument: 'after' },
  );
  if (!closed) return (await QuizAttempt.findById(attempt._id))!; // already closed by a concurrent request
  await Promise.all(
    result.graded.map((g) => {
      const q = version.questions.find((x) => x.qid === g.qid)!;
      return StudentAnswer.updateOne(
        { attemptId: attempt._id, qid: g.qid },
        { $set: { isCorrect: g.isCorrect, marksAwarded: g.marksAwarded, topic: q.topic, feedbackCase: feedbackCaseOf(g.isCorrect, confidenceOf.get(g.qid)) }, $setOnInsert: { institutionId: attempt.institutionId, studentId: attempt.studentId, quizId: attempt.quizId, selectedOptionId: null } },
        { upsert: true },
      );
    }),
  );
  // Academic mastery + review schedule, then XP. Neither throws, so grading can't be broken; both idempotent.
  await onAttemptGradedLearning(closed);
  await onAttemptGraded(closed);
  return closed;
}

/** Auto-submits an open attempt whose server deadline (plus grace) has passed. */
export async function expireIfNeeded(attempt: Attempt) {
  if (attempt.status === 'in_progress' && isOverdue(attempt)) return finalizeAttempt(attempt, await versionOf(attempt), 'timeout');
  return attempt;
}

/**
 * Closes every overdue open attempt, so abandoned examinations are graded on time even if the
 * student never comes back. Run periodically by the server; returns how many were closed.
 */
export async function sweepOverdueAttempts(now = Date.now(), limit = 200) {
  const overdue = await QuizAttempt.find({ status: 'in_progress', deadlineAt: { $lt: new Date(now - GRACE_MS) } }).limit(limit);
  let closed = 0;
  for (const attempt of overdue) {
    try {
      await finalizeAttempt(attempt, await versionOf(attempt), 'timeout');
      closed++;
    } catch (err) {
      logger.error({ err, attemptId: attempt._id.toString() }, 'overdue attempt sweep failed');
    }
  }
  return closed;
}

/* ------------------------------ Exam sessions ------------------------------ */

/**
 * Each examination page holds a random key in memory, created when the page loads. Only the page
 * whose key matches the stored hash may write to the attempt. A reload or a second tab has a new
 * key, which is how the server — not the browser — detects recovery and applies the policy.
 */
export function checkSession(attempt: Attempt & { sessionKeyHash?: string | null }, key: string | undefined) {
  if (!attempt.sessionKeyHash) return; // attempt started without a session (older clients / API use)
  if (!key || !safeEqual(sha256(key), attempt.sessionKeyHash)) {
    throw new AppError(409, 'EXAM_SESSION_REPLACED', 'This examination is open in another window or the page was reloaded. Reopen it from your quizzes.');
  }
}

function sessionResponse(attempt: Attempt, resumed: boolean, sessionKey?: string) {
  const open = attempt.status === 'in_progress';
  return {
    attemptId: attempt._id.toString(),
    resumed,
    sessionKey: open ? sessionKey : undefined,
    status: attempt.status as 'in_progress' | 'submitted',
    deadlineAt: attempt.deadlineAt,
    serverNow: new Date(),
    remainingMs: open ? remainingOf(attempt) : 0,
    terminated: Boolean(attempt.terminated),
    reason: attempt.terminationReason ?? undefined,
  };
}

/**
 * Re-enters an open attempt from a page holding `sessionKey`. Same page (same key): a no-op.
 * Different page: a recovery — allowed (key rotated, the old page loses write access) or, when the
 * institution disabled recovery, the attempt is ended and graded with the answers saved so far.
 */
export async function resumeExam(attempt: Attempt & { sessionKeyHash?: string | null }, v: Version, sessionKey: string | undefined) {
  attempt = await expireIfNeeded(attempt);
  if (attempt.status !== 'in_progress') return sessionResponse(attempt, false);
  // Same page (or a repeated click / StrictMode double effect): nothing changes.
  if (attempt.sessionKeyHash && sessionKey && safeEqual(sha256(sessionKey), attempt.sessionKeyHash)) return sessionResponse(attempt, false, sessionKey);
  // Attempt opened without a session by a client that still sends none: unchanged legacy behaviour.
  if (!attempt.sessionKeyHash && !sessionKey) return sessionResponse(attempt, false);

  const policy = examPolicyOf(v);
  const now = new Date();
  const key = sessionKey ?? randomToken(24);
  const hash = sha256(key);
  // A different page took over a session that some page held: a reload, reopen or second tab.
  // (The first page to attach to an attempt started without a key is not a recovery.)
  const recovery = Boolean(attempt.sessionKeyHash);
  if (recovery && policy.recoveryPolicy === 'TERMINATE_ON_REFRESH') {
    await QuizAttempt.updateOne({ _id: attempt._id, status: 'in_progress' }, { $push: { violations: { $each: [{ type: 'REFRESH', at: now, counted: true }], $slice: -MAX_STORED_VIOLATIONS } }, $inc: { violationCount: 1 } });
    const closed = await finalizeAttempt(attempt, v, 'recovery_disabled', 'The examination page was reloaded or reopened, and this examination does not allow recovery.');
    return sessionResponse(closed, true);
  }
  const updated = await QuizAttempt.findOneAndUpdate(
    { _id: attempt._id, status: 'in_progress' },
    {
      $set: { sessionKeyHash: hash, sessionIssuedAt: now },
      $inc: { resumeCount: recovery ? 1 : 0 },
      // Recorded for the teacher; recovery is allowed, so it does not count towards the limit.
      ...(recovery ? { $push: { violations: { $each: [{ type: 'REFRESH', at: now, counted: false, detail: 'Attempt recovered' }], $slice: -MAX_STORED_VIOLATIONS } } } : {}),
    },
    { returnDocument: 'after' },
  );
  if (!updated) return sessionResponse((await QuizAttempt.findById(attempt._id))!, false);
  return sessionResponse(updated, recovery, key);
}

/**
 * Starts (or re-enters) the student's examination for an assignment. Validates the window and
 * attempt limit, creates the attempt with a server start time and deadline, and is safe under
 * repeated clicks: the partial unique index allows only one open attempt per student.
 */
export async function startExam(ctx: Ctx, a: QuizAssignmentDoc, v: Version, opts: { sessionKey?: string; acceptInstructions?: boolean }) {
  const findOpen = () => QuizAttempt.findOne({ assignmentId: a._id, studentId: ctx.userId, status: 'in_progress' }).select('+sessionKeyHash');
  const open = await findOpen();
  if (open) {
    const after = await expireIfNeeded(open);
    if (after.status === 'in_progress') return { created: false, session: await resumeExam(open, v, opts.sessionKey) };
  }
  const now = new Date();
  if (a.startAt > now) throw forbidden('This quiz has not opened yet');
  if (a.closedAt || a.dueAt <= now) throw forbidden('This quiz is closed');
  if (!v.questions.length) throw forbidden('This quiz has no questions');
  const used = await QuizAttempt.countDocuments({ assignmentId: a._id, studentId: ctx.userId });
  if (used >= v.maxAttempts) throw forbidden('You have used all your attempts for this quiz');
  const deadline = v.durationMinutes ? new Date(Math.min(now.getTime() + v.durationMinutes * 60_000, a.dueAt.getTime())) : a.dueAt;
  // Strict recovery needs a session key even for clients that did not send one.
  const key = opts.sessionKey ?? (examPolicyOf(v).recoveryPolicy === 'TERMINATE_ON_REFRESH' ? randomToken(24) : undefined);
  try {
    const attempt = await QuizAttempt.create({
      institutionId: ctx.institutionId,
      assignmentId: a._id,
      quizId: a.quizId,
      quizVersionId: a.quizVersionId,
      studentId: ctx.userId,
      classId: a.classId,
      attemptNumber: used + 1,
      startedAt: now,
      deadlineAt: deadline,
      maxScore: v.totalMarks,
      subjectName: a.subjectName,
      instructionsAcceptedAt: opts.acceptInstructions ? now : undefined,
      ...(key ? { sessionKeyHash: sha256(key), sessionIssuedAt: now } : {}),
    });
    return { created: true, session: sessionResponse(attempt, false, key) };
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    // A repeated click or a second tab raced us: the unique indexes let only one attempt through.
    const existing = await findOpen();
    if (existing) return { created: false, session: await resumeExam(existing, v, opts.sessionKey) };
    throw conflict('Another attempt was started at the same time. Refresh and try again.');
  }
}

/* --------------------------------- Writes ---------------------------------- */

function assertWritable(attempt: Attempt) {
  if (attempt.status === 'in_progress') return;
  if (attempt.terminated) throw new AppError(409, 'ATTEMPT_TERMINATED', `This examination was ended: ${attempt.terminationReason ?? 'security policy'}`);
  throw conflict('This attempt has already been submitted');
}

/** Rejects writes after the deadline, closing the attempt (410 so the client goes to the result). */
async function assertInTime(attempt: Attempt) {
  if (!isOverdue(attempt)) return;
  await expireIfNeeded(attempt);
  throw new AppError(410, 'EXPIRED', 'Time is up. Your answers have been submitted.');
}

function questionIndex(v: Version, qid: string) {
  const i = v.questions.findIndex((x) => x.qid === qid);
  if (i < 0) throw badRequest('Unknown question');
  return i;
}

export interface AnswerRow {
  qid: string;
  selectedOptionId: string | null;
  locked: boolean;
  isCorrect: boolean | null;
  markedForReview?: boolean;
  confidence?: Confidence | null;
  language?: ContentLanguage | null;
  timeMs?: number | null;
}

/** Saves one answer. Ownership, timing, navigation, locking and ordering are all checked here. */
export async function saveAnswer(attempt: Attempt, v: Version, body: { questionId: string; selectedOptionId: string | null; lock?: boolean; seq?: number; confidence?: Confidence | null; language?: ContentLanguage; timeMs?: number }) {
  assertWritable(attempt);
  await assertInTime(attempt);
  const i = questionIndex(v, body.questionId);
  const q = v.questions[i];
  if (examPolicyOf(v).navigationPolicy === 'sequential' && i !== attempt.currentIndex) throw new AppError(409, 'QUESTION_CLOSED', 'This question can no longer be changed.');
  const selected = body.selectedOptionId;
  if (selected && q.numeric && !readNumericAnswer(selected)) throw badRequest('Enter a number, such as 12.5 or 3/4');
  if (selected && !q.numeric && !q.options.some((o) => o.id === selected)) throw badRequest('Unknown option');
  const lock = v.immediateFeedback && Boolean(body.lock);
  if (lock && !selected) throw badRequest('Choose an answer before checking it');
  if (body.confidence && !selected) throw badRequest('Choose an answer before saying how sure you are');
  // Older clients send no confidence: the stored one is kept. A cleared answer clears it.
  const confidence = !selected ? null : body.confidence;
  const extra = { ...(confidence !== undefined ? { confidence } : {}), ...(body.language ? { language: body.language } : {}), ...(body.timeMs !== undefined ? { timeMs: body.timeMs } : {}) };
  const graded = lock ? gradeAnswer(q, selected, v.negativeMarking) : null;
  const filter: Record<string, unknown> = { attemptId: attempt._id, qid: q.qid, locked: { $ne: true } };
  if (body.seq !== undefined) filter.seq = { $lt: body.seq };
  // A locked answer, or a newer save, makes the filter miss; the upsert then hits the unique index.
  try {
    await StudentAnswer.updateOne(
      filter,
      {
        $set: { selectedOptionId: selected, locked: lock, answeredAt: new Date(), topic: q.topic, ...extra, ...(body.seq !== undefined ? { seq: body.seq } : {}), ...(graded ? { isCorrect: graded.isCorrect, marksAwarded: graded.marksAwarded } : {}) },
        $setOnInsert: { institutionId: attempt.institutionId, studentId: attempt.studentId, quizId: attempt.quizId },
      },
      { upsert: true },
    );
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    const current = await StudentAnswer.findOne({ attemptId: attempt._id, qid: q.qid }).lean();
    if (current?.locked) throw conflict('This answer is locked and can no longer be changed');
    // Stale retry: a newer selection is already stored. Report it so the client can reconcile.
    return { stale: true, question: questionView(v, q, current as unknown as AnswerRow, false) };
  }
  const stored = await StudentAnswer.findOne({ attemptId: attempt._id, qid: q.qid }).select('markedForReview confidence language timeMs').lean();
  const ans = { qid: q.qid, selectedOptionId: selected, locked: lock, isCorrect: graded?.isCorrect ?? null, confidence: (stored?.confidence ?? null) as Confidence | null, language: (stored?.language ?? 'en') as ContentLanguage, timeMs: stored?.timeMs ?? null };
  return { stale: false, question: questionView(v, q, { ...ans, markedForReview: Boolean(stored?.markedForReview) }, false) };
}

export async function markForReview(attempt: Attempt, v: Version, body: { questionId: string; marked: boolean }) {
  assertWritable(attempt);
  await assertInTime(attempt);
  const q = v.questions[questionIndex(v, body.questionId)];
  await StudentAnswer.updateOne(
    { attemptId: attempt._id, qid: q.qid },
    { $set: { markedForReview: body.marked }, $setOnInsert: { institutionId: attempt.institutionId, studentId: attempt.studentId, quizId: attempt.quizId, topic: q.topic, selectedOptionId: null } },
    { upsert: true },
  );
  return { questionId: q.qid, marked: body.marked };
}

/** Moves to a question. Sequential examinations only move forward, one question at a time. */
export async function navigate(attempt: Attempt, v: Version, index: number) {
  assertWritable(attempt);
  await assertInTime(attempt);
  if (index >= v.questions.length) throw badRequest('Unknown question');
  if (examPolicyOf(v).navigationPolicy === 'free') {
    await QuizAttempt.updateOne({ _id: attempt._id, status: 'in_progress' }, { $set: { currentIndex: index } });
    return { currentIndex: index };
  }
  if (index === attempt.currentIndex) return { currentIndex: index }; // retried request
  if (index !== attempt.currentIndex + 1) throw new AppError(409, 'SEQUENTIAL_ONLY', index < attempt.currentIndex ? 'Going back is not allowed in this examination.' : 'Answer the questions in order.');
  const moved = await QuizAttempt.updateOne({ _id: attempt._id, status: 'in_progress', currentIndex: index - 1 }, { $set: { currentIndex: index } });
  if (!moved.modifiedCount) {
    const fresh = await QuizAttempt.findById(attempt._id).select('currentIndex').lean();
    if (fresh?.currentIndex !== index) throw new AppError(409, 'SEQUENTIAL_ONLY', 'Answer the questions in order.');
  }
  return { currentIndex: index };
}

/**
 * Records a browser event with the server's timestamp and applies the violation policy. The
 * browser can always fail to report (or lie); that only ever means fewer consequences for events
 * the server cannot observe — never more time or marks.
 */
export async function recordViolation(attempt: Attempt, v: Version, input: ViolationInput): Promise<ViolationResponse> {
  assertWritable(attempt);
  await assertInTime(attempt);
  const policy = examPolicyOf(v);
  const now = new Date();
  // Leaving full screen only counts when full screen is required; it is still logged.
  const counted = input.type !== 'FULLSCREEN_EXIT' || policy.requireFullscreen;
  const entry = { type: input.type, at: now, clientAt: input.clientAt, detail: input.detail, counted };
  const updated = await QuizAttempt.findOneAndUpdate(
    { _id: attempt._id, status: 'in_progress', $or: [{ lastViolationAt: null }, { lastViolationAt: { $lt: new Date(now.getTime() - VIOLATION_DEDUPE_MS) } }] },
    { $push: { violations: { $each: [entry], $slice: -MAX_STORED_VIOLATIONS } }, $inc: { violationCount: counted ? 1 : 0 }, $set: { lastViolationAt: now } },
    { returnDocument: 'after' },
  );
  const base = { violationLimit: policy.violationLimit, policy: policy.violationPolicy };
  if (!updated) {
    const fresh = (await QuizAttempt.findById(attempt._id))!;
    assertWritable(fresh);
    return { ...base, recorded: false, violationCount: fresh.violationCount, terminated: false, message: 'Already recorded.' };
  }
  const count = updated.violationCount;
  if (counted && policy.violationPolicy === 'TERMINATE_ATTEMPT' && count >= policy.violationLimit) {
    await finalizeAttempt(updated, v, 'violation', `${VIOLATION_LABELS[input.type]} (violation ${count} of ${policy.violationLimit}).`);
    return { ...base, recorded: true, violationCount: count, terminated: true, message: 'Your examination has ended because of repeated security violations. Your saved answers were submitted.' };
  }
  const message = !counted
    ? 'Noted. This does not count as a violation for this examination.'
    : policy.violationPolicy === 'TERMINATE_ATTEMPT'
      ? `Warning ${count} of ${policy.violationLimit}: ${VIOLATION_LABELS[input.type]}. Your examination will end at ${policy.violationLimit} violations.`
      : `${VIOLATION_LABELS[input.type]} was recorded and is visible to your teacher.`;
  return { ...base, recorded: true, violationCount: count, terminated: false, message };
}

/* ---------------------------------- Views ---------------------------------- */

/** Set when the number is right and only the unit is not. */
function unitOnlyProblem(spec: NonNullable<Version['questions'][number]['numeric']>, text: string) {
  const r = checkNumeric(spec, text);
  return r.valueCorrect ? r.unitProblem : null;
}

/** Builds the per-question view, revealing correctness, answers and explanations only as the policy allows. */
export function questionView(v: Version, q: Version['questions'][number], ans: AnswerRow | undefined, submitted: boolean) {
  const policy = feedbackPolicy({ immediateFeedback: v.immediateFeedback, showCorrectAnswers: v.showCorrectAnswers, submitted, locked: Boolean(ans?.locked) });
  const selected = ans?.selectedOptionId ?? null;
  const isCorrect = selected ? isRight(q, selected) : null;
  // misconceptionTag is teacher-only, so options are rebuilt field by field. The only option of a numeric question is its answer, so it is never sent.
  const base = { qid: q.qid, question: q.question, options: q.numeric ? [] : q.options.map((o) => ({ id: o.id, text: o.text })), ...(q.numeric ? { numeric: { unit: q.numeric.unit ?? undefined, unitRequired: Boolean(q.numeric.unitRequired) } } : {}), topic: q.topic, marks: q.marks, selectedOptionId: selected, locked: Boolean(ans?.locked), markedForReview: Boolean(ans?.markedForReview), confidence: ans?.confidence ?? null, language: ans?.language ?? 'en', timeMs: ans?.timeMs ?? null };
  if (!policy.showCorrectness) return base;
  return {
    ...base,
    feedback: {
      isCorrect,
      marksAwarded: isCorrect === null ? 0 : isCorrect ? q.marks : -Math.abs(v.negativeMarking),
      correctOptionId: policy.showCorrectAnswer ? q.correctOptionId : undefined,
      ...(q.numeric && policy.showCorrectAnswer ? { correctAnswer: numericText(q.numeric), unitProblem: selected ? unitOnlyProblem(q.numeric, selected) : null } : {}),
      // SCORE_ONLY never explains; INSTANT keeps explaining correct answers as before.
      explanation: policy.showCorrectAnswer || (isCorrect && v.immediateFeedback) ? q.explanation : undefined,
    },
  };
}

/** The in-progress examination as the student sees it: no answer key unless the policy allows. */
export async function attemptView(attempt: Attempt, v: Version) {
  const answers = await StudentAnswer.find({ attemptId: attempt._id }).lean();
  const byQid = new Map(answers.map((a) => [a.qid, a as unknown as AnswerRow]));
  const policy = examPolicyOf(v);
  return {
    attemptId: attempt._id.toString(),
    status: attempt.status,
    title: v.title,
    subjectName: v.subjectName,
    attemptNumber: attempt.attemptNumber,
    maxAttempts: v.maxAttempts,
    startedAt: attempt.startedAt,
    deadlineAt: attempt.deadlineAt,
    serverNow: new Date(),
    remainingMs: remainingOf(attempt),
    durationMinutes: v.durationMinutes,
    displayMode: policy.navigationPolicy === 'sequential' ? 'one' : v.displayMode,
    immediateFeedback: v.immediateFeedback,
    negativeMarking: v.negativeMarking,
    totalMarks: v.totalMarks,
    currentIndex: attempt.currentIndex ?? 0,
    violationCount: attempt.violationCount ?? 0,
    ...policy,
    questions: v.questions.map((q) => questionView(v, q, byQid.get(q.qid), false)),
  };
}

/** The class band an attempt's feedback is written for (set when the quiz was assigned). */
async function bandOf(attempt: { assignmentId: Types.ObjectId }): Promise<{ band: ClassBand; built: boolean }> {
  const a = await QuizAssignment.findById(attempt.assignmentId).select('classBand').lean();
  return a?.classBand ? { band: a.classBand as ClassBand, built: true } : { band: DEFAULT_CLASS_BAND, built: false };
}

/** Stored, servable feedback in both languages for the questions of a version. Never generates. */
async function feedbackFor(institutionId: Types.ObjectId, v: Version, band: ClassBand) {
  const qs = v.questions as unknown as VersionQuestion[];
  const [en, ta] = await Promise.all([loadFeedback(institutionId, qs, band, 'en'), loadFeedback(institutionId, qs, band, 'ta')]);
  const pick = (m: typeof en) => new Map(qs.map((q) => [q.qid, servable(m.get(q.qid))]));
  const reportedBy = (studentId: Types.ObjectId, qid: string, lang: ContentLanguage) => Boolean((lang === 'ta' ? ta : en).get(qid)?.reporterIds.some((id) => id.equals(studentId)));
  return { en: pick(en), ta: pick(ta), reportedBy };
}

export async function resultView(attempt: Attempt, v: Version, language: ContentLanguage = 'en') {
  const [answers, previous, { band }] = await Promise.all([
    StudentAnswer.find({ attemptId: attempt._id }).lean(),
    QuizAttempt.find({ assignmentId: attempt.assignmentId, studentId: attempt.studentId, status: 'submitted' }).sort({ attemptNumber: 1 }).lean(),
    bandOf(attempt),
  ]);
  const byQid = new Map(answers.map((a) => [a.qid, a as unknown as AnswerRow & AnswerState]));
  const content = await feedbackFor(attempt.institutionId, v, band);
  // Tip rotation (Section 5); persisted, so later views show the same tips. Tips hidden by the answer policy don't count.
  if (v.showCorrectAnswers) await assignTips(attempt._id, attempt.studentId, v.questions.map((q) => q.qid), [...byQid.values()], new Map(v.questions.map((q) => [q.qid, content.en.get(q.qid) ?? content.ta.get(q.qid) ?? null])));
  const topics = attempt.topicStats.map((t) => ({ name: t.topic ?? 'General', correct: t.correct ?? 0, total: t.total ?? 0, accuracy: t.total ? ((t.correct ?? 0) / t.total) * 100 : 0 })).sort((x, y) => y.accuracy - x.accuracy);
  const policy = examPolicyOf(v);
  const started = attempt.startedAt?.getTime() ?? attempt.createdAt?.getTime();
  return {
    attempt: {
      id: attempt._id.toString(),
      assignmentId: attempt.assignmentId.toString(),
      title: v.title,
      subjectName: v.subjectName,
      attemptNumber: attempt.attemptNumber,
      startedAt: attempt.startedAt,
      submittedAt: attempt.submittedAt,
      timeTakenSeconds: started && attempt.submittedAt ? Math.max(0, Math.round((attempt.submittedAt.getTime() - started) / 1000)) : null,
      autoSubmitted: attempt.autoSubmitted,
      submissionReason: attempt.submissionReason ?? (attempt.autoSubmitted ? 'timeout' : 'manual'),
      terminated: Boolean(attempt.terminated),
      terminationReason: attempt.terminationReason ?? null,
      violationCount: attempt.violationCount ?? 0,
      score: attempt.score,
      maxScore: attempt.maxScore,
      percentage: attempt.percentage,
      passingPercentage: policy.passingPercentage,
      passed: policy.passingPercentage === null ? null : (attempt.passed ?? attempt.percentage >= policy.passingPercentage),
      correctCount: attempt.correctCount,
      incorrectCount: attempt.incorrectCount,
      unansweredCount: attempt.unansweredCount,
      negativeMarking: v.negativeMarking,
      showCorrectAnswers: v.showCorrectAnswers,
      feedbackMode: policy.feedbackMode,
    },
    topics,
    strengths: topics.filter((t) => t.accuracy >= 75).map((t) => t.name),
    revisionTopics: topics.filter((t) => t.accuracy < 60).map((t) => t.name),
    previousAttempts: previous.map((p) => ({ id: p._id.toString(), attemptNumber: p.attemptNumber, percentage: p.percentage, submittedAt: p.submittedAt })),
    feedbackLanguage: language,
    questions: v.questions.map((q) => {
      const view = questionView(v, q, byQid.get(q.qid), true);
      // Personalised feedback reveals the answer, so it follows the quiz's answer policy (none in SCORE_ONLY).
      if (!('feedback' in view) || !view.feedback || view.feedback.correctOptionId === undefined) return view;
      const ans = byQid.get(q.qid);
      // Tamil not ready: the personalised feedback in English is still better than the interim explanation.
      const contentLang: ContentLanguage = content[language].get(q.qid) ? language : 'en';
      const own = content[contentLang].get(q.qid) ?? null;
      const checkLang = (ans?.check?.language ?? null) as ContentLanguage | null;
      const personal = personalFeedback(q, ans, own, contentLang, { checkContent: checkLang ? content[checkLang].get(q.qid) ?? null : null });
      if (personal?.source === 'ai' && content.reportedBy(attempt.studentId, q.qid, contentLang)) personal.reported = true;
      return { ...view, feedback: { ...view.feedback, personal } };
    }),
  };
}

/**
 * "Read in Tamil": the question and options in the requested language, for questions whose
 * stored content is ready. Never contains the answer key or anything derived from it.
 */
export async function translationsView(attempt: Attempt, v: Version, language: ContentLanguage) {
  const { band } = await bandOf(attempt);
  const stored = await loadFeedback(attempt.institutionId, v.questions as unknown as VersionQuestion[], band, language);
  const items: Record<string, { question: string; options: Array<{ id: string; text: string }> }> = {};
  for (const q of v.questions) {
    // A reported explanation says nothing about the translated question, which stays available.
    const f = stored.get(q.qid);
    const c = servable(f && { ...f, hidden: false });
    if (!c?.translation.question) continue;
    // Matched like the cache key, so a reused question written with other spacing or case still lines up.
    if (q.numeric) {
      items[q.qid] = { question: c.translation.question, options: [] };
      continue;
    }
    const byText = new Map(c.translation.options.map((o) => [fingerprintText(o.sourceText), o.text]));
    if (q.options.some((o) => !byText.get(fingerprintText(o.text)))) continue;
    items[q.qid] = { question: c.translation.question, options: q.options.map((o) => ({ id: o.id, text: byText.get(fingerprintText(o.text))! })) };
  }
  return { language, items, missing: v.questions.length - Object.keys(items).length };
}

/**
 * The student's one answer to the "Check yourself" question after a wrong answer (Section 5;
 * feeds T13). Graded on the server from stored content; a second answer returns the first.
 */
export async function answerCheck(attempt: Attempt, v: Version, body: { questionId: string; selectedOptionId: string; language: ContentLanguage }) {
  if (attempt.status !== 'submitted') throw conflict('Submit the quiz first');
  const q = v.questions[questionIndex(v, body.questionId)];
  if (!feedbackPolicy({ immediateFeedback: v.immediateFeedback, showCorrectAnswers: v.showCorrectAnswers, submitted: true, locked: false }).showCorrectAnswer) throw forbidden('Feedback is not available for this quiz');
  const ans = await StudentAnswer.findOne({ attemptId: attempt._id, qid: q.qid }).lean();
  if (!ans || ans.isCorrect !== false) throw badRequest('There is no check question for this answer');
  const lang = (ans.check?.language as ContentLanguage | undefined) ?? body.language;
  const { band } = await bandOf(attempt);
  const content = servable((await loadFeedback(attempt.institutionId, [q as unknown as VersionQuestion], band, lang)).get(q.qid));
  if (!content) throw conflict('The check question is not ready yet');
  const c = content.check;
  const result = (selectedOptionId: string, isCorrect: boolean) => ({ questionId: q.qid, language: lang, selectedOptionId, isCorrect, correctOptionId: c.correctOptionId, explanation: c.explanation, alreadyAnswered: Boolean(ans.check?.selectedOptionId) });
  if (ans.check?.selectedOptionId) return result(ans.check.selectedOptionId, Boolean(ans.check.isCorrect));
  if (!c.options.some((o) => o.id === body.selectedOptionId)) throw badRequest('Unknown option');
  const isCorrect = body.selectedOptionId === c.correctOptionId;
  const set = await StudentAnswer.updateOne({ _id: ans._id, $or: [{ check: null }, { 'check.selectedOptionId': null }] }, { $set: { check: { selectedOptionId: body.selectedOptionId, isCorrect, language: lang, answeredAt: new Date() } } });
  if (!set.modifiedCount) {
    const fresh = (await StudentAnswer.findById(ans._id).lean())!;
    return { ...result(fresh.check!.selectedOptionId!, Boolean(fresh.check!.isCorrect)), alreadyAnswered: true };
  }
  return result(body.selectedOptionId, isCorrect);
}

/** A student says an explanation is wrong. Three reports in a school hide it there until a teacher corrects or keeps it. */
export async function reportExplanation(attempt: Attempt, v: Version, body: { questionId: string; language: ContentLanguage }) {
  if (attempt.status !== 'submitted') throw conflict('Submit the quiz first');
  const q = v.questions[questionIndex(v, body.questionId)] as unknown as VersionQuestion;
  if (!v.showCorrectAnswers) throw forbidden('Feedback is not available for this quiz');
  const { band } = await bandOf(attempt);
  if (!servable((await loadFeedback(attempt.institutionId, [q], band, body.language)).get(q.qid))) throw conflict('This explanation is no longer shown');
  const { hidden } = await reportFeedback(attempt.institutionId, attempt.studentId, q, band, body.language);
  if (hidden) await tellTeacherAboutReports(attempt, v.title);
  return { reported: true };
}

async function tellTeacherAboutReports(attempt: Attempt, title: string) {
  const a = await QuizAssignment.findById(attempt.assignmentId).select('teacherId quizId').lean();
  if (!a) return;
  await notify([a.teacherId], {
    institutionId: attempt.institutionId,
    type: 'feedback_reported',
    title: 'Check an explanation',
    body: `Students reported an explanation in ${title}. It is hidden until you correct or keep it.`,
    link: `/teacher/quizzes/${a.quizId}/explanations`,
  });
}
