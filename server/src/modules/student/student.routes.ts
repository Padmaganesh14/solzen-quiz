import { Router, type Request } from 'express';
import { Types } from 'mongoose';
import multer from 'multer';
import { type OptionId, answerSchema, checkAnswerSchema, reportFeedbackSchema, resultQuerySchema, translationQuerySchema, EXAM_SESSION_HEADER, navigateSchema, reviewMarkSchema, startAttemptSchema, violationSchema, dailyProblemAnswerSchema, flashcardGradeSchema, flashcardQuerySchema, practiceAnswerSchema, reviewAnswerSchema, startPracticeSchema, startRevisionSchema, xpHistoryQuerySchema } from '@portal/shared';
import { AppError, badRequest, conflict, isDuplicateKeyError, notFound } from '../../lib/errors';
import { ah, ok } from '../../lib/http';
import { guard, tenantOf, type AuthContext } from '../../middleware/auth';
import { idParam, limiter, queryOf, validate } from '../../middleware/common';
import { Class, DailyProblem, DailyProblemResponse, Enrollment, QuizAssignment, QuizAttempt, QuizVersion, Subject, User } from '../../models';
import { publicUser } from '../../services/accounts';
import { audit } from '../../services/audit';
import { MAX_AVATAR_BYTES, MAX_AVATAR_MB, readAvatar, removeAvatar, saveAvatar } from '../../services/avatar';
import { answerCheck, attemptView, checkSession, translationsView, examPolicyOf, expireIfNeeded, finalizeAttempt, GRACE_MS, markForReview, myAttempt, navigate, recordViolation, reportExplanation, resultView, resumeExam, saveAnswer, startExam, versionOf } from '../../services/exam';
import { studentProgress } from '../../services/progress';
import { answerPractice, answerReview, dueReviews, flashcards, getSession, gradeFlashcard, masteryFor, recentSessions, recommendationFor, startAdaptive, startRevision, studyPlanFor, weakTopicsOf } from '../../services/learning';
import { badgesFor, dailyProblemXp, institutionGamification, onAttemptGraded, onDailyProblemAnswered, studentDailyProblem, studentView, todaysClassFor, summaryFor, todayFor, xpHistory } from '../../services/gamification';

export const studentRouter = Router();
studentRouter.use(...guard('student'));

type Ctx = AuthContext & { institutionId: Types.ObjectId };

/** Browser events can fire in bursts; the service also de-duplicates within a short window. */
const violationLimiter = limiter({ windowMs: 60_000, max: 60, key: (req) => `exam-violation:${tenantOf(req).userId.toString()}` });

async function myAssignment(ctx: Ctx, id: Types.ObjectId) {
  // Scoped by institution AND recipient list: a student can never load someone else's assignment.
  const a = await QuizAssignment.findOne({ _id: id, institutionId: ctx.institutionId, studentIds: ctx.userId }).lean();
  if (!a) throw notFound('Quiz not found');
  return a;
}

/** The exam page's session key, sent on every write (see services/exam checkSession). */
const sessionKeyOf = (req: Request) => req.get(EXAM_SESSION_HEADER) ?? undefined;

/** Loads the student's own attempt for a write, closing it first if the deadline passed, and checks the exam session. */
async function writableAttempt(req: Request) {
  const ctx = tenantOf(req);
  const attempt = await myAttempt(ctx, idParam(req), true);
  if (attempt.status === 'in_progress') checkSession(attempt, sessionKeyOf(req));
  return { ctx, attempt, v: await versionOf(attempt) };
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
    const policy = examPolicyOf(v);
    const open = attempts.find((x) => x.status === 'in_progress');
    // Instructions page: everything comes from the published version's configuration, never the answer key.
    ok(res, {
      quiz: {
        id: a._id.toString(),
        title: a.title,
        subjectName: a.subjectName,
        startAt: a.startAt,
        dueAt: a.dueAt,
        questionCount: v.questions.length,
        totalMarks: v.totalMarks,
        marksPerQuestion: v.marksPerQuestion,
        uniformMarks: v.questions.every((q) => q.marks === v.questions[0]?.marks),
        durationMinutes: v.durationMinutes,
        maxAttempts: v.maxAttempts,
        attemptsUsed: attempts.length,
        negativeMarking: v.negativeMarking,
        immediateFeedback: v.immediateFeedback,
        showCorrectAnswers: v.showCorrectAnswers,
        displayMode: v.displayMode,
        ...policy,
        passingMarks: policy.passingPercentage === null ? null : Math.round(((policy.passingPercentage / 100) * v.totalMarks) * 100) / 100,
        status,
        canStart: status === 'available' || status === 'retake_available' || status === 'in_progress',
        openAttemptId: open?._id.toString(),
        openAttemptDeadlineAt: open?.deadlineAt,
      },
      attempts: attempts.map((x) => ({ id: x._id.toString(), attemptNumber: x.attemptNumber, status: x.status, percentage: x.status === 'submitted' ? x.percentage : null, submittedAt: x.submittedAt })),
    });
  }),
);

