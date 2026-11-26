import { Router } from 'express';
import { Types } from 'mongoose';
import { answerSchema, dailyProblemAnswerSchema, flashcardGradeSchema, flashcardQuerySchema, practiceAnswerSchema, reviewAnswerSchema, startPracticeSchema, startRevisionSchema, xpHistoryQuerySchema } from '@portal/shared';
import { AppError, badRequest, conflict, forbidden, isDuplicateKeyError, notFound } from '../../lib/errors';
import { ah, ok } from '../../lib/http';
import { guard, tenantOf, type AuthContext } from '../../middleware/auth';
import { idParam, queryOf, validate } from '../../middleware/common';
import { Class, DailyProblem, DailyProblemResponse, Enrollment, QuizAssignment, QuizAttempt, QuizVersion, StudentAnswer, Subject, User, type QuizVersionDoc } from '../../models';
import { publicUser } from '../../services/accounts';
import { audit } from '../../services/audit';
import { feedbackPolicy, gradeAnswer, gradeAttempt } from '../../services/grading';
import { studentProgress } from '../../services/progress';
import { answerPractice, answerReview, dueReviews, flashcards, getSession, gradeFlashcard, masteryFor, onAttemptGradedLearning, recentSessions, recommendationFor, startAdaptive, startRevision, studyPlanFor, weakTopicsOf } from '../../services/learning';
import { badgesFor, institutionGamification, onAttemptGraded, onDailyProblemAnswered, studentDailyProblem, studentView, todaysClassFor, summaryFor, todayFor, xpHistory } from '../../services/gamification';

export const studentRouter = Router();
studentRouter.use(...guard('student'));

type Ctx = AuthContext & { institutionId: Types.ObjectId };
type Attempt = InstanceType<typeof QuizAttempt>;

/** Answers submitted within this grace period after the deadline are still accepted (network latency). */
const GRACE_MS = 30_000;

async function myAssignment(ctx: Ctx, id: Types.ObjectId) {
  // Scoped by institution AND recipient list: a student can never load someone else's assignment.
  const a = await QuizAssignment.findOne({ _id: id, institutionId: ctx.institutionId, studentIds: ctx.userId }).lean();
  if (!a) throw notFound('Quiz not found');
  return a;
}

async function myAttempt(ctx: Ctx, id: Types.ObjectId) {
  const attempt = await QuizAttempt.findOne({ _id: id, institutionId: ctx.institutionId, studentId: ctx.userId });
  if (!attempt) throw notFound('Attempt not found');
  return attempt;
}

const versionOf = async (attempt: { quizVersionId: Types.ObjectId }) => {
  const v = await QuizVersion.findById(attempt.quizVersionId).lean();
  if (!v) throw notFound('Quiz version not found');
  return v as QuizVersionDoc;
};

/** Grades every answer from the stored key and closes the attempt. Idempotent and race-safe. */
async function finalize(attempt: Attempt, version: QuizVersionDoc, auto: boolean) {
  const answers = await StudentAnswer.find({ attemptId: attempt._id }).lean();
  const selected = new Map(answers.map((a) => [a.qid, a.selectedOptionId]));
  const result = gradeAttempt(version.questions, selected, version.negativeMarking);
  const closed = await QuizAttempt.findOneAndUpdate(
    { _id: attempt._id, status: 'in_progress' },
    {
      status: 'submitted',
      submittedAt: new Date(),
      autoSubmitted: auto,
      score: result.score,
      maxScore: result.maxScore,
      percentage: result.percentage,
      correctCount: result.correctCount,
      incorrectCount: result.incorrectCount,
      unansweredCount: result.unansweredCount,
      topicStats: result.topicStats,
    },
    { new: true },
  );
  if (!closed) return QuizAttempt.findById(attempt._id); // already submitted by a concurrent request
  await Promise.all(
    result.graded.map((g) => {
      const q = version.questions.find((x) => x.qid === g.qid)!;
      return StudentAnswer.updateOne(
        { attemptId: attempt._id, qid: g.qid },
        { $set: { isCorrect: g.isCorrect, marksAwarded: g.marksAwarded, topic: q.topic }, $setOnInsert: { institutionId: attempt.institutionId, studentId: attempt.studentId, quizId: attempt.quizId, selectedOptionId: null } },
        { upsert: true },
      );
    }),
  );
  // Academic mastery + review schedule, then XP. Neither throws, so grading can't be broken; both idempotent.
  await onAttemptGradedLearning(closed);
  await onAttemptGraded(closed);
  return closed;
}