studentRouter.post(
  '/quizzes/:id/start',
  validate(startAttemptSchema),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const a = await myAssignment(ctx, idParam(req));
    const v = await versionOf(a);
    const { created, session } = await startExam(ctx, a, v, { sessionKey: req.body.sessionKey, acceptInstructions: req.body.acceptInstructions });
    if (created) await audit(req, { action: 'quiz.attempt_started', targetType: 'QuizAttempt', targetId: new Types.ObjectId(session.attemptId), summary: `Started ${v.title}` });
    ok(res, session, created ? 201 : 200);
  }),
);

/* --------------------------------- Attempts -------------------------------- */

studentRouter.get(
  '/attempts/:id',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const attempt = await expireIfNeeded(await myAttempt(ctx, idParam(req)));
    if (attempt.status === 'submitted') return ok(res, { attemptId: attempt._id.toString(), status: 'submitted', terminated: Boolean(attempt.terminated) });
    ok(res, await attemptView(attempt, await versionOf(attempt)));
  }),
);

/** Recovery: called by the examination page when it loads. Applies the institution's recovery policy. */
studentRouter.post(
  '/attempts/:id/resume',
  validate(startAttemptSchema),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const attempt = await myAttempt(ctx, idParam(req), true);
    const session = await resumeExam(attempt, await versionOf(attempt), req.body.sessionKey);
    if (session.resumed) await audit(req, { action: session.terminated ? 'quiz.attempt_terminated' : 'quiz.attempt_recovered', targetType: 'QuizAttempt', targetId: attempt._id, summary: session.terminated ? 'Examination ended: recovery not allowed' : 'Examination recovered after reload' });
    ok(res, session);
  }),
);

studentRouter.put(
  '/attempts/:id/answers',
  validate(answerSchema),
  ah(async (req, res) => {
    const { attempt, v } = await writableAttempt(req);
    ok(res, await saveAnswer(attempt, v, req.body));
  }),
);

studentRouter.put(
  '/attempts/:id/review',
  validate(reviewMarkSchema),
  ah(async (req, res) => {
    const { attempt, v } = await writableAttempt(req);
    ok(res, await markForReview(attempt, v, req.body));
  }),
);

studentRouter.post(
  '/attempts/:id/navigate',
  validate(navigateSchema),
  ah(async (req, res) => {
    const { attempt, v } = await writableAttempt(req);
    ok(res, await navigate(attempt, v, req.body.index));
  }),
);

studentRouter.post(
  '/attempts/:id/violations',
  violationLimiter,
  validate(violationSchema),
  ah(async (req, res) => {
    const { attempt, v } = await writableAttempt(req);
    const result = await recordViolation(attempt, v, req.body);
    if (result.terminated) await audit(req, { action: 'quiz.attempt_terminated', targetType: 'QuizAttempt', targetId: attempt._id, summary: `Examination ended after ${result.violationCount} violations` });
    ok(res, result);
  }),
);

studentRouter.post(
  '/attempts/:id/submit',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const attempt = await myAttempt(ctx, idParam(req), true);
    if (attempt.status === 'submitted') {
      // Double submit / retry / auto-submit racing a manual one: re-running the hook returns the stored rewards and awards nothing new.
      return ok(res, { attemptId: attempt._id.toString(), alreadySubmitted: true, autoSubmitted: attempt.autoSubmitted, terminated: Boolean(attempt.terminated), rewards: await onAttemptGraded(attempt) });
    }
    checkSession(attempt, sessionKeyOf(req));
    const v = await versionOf(attempt);
    const auto = attempt.deadlineAt.getTime() + GRACE_MS < Date.now();
    // Scores are computed from the stored key only; anything in the request body is ignored.
    const done = await finalizeAttempt(attempt, v, auto ? 'timeout' : 'manual');
    await audit(req, { action: 'quiz.attempt_submitted', targetType: 'QuizAttempt', targetId: attempt._id, summary: `Submitted ${v.title} (attempt ${attempt.attemptNumber})` });
    // Server-computed only; the client never sends scores or rewards. Null when gamification is off.
    const rewards = await onAttemptGraded(done);
    ok(res, { attemptId: done._id.toString(), autoSubmitted: done.autoSubmitted, terminated: Boolean(done.terminated), rewards });
  }),
);

studentRouter.get(
  '/attempts/:id/result',
  validate(resultQuerySchema, 'query'),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const attempt = await expireIfNeeded(await myAttempt(ctx, idParam(req)));
    if (attempt.status !== 'submitted') throw conflict('Submit the quiz to see your result');
    ok(res, await resultView(attempt, await versionOf(attempt), queryOf(req, resultQuerySchema).lang));
  }),
);

/** "Read in Tamil": translated question text (never the answer key), during or after the attempt. */
studentRouter.get(
  '/attempts/:id/translations',
  validate(translationQuerySchema, 'query'),
  ah(async (req, res) => {
    const attempt = await myAttempt(tenantOf(req), idParam(req));
    ok(res, await translationsView(attempt, await versionOf(attempt), queryOf(req, translationQuerySchema).lang));
  }),
);

/** "Check yourself": the follow-up question after a wrong answer, graded on the server, answered once. */
studentRouter.post(
  '/attempts/:id/check',
  validate(checkAnswerSchema),
  ah(async (req, res) => {
    const attempt = await myAttempt(tenantOf(req), idParam(req));
    ok(res, await answerCheck(attempt, await versionOf(attempt), req.body));
  }),
);

/** "Report a mistake" on an explanation. */
studentRouter.post(
  '/attempts/:id/report',
  validate(reportFeedbackSchema),
  ah(async (req, res) => {
    const attempt = await myAttempt(tenantOf(req), idParam(req));
    ok(res, await reportExplanation(attempt, await versionOf(attempt), req.body));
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

/* ------------------------------ Profile photo ------------------------------ */
// Always the signed-in student's own photo: these routes take no id, so there is nothing to tamper with.

const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_AVATAR_BYTES, files: 1, fields: 0 } }).single('photo');
const photoLimiter = limiter({ windowMs: 60 * 60_000, max: 30, key: (req) => `profile-photo:${tenantOf(req).userId.toString()}`, message: 'You have changed your photo many times. Try again later.' });
const photoTooLarge = () => new AppError(413, 'TOO_LARGE', `Photos can be up to ${MAX_AVATAR_MB} MB`);

studentRouter.get(
  '/profile/photo',
  ah(async (req, res) => {
    const photo = await readAvatar(tenantOf(req));
    // Never kept by the browser: students may share a computer.
    res.setHeader('Cache-Control', 'private, no-store');
    if (!photo) return void res.status(204).end();
    res.setHeader('Content-Type', 'image/jpeg');
    res.send(photo);
  }),
);

studentRouter.put(
  '/profile/photo',
  photoLimiter,
  (req, res, next) => {
    // The upload is held in memory, so an oversized request is refused before it is read.
    if (Number(req.get('content-length')) > MAX_AVATAR_BYTES + 64 * 1024) return next(photoTooLarge());
    photoUpload(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) return next(err.code === 'LIMIT_FILE_SIZE' ? photoTooLarge() : badRequest('Choose one photo to upload'));
      next(err);
    });
  },
  ah(async (req, res) => {
    if (!req.file) throw badRequest('Choose a photo to upload');
    await saveAvatar(tenantOf(req), req.file.buffer);
    ok(res, { success: true });
  }),
);

studentRouter.delete(
  '/profile/photo',
  ah(async (req, res) => {
    await removeAvatar(tenantOf(req));
    ok(res, { success: true });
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
    const selected: OptionId = req.body.selectedOptionId;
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
    ok(res, { alreadyAnswered, problem: studentView(klass, dp.day, dp as never, response, await dailyProblemXp(ctx.userId, response!._id)), rewards });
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
    const s = await startRevision(ctx.institutionId, ctx.userId, req.body);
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