/** Auto-submits an open attempt whose deadline (plus grace) has passed. */
async function expireIfNeeded(attempt: Attempt) {
  if (attempt.status === 'in_progress' && attempt.deadlineAt.getTime() + GRACE_MS < Date.now()) {
    const v = await versionOf(attempt);
    return (await finalize(attempt, v, true))!;
  }
  return attempt;
}

function studentStatus(a: { startAt: Date; dueAt: Date; closedAt?: Date | null }, attempts: Array<{ status: string }>, maxAttempts: number) {
  const now = new Date();
  const submitted = attempts.filter((x) => x.status === 'submitted').length;
  if (attempts.some((x) => x.status === 'in_progress')) return 'in_progress';
  if (a.startAt > now) return 'upcoming';
  const open = !a.closedAt && a.dueAt > now;
  if (submitted > 0) return open && submitted < maxAttempts ? 'retake_available' : 'completed';
  return open ? 'available' : 'missed';
}

/* --------------------------------- Overview -------------------------------- */

async function listForStudent(ctx: Ctx) {
  const assignments = await QuizAssignment.find({ institutionId: ctx.institutionId, studentIds: ctx.userId }).sort({ dueAt: 1 }).lean();
  const [attempts, versions] = await Promise.all([
    QuizAttempt.find({ institutionId: ctx.institutionId, studentId: ctx.userId, assignmentId: { $in: assignments.map((a) => a._id) } }).lean(),
    QuizVersion.find({ _id: { $in: assignments.map((a) => a.quizVersionId) } }).select('maxAttempts durationMinutes totalMarks questions.qid').lean(),
  ]);
  return assignments.map((a) => {
    const v = versions.find((x) => x._id.equals(a.quizVersionId));
    const mine = attempts.filter((x) => x.assignmentId.equals(a._id));
    const done = mine.filter((x) => x.status === 'submitted');
    const maxAttempts = v?.maxAttempts ?? 1;
    return {
      id: a._id.toString(),
      title: a.title,
      subjectName: a.subjectName,
      startAt: a.startAt,
      dueAt: a.dueAt,
      questionCount: v?.questions.length ?? 0,
      durationMinutes: v?.durationMinutes ?? null,
      totalMarks: v?.totalMarks ?? 0,
      maxAttempts,
      attemptsUsed: mine.length,
      best: done.length ? Math.max(...done.map((x) => x.percentage)) : null,
      lastAttemptId: done.sort((x, y) => (y.submittedAt?.getTime() ?? 0) - (x.submittedAt?.getTime() ?? 0))[0]?._id.toString(),
      status: studentStatus(a, mine, maxAttempts),
    };
  });
}

studentRouter.get(
  '/overview',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const [items, progress, recent] = await Promise.all([
      listForStudent(ctx),
      studentProgress(ctx.institutionId, ctx.userId),
      QuizAttempt.find({ institutionId: ctx.institutionId, studentId: ctx.userId, status: 'submitted' }).sort({ submittedAt: -1 }).limit(5).populate('assignmentId', 'title').lean(),
    ]);
    const pending = items.filter((i) => ['available', 'in_progress', 'retake_available'].includes(i.status));
    ok(res, {
      counts: { assigned: items.length, pending: pending.filter((i) => i.status !== 'retake_available').length, completed: items.filter((i) => i.status === 'completed' || i.status === 'retake_available').length, upcoming: items.filter((i) => i.status === 'upcoming').length },
      average: progress.average,
      subjects: progress.subjects,
      deadlines: pending.filter((i) => i.status !== 'retake_available').slice(0, 5),
      recent: recent.map((r) => ({ attemptId: r._id.toString(), title: (r.assignmentId as unknown as { title?: string })?.title, percentage: r.percentage, submittedAt: r.submittedAt })),
      revisionTopics: progress.revisionTopics,
    });
  }),
);

/* ---------------------------------- Quizzes -------------------------------- */

studentRouter.get('/quizzes', ah(async (req, res) => ok(res, { items: await listForStudent(tenantOf(req)) })));

studentRouter.get(
  '/quizzes/:id',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const a = await myAssignment(ctx, idParam(req));
    const v = await versionOf(a);
    const attempts = await QuizAttempt.find({ assignmentId: a._id, studentId: ctx.userId }).sort({ attemptNumber: 1 }).lean();
    const status = studentStatus(a, attempts, v.maxAttempts);
    ok(res, {
      quiz: {
        id: a._id.toString(),
        title: a.title,
        subjectName: a.subjectName,
        startAt: a.startAt,
        dueAt: a.dueAt,
        questionCount: v.questions.length,
        totalMarks: v.totalMarks,
        durationMinutes: v.durationMinutes,
        maxAttempts: v.maxAttempts,
        negativeMarking: v.negativeMarking,
        immediateFeedback: v.immediateFeedback,
        showCorrectAnswers: v.showCorrectAnswers,
        status,
        canStart: status === 'available' || status === 'retake_available' || status === 'in_progress',
        openAttemptId: attempts.find((x) => x.status === 'in_progress')?._id.toString(),
      },
      attempts: attempts.map((x) => ({ id: x._id.toString(), attemptNumber: x.attemptNumber, status: x.status, percentage: x.status === 'submitted' ? x.percentage : null, submittedAt: x.submittedAt })),
    });
  }),
);

studentRouter.post(
  '/quizzes/:id/start',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const a = await myAssignment(ctx, idParam(req));
    const v = await versionOf(a);
    const now = new Date();
    const open = await QuizAttempt.findOne({ assignmentId: a._id, studentId: ctx.userId, status: 'in_progress' });
    if (open) {
      const after = await expireIfNeeded(open);
      if (after.status === 'in_progress') return ok(res, { attemptId: after._id.toString(), resumed: true });
    }
    if (a.startAt > now) throw forbidden('This quiz has not opened yet');
    if (a.closedAt || a.dueAt <= now) throw forbidden('This quiz is closed');
    const used = await QuizAttempt.countDocuments({ assignmentId: a._id, studentId: ctx.userId });
    if (used >= v.maxAttempts) throw forbidden('You have used all your attempts for this quiz');
    const deadline = v.durationMinutes ? new Date(Math.min(now.getTime() + v.durationMinutes * 60_000, a.dueAt.getTime())) : a.dueAt;
    try {
      const attempt = await QuizAttempt.create({
        institutionId: ctx.institutionId,
        assignmentId: a._id,
        quizId: a.quizId,
        quizVersionId: a.quizVersionId,
        studentId: ctx.userId,
        classId: a.classId,
        attemptNumber: used + 1,
        deadlineAt: deadline,
        maxScore: v.totalMarks,
        subjectName: a.subjectName,
      });
      ok(res, { attemptId: attempt._id.toString(), resumed: false }, 201);
    } catch (err) {
      // Two tabs started at once: the unique indexes let only one attempt through.
      if (isDuplicateKeyError(err)) {
        const existing = await QuizAttempt.findOne({ assignmentId: a._id, studentId: ctx.userId, status: 'in_progress' });
        if (existing) return ok(res, { attemptId: existing._id.toString(), resumed: true });
        throw conflict('Another attempt was started at the same time. Refresh and try again.');
      }
      throw err;
    }
  }),
);

/* --------------------------------- Attempts -------------------------------- */

interface AnswerRow {
  qid: string;
  selectedOptionId: string | null;
  locked: boolean;
  isCorrect: boolean | null;
}

/** Builds the per-question view, revealing correctness, answers and explanations only as the policy allows. */
function questionView(v: QuizVersionDoc, q: QuizVersionDoc['questions'][number], ans: AnswerRow | undefined, submitted: boolean) {
  const policy = feedbackPolicy({ immediateFeedback: v.immediateFeedback, showCorrectAnswers: v.showCorrectAnswers, submitted, locked: Boolean(ans?.locked) });
  const selected = ans?.selectedOptionId ?? null;
  const isCorrect = selected ? selected === q.correctOptionId : null;
  const base = { qid: q.qid, question: q.question, options: q.options.map((o) => ({ id: o.id, text: o.text })), topic: q.topic, marks: q.marks, selectedOptionId: selected, locked: Boolean(ans?.locked) };
  if (!policy.showCorrectness) return base;
  return {
    ...base,
    feedback: {
      isCorrect,
      marksAwarded: isCorrect === null ? 0 : isCorrect ? q.marks : -Math.abs(v.negativeMarking),
      correctOptionId: policy.showCorrectAnswer ? q.correctOptionId : undefined,
      explanation: policy.showCorrectAnswer || isCorrect ? q.explanation : undefined,
    },
  };
}

studentRouter.get(
  '/attempts/:id',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const attempt = await expireIfNeeded(await myAttempt(ctx, idParam(req)));
    const v = await versionOf(attempt);
    if (attempt.status === 'submitted') return ok(res, { attemptId: attempt._id.toString(), status: 'submitted' });
    const answers = await StudentAnswer.find({ attemptId: attempt._id }).lean();
    const byQid = new Map(answers.map((a) => [a.qid, a as unknown as AnswerRow]));
    ok(res, {
      attemptId: attempt._id.toString(),
      status: attempt.status,
      title: v.title,
      subjectName: v.subjectName,
      attemptNumber: attempt.attemptNumber,
      maxAttempts: v.maxAttempts,
      deadlineAt: attempt.deadlineAt,
      serverNow: new Date(),
      durationMinutes: v.durationMinutes,
      displayMode: v.displayMode,
      immediateFeedback: v.immediateFeedback,
      negativeMarking: v.negativeMarking,
      totalMarks: v.totalMarks,
      questions: v.questions.map((q) => questionView(v, q, byQid.get(q.qid), false)),
    });
  }),
);

studentRouter.put(
  '/attempts/:id/answers',
  validate(answerSchema),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const attempt = await myAttempt(ctx, idParam(req));
    if (attempt.status !== 'in_progress') throw conflict('This attempt has already been submitted');
    if (attempt.deadlineAt.getTime() + GRACE_MS < Date.now()) {
      await expireIfNeeded(attempt);
      throw new AppError(410, 'EXPIRED', 'Time is up. Your answers have been submitted.');
    }
    const v = await versionOf(attempt);
    const q = v.questions.find((x) => x.qid === req.body.questionId);
    if (!q) throw badRequest('Unknown question');
    const selected: string | null = req.body.selectedOptionId;
    if (selected && !q.options.some((o) => o.id === selected)) throw badRequest('Unknown option');
    const lock = v.immediateFeedback && Boolean(req.body.lock);
    if (lock && !selected) throw badRequest('Choose an answer before checking it');
    const graded = lock ? gradeAnswer(q, selected, v.negativeMarking) : null;
    // A locked answer cannot be changed: the filter excludes locked rows, so the upsert fails with a duplicate key.
    try {
      await StudentAnswer.updateOne(
        { attemptId: attempt._id, qid: q.qid, locked: { $ne: true } },
        {
          $set: { selectedOptionId: selected, locked: lock, answeredAt: new Date(), topic: q.topic, ...(graded ? { isCorrect: graded.isCorrect, marksAwarded: graded.marksAwarded } : {}) },
          $setOnInsert: { institutionId: ctx.institutionId, studentId: ctx.userId, quizId: attempt.quizId },
        },
        { upsert: true },
      );
    } catch (err) {
      if (isDuplicateKeyError(err)) throw conflict('This answer is locked and can no longer be changed');
      throw err;
    }
    const ans = { qid: q.qid, selectedOptionId: selected, locked: lock, isCorrect: graded?.isCorrect ?? null };
    ok(res, { question: questionView(v, q, ans, false) });
  }),
);

studentRouter.post(
  '/attempts/:id/submit',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const attempt = await myAttempt(ctx, idParam(req));
    if (attempt.status === 'submitted') {
      // Double submit / retry: re-running the hook returns the stored rewards and awards nothing new.
      return ok(res, { attemptId: attempt._id.toString(), alreadySubmitted: true, rewards: await onAttemptGraded(attempt) });
    }
    const v = await versionOf(attempt);
    const auto = attempt.deadlineAt.getTime() + GRACE_MS < Date.now();
    const done = await finalize(attempt, v, auto);
    await audit(req, { action: 'quiz.attempt_submitted', targetType: 'QuizAttempt', targetId: attempt._id, summary: `Submitted ${v.title} (attempt ${attempt.attemptNumber})` });
    // Server-computed only; the client never sends scores or rewards. Null when gamification is off.
    const rewards = done ? await onAttemptGraded(done) : null;
    ok(res, { attemptId: done!._id.toString(), autoSubmitted: auto, rewards });
  }),
);

studentRouter.get(
  '/attempts/:id/result',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const attempt = await expireIfNeeded(await myAttempt(ctx, idParam(req)));
    if (attempt.status !== 'submitted') throw conflict('Submit the quiz to see your result');
    const v = await versionOf(attempt);
    const [answers, previous] = await Promise.all([
      StudentAnswer.find({ attemptId: attempt._id }).lean(),
      QuizAttempt.find({ assignmentId: attempt.assignmentId, studentId: ctx.userId, status: 'submitted' }).sort({ attemptNumber: 1 }).lean(),
    ]);
    const byQid = new Map(answers.map((a) => [a.qid, a as unknown as AnswerRow]));
    const topics = attempt.topicStats.map((t) => ({ name: t.topic ?? 'General', correct: t.correct ?? 0, total: t.total ?? 0, accuracy: t.total ? ((t.correct ?? 0) / t.total) * 100 : 0 })).sort((x, y) => y.accuracy - x.accuracy);
    ok(res, {
      attempt: {
        id: attempt._id.toString(),
        assignmentId: attempt.assignmentId.toString(),
        title: v.title,
        subjectName: v.subjectName,
        attemptNumber: attempt.attemptNumber,
        submittedAt: attempt.submittedAt,
        autoSubmitted: attempt.autoSubmitted,
        score: attempt.score,
        maxScore: attempt.maxScore,
        percentage: attempt.percentage,
        correctCount: attempt.correctCount,
        incorrectCount: attempt.incorrectCount,
        unansweredCount: attempt.unansweredCount,
        negativeMarking: v.negativeMarking,
        showCorrectAnswers: v.showCorrectAnswers,
      },
      topics,
      strengths: topics.filter((t) => t.accuracy >= 75).map((t) => t.name),
      revisionTopics: topics.filter((t) => t.accuracy < 60).map((t) => t.name),
      previousAttempts: previous.map((p) => ({ id: p._id.toString(), attemptNumber: p.attemptNumber, percentage: p.percentage, submittedAt: p.submittedAt })),
      questions: v.questions.map((q) => questionView(v, q, byQid.get(q.qid), true)),
    });
  }),
);

/* --------------------------------- Progress -------------------------------- */

studentRouter.get(
  '/progress',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    ok(res, { progress: await studentProgress(ctx.institutionId, ctx.userId) });
  }),
);

studentRouter.get(
  '/profile',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const user = await User.findById(ctx.userId).lean();
    const classIds = await Enrollment.find({ institutionId: ctx.institutionId, studentId: ctx.userId }).distinct('classId');
    const [classes, subjects] = await Promise.all([
      Class.find({ _id: { $in: classIds } }).select('name').lean(),
      Subject.find({ _id: { $in: user?.subjectIds ?? [] }, institutionId: ctx.institutionId }).select('name').lean(),
    ]);
    ok(res, { user: publicUser(user!), classes: classes.map((c) => c.name), subjects: subjects.map((s) => s.name) });
  }),
);

/* ------------------------------- Gamification ------------------------------ */

studentRouter.get(
  '/gamification',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    ok(res, await summaryFor(ctx.institutionId, ctx.userId));
  }),
);

studentRouter.get(
  '/badges',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const cfg = await institutionGamification(ctx.institutionId);
    ok(res, { enabled: cfg.enabled, items: cfg.enabled ? await badgesFor(ctx.institutionId, ctx.userId) : [] });
  }),
);

studentRouter.get(
  '/xp-history',
  validate(xpHistoryQuerySchema, 'query'),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const q = queryOf(req, xpHistoryQuerySchema);
    const cfg = await institutionGamification(ctx.institutionId);
    if (!cfg.enabled) return ok(res, { enabled: false, items: [], page: q.page, pageSize: q.pageSize, total: 0 });
    ok(res, { enabled: true, ...(await xpHistory(ctx.institutionId, ctx.userId, q.page, q.pageSize)) });
  }),
);

studentRouter.get(
  '/daily-problem',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const cfg = await institutionGamification(ctx.institutionId);
    const day = todayFor(cfg.timezone);
    if (!cfg.enabled) return ok(res, { enabled: false, day, item: null });
    ok(res, { enabled: true, day, item: await studentDailyProblem(ctx.institutionId, ctx.userId, day) });
  }),
);

studentRouter.post(
  '/daily-problem',
  validate(dailyProblemAnswerSchema),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const cfg = await institutionGamification(ctx.institutionId);
    if (!cfg.enabled) throw notFound('Problem of the Day is not available');
    const dp = await DailyProblem.findOne({ _id: new Types.ObjectId(req.body.dailyProblemId as string), institutionId: ctx.institutionId }).lean();
    // Only problems of the student's own active classes exist for them.
    const klass = dp && (await Class.findOne({ _id: dp.classId, institutionId: ctx.institutionId, status: 'active' }).select('name').lean());
    const enrolled = klass && (await Enrollment.exists({ institutionId: ctx.institutionId, classId: klass._id, studentId: ctx.userId }));
    if (!dp || !klass || !enrolled) throw notFound('Problem not found');
    const selected: string = req.body.selectedOptionId;
    let response = await DailyProblemResponse.findOne({ studentId: ctx.userId, dailyProblemId: dp._id }).lean();
    let alreadyAnswered = Boolean(response);
    if (!response) {
      const today = todayFor(cfg.timezone);
      if (dp.day !== today) throw conflict('This Problem of the Day has closed');
      // Only today's rotated class problem can be answered: one Problem of the Day per student.
      const todays = await todaysClassFor(ctx.institutionId, ctx.userId, today);
      if (!todays?._id.equals(dp.classId)) throw notFound('Problem not found');
      if (!dp.options.some((o) => o.id === selected)) throw badRequest('Unknown option');
      try {
        // Graded on the server from the snapshotted key; one attempt per student (unique index).
        const created = await DailyProblemResponse.create({ institutionId: ctx.institutionId, dailyProblemId: dp._id, classId: dp.classId, studentId: ctx.userId, day: dp.day, selectedOptionId: selected, isCorrect: selected === dp.correctOptionId });
        response = created.toObject();
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err;
        response = await DailyProblemResponse.findOne({ studentId: ctx.userId, dailyProblemId: dp._id }).lean();
        alreadyAnswered = true;
      }
    }
    const rewards = await onDailyProblemAnswered(response!);
    ok(res, { alreadyAnswered, problem: studentView(klass, dp.day, dp as never, response), rewards });
  }),
);

/* ------------------------- Mastery & adaptive learning ------------------------ */
// Academic mastery comes only from graded assignments. Practice, reviews and flashcards below never
// change it or any assignment result; practice earns effort XP only.

studentRouter.get(
  '/mastery',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const rows = await masteryFor(ctx.institutionId, ctx.userId);
    ok(res, { items: rows, weakTopics: weakTopicsOf(rows) });
  }),
);

studentRouter.get(
  '/reviews/due',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    ok(res, await dueReviews(ctx.institutionId, ctx.userId));
  }),
);

studentRouter.post(
  '/reviews/:id/answer',
  validate(reviewAnswerSchema),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    ok(res, await answerReview(ctx.institutionId, ctx.userId, idParam(req), req.body.selectedOptionId));
  }),
);

studentRouter.get(
  '/flashcards',
  validate(flashcardQuerySchema, 'query'),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const q = queryOf(req, flashcardQuerySchema);
    const weak = weakTopicsOf(await masteryFor(ctx.institutionId, ctx.userId)).map((r) => r.topic.toLowerCase().replace(/\s+/g, ' ').trim());
    ok(res, { items: await flashcards(ctx.institutionId, ctx.userId, { subjectName: q.subjectName, topic: q.topic, limit: q.limit, weakTopicKeys: weak }) });
  }),
);

studentRouter.post(
  '/flashcards/:hash/grade',
  validate(flashcardGradeSchema),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const hash = req.params.hash;
    if (!/^[\w-]{1,128}$/.test(hash)) throw badRequest('Invalid card'); // card id = question hash
    ok(res, await gradeFlashcard(ctx.institutionId, ctx.userId, hash, req.body.known));
  }),
);

studentRouter.get(
  '/practice',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const rows = await masteryFor(ctx.institutionId, ctx.userId);
    ok(res, { sessions: await recentSessions(ctx.institutionId, ctx.userId), weakTopics: weakTopicsOf(rows) });
  }),
);

studentRouter.post(
  '/practice',
  validate(startPracticeSchema),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const s = await startAdaptive(ctx.institutionId, ctx.userId, req.body);
    await audit(req, { action: 'practice.started', targetType: 'PracticeSession', targetId: s._id, summary: 'Started weak-topic practice' });
    ok(res, { id: s._id.toString() }, 201);
  }),
);

studentRouter.post(
  '/revision',
  validate(startRevisionSchema),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const s = await startRevision(ctx.institutionId, ctx.userId, req.body, req.requestId ?? 'revision');
    await audit(req, { action: 'practice.revision_started', targetType: 'PracticeSession', targetId: s._id, summary: 'Started revision from mistakes' });
    ok(res, { id: s._id.toString() }, 201);
  }),
);

studentRouter.get(
  '/practice/:id',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    ok(res, { session: await getSession(ctx.institutionId, ctx.userId, idParam(req)) });
  }),
);

studentRouter.post(
  '/practice/:id/answer',
  validate(practiceAnswerSchema),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    ok(res, await answerPractice(ctx.institutionId, ctx.userId, idParam(req), req.body.index, req.body.selectedOptionId));
  }),
);

studentRouter.get(
  '/study-plan',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    ok(res, await studyPlanFor(ctx.institutionId, ctx.userId));
  }),
);

studentRouter.get(
  '/recommendations',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const rec = await recommendationFor({
      institutionId: ctx.institutionId,
      scope: 'student',
      targetId: ctx.userId,
      userId: ctx.userId,
      // Aggregated numbers only: no name, username, email or id reaches the prompt.
      facts: async () => {
        const [rows, due, items] = await Promise.all([masteryFor(ctx.institutionId, ctx.userId), dueReviews(ctx.institutionId, ctx.userId), listForStudent(ctx)]);
        const week = Date.now() + 7 * 86_400_000;
        return {
          topics: rows.filter((r) => r.answered > 0).map((r) => ({ subjectName: r.subjectName, topic: r.topic, mastery: r.mastery, confidence: r.confidence, answered: r.answered })),
          dueReviews: due.total,
          upcomingDeadlines: items.filter((i) => ['available', 'in_progress'].includes(i.status) && new Date(i.dueAt).getTime() <= week).length,
        };
      },
    });
    ok(res, rec);
  }),
);
