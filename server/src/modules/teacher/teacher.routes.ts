import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import multer from 'multer';
import mongoose, { Types } from 'mongoose';
import { z } from 'zod';
import { type ClassBand, numericText, assignQuizSchema, confirmAnswerSchema, misconceptionQuerySchema, normalizeMisconceptionTag, questionDetails, dailyProblemDateQuerySchema, dailyProblemOverrideSchema, generationRequestSchema, objectIdSchema, questionSchema, quizSettingsSchema, readPagesSchema, pastedTextSchema, feedbackEditSchema, MAX_PDF_MB, MAX_PHOTOS, type GenerationRequest } from '@portal/shared';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors';
import { ah, ok } from '../../lib/http';
import { guard, tenantOf } from '../../middleware/auth';
import { idParam, limiter, queryOf, validate } from '../../middleware/common';
import { DailyProblemResponse, Enrollment, GenerationJob, LearningMaterial, Question, Quiz, QuizAssignment, QuizAttempt, QuizVersion, StudentAnswer, Subject, User } from '../../models';
import { publicUser } from '../../services/accounts';
import { aggregateSummaries, attachNames, bestAttempts, studentSummaries } from '../../services/analytics';
import { assignmentStatus } from '../../services/assignments';
import { audit } from '../../services/audit';
import { regenerateOne, startGeneration } from '../../services/ai/generation';
import { logger } from '../../lib/logger';
import { approveInBank } from '../../services/ai/bank';
import { discardSchoolFeedback, feedbackReview, keepReportedFeedback, saveSchoolFeedback } from '../../services/feedback/review';
import { bandForClass, queueFeedbackBuild } from '../../services/feedback/service';
import { generator } from '../../services/ai/generator';
import { answerChecksFor, blockedMessage, blockingAnswerChecks, queueAnswerChecks, type CheckableQuestion } from '../../services/ai/answerCheck';
import { questionFingerprint } from '../../services/ai/fingerprint';
import { questionHash } from '../../services/ai/normalize';
import { notify } from '../../services/notify';
import { readSelectedPages, startMaterialProcessing } from '../../services/materials';
import { CONTENT_TYPES, documentKind, type MaterialKind } from '../../services/documents';
import { MAX_PDF_BYTES } from '../../services/pdf';
import { photosToPdf } from '../../services/photos';
import { env } from '../../config/env';
import { studentProgress } from '../../services/progress';
import { storage } from '../../services/storage';
import { groupMastery, misconceptions, recommendationFor, weakTopicsOf } from '../../services/learning';
import { ConceptMastery } from '../../models';
import { candidatePool, classEngagement, dailyProblemFor, institutionGamification, isValidDay, overrideDailyProblem, todayFor } from '../../services/gamification';
import { assertTeachesClass, assertTeachesStudent, teacherClasses, teacherClassIds, teacherStudentIds } from './scope';

export const teacherRouter = Router();
teacherRouter.use(...guard('teacher'));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PDF_BYTES, files: MAX_PHOTOS } });
const generationLimiter = limiter({ windowMs: 60_000, max: 10, message: 'Too many generation requests. Wait a minute and try again.' });

/* --------------------------------- Lookups --------------------------------- */

teacherRouter.get(
  '/lookups',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const classes = await teacherClasses(ctx.institutionId, ctx.userId);
    const subjectIds = [...new Set(classes.flatMap((c) => c.subjectIds.map(String)))];
    const [subjects, counts] = await Promise.all([
      // All institution subjects: a teacher without class-linked subjects must still be able to pick one.
      Subject.find({ institutionId: ctx.institutionId }).select('name').sort({ name: 1 }).lean(),
      Enrollment.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { institutionId: ctx.institutionId, classId: { $in: classes.map((c) => c._id) } } }, { $group: { _id: '$classId', n: { $sum: 1 } } }]),
    ]);
    ok(res, {
      classes: classes.map((c) => ({ id: c._id.toString(), name: c.name, subjectIds: c.subjectIds.map(String), studentCount: counts.find((x) => x._id.equals(c._id))?.n ?? 0 })),
      // Subjects of the teacher's own classes first (`mine`), then the rest of the institution's.
      subjects: subjects
        .map((s) => ({ id: s._id.toString(), name: s.name, mine: subjectIds.includes(s._id.toString()) }))
        .sort((x, y) => Number(y.mine) - Number(x.mine)),
      aiConfigured: generator().configured,
      aiProvider: generator().provider,
    });
  }),
);

/* -------------------------------- Overview --------------------------------- */

teacherRouter.get(
  '/overview',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const classIds = await teacherClassIds(ctx.institutionId, ctx.userId);
    const [students, quizzes, assignments] = await Promise.all([
      teacherStudentIds(ctx.institutionId, ctx.userId),
      Quiz.countDocuments({ institutionId: ctx.institutionId, teacherId: ctx.userId, status: { $ne: 'archived' } }),
      QuizAssignment.find({ institutionId: ctx.institutionId, teacherId: ctx.userId }).sort({ dueAt: 1 }).lean(),
    ]);
    const summaries = await studentSummaries(ctx.institutionId, { teacherId: ctx.userId });
    const agg = aggregateSummaries(summaries);
    const now = new Date();
    const pending = assignments.filter((a) => a.startAt <= now && a.dueAt > now && !a.closedAt);
    const best = await bestAttempts({ institutionId: ctx.institutionId, assignmentId: { $in: pending.map((a) => a._id) } });
    ok(res, {
      counts: { classes: classIds.length, students: students.length, quizzes, pendingAssessments: pending.length },
      completionRate: agg.completionRate,
      averageScore: agg.averageScore,
      needsSupport: (await attachNames(agg.needsAttention)).slice(0, 8),
      upcoming: pending.slice(0, 6).map((a) => ({ id: a._id.toString(), title: a.title, dueAt: a.dueAt, assigned: a.studentIds.length, completed: best.filter((b) => b.assignmentId.equals(a._id)).length })),
    });
  }),
);

/* -------------------------------- Materials -------------------------------- */

const materialView = (m: InstanceType<typeof LearningMaterial> | Record<string, any>) => ({
  id: m._id.toString(),
  title: m.title,
  subjectName: m.subjectName,
  kind: m.kind ?? 'pdf',
  originalName: m.originalName,
  sizeBytes: m.sizeBytes,
  pageCount: m.pageCount,
  textChars: m.textChars,
  status: m.status,
  stage: m.stage ?? null,
  progress: m.progress ? { done: m.progress.done ?? 0, total: m.progress.total ?? 0 } : { done: 0, total: 0 },
  extractionMethod: m.extractionMethod ?? null,
  ocrConfidence: m.ocrConfidence ?? null,
  ocrAvailable: env.OCR_ENABLED,
  error: m.error,
  createdAt: m.createdAt,
  processedAt: m.processedAt ?? null,
});

teacherRouter.get(
  '/materials',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const items = await LearningMaterial.find({ institutionId: ctx.institutionId, teacherId: ctx.userId }).sort({ createdAt: -1 }).lean();
    ok(res, { items: items.map(materialView) });
  }),
);

const uploadLimiter = limiter({ windowMs: 60 * 60_000, max: 40, message: 'Upload limit reached. Try again later.' });

/** Stores a file and starts reading it. Text layers finish here; scanned pages continue as background OCR (status stays `processing`). */
async function createMaterial(req: Request, kind: MaterialKind, body: Buffer, meta: { title: string; subjectName?: string; originalName?: string }) {
  const ctx = tenantOf(req);
  const id = new Types.ObjectId();
  const storageKey = `institutions/${ctx.institutionId}/materials/${id}.${kind === 'text' ? 'txt' : kind}`;
  await storage().put(storageKey, body, CONTENT_TYPES[kind]);
  await LearningMaterial.create({ _id: id, institutionId: ctx.institutionId, teacherId: ctx.userId, kind, ...meta, title: meta.title.slice(0, 160), originalName: meta.originalName?.slice(0, 200), storageKey, sizeBytes: body.length, status: 'uploaded' });
  await startMaterialProcessing(id.toString(), body);
  const material = (await LearningMaterial.findById(id).lean())!;
  await audit(req, { action: 'material.uploaded', targetType: 'LearningMaterial', targetId: id, summary: `Uploaded material ${material.title}` });
  return materialView(material);
}

/** One PDF or Word file (`file`), or up to 10 photos of textbook pages (`photos`). */
teacherRouter.post(
  '/materials',
  uploadLimiter,
  (req, _res, next) => {
    // Uploads are held in memory, so the whole request is limited, not only each file.
    const length = Number(req.get('content-length'));
    next(length > 0 && length <= MAX_PDF_BYTES + 1024 * 1024 ? undefined : new AppError(413, 'TOO_LARGE', `Uploads can be up to ${MAX_PDF_MB} MB`));
  },
  upload.fields([{ name: 'file', maxCount: 1 }, { name: 'photos', maxCount: MAX_PHOTOS }]),
  ah(async (req, res) => {
    const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
    const body = z.object({ title: z.string().trim().min(1).max(160).optional(), subjectName: z.string().trim().max(80).optional() }).parse(req.body);
    const file = files.file?.[0];
    if (file) {
      // Validate by content, not by the client-supplied name or MIME type.
      const kind = documentKind(file.buffer);
      if (!kind) throw badRequest('Only PDF and Word (.docx) files are accepted');
      const title = body.title || file.originalname.replace(/\.(pdf|docx)$/i, '');
      return ok(res, { material: await createMaterial(req, kind, file.buffer, { title, subjectName: body.subjectName, originalName: file.originalname }) }, 201);
    }
    if (!files.photos?.length) throw badRequest('Choose a file or photos to upload');
    const pdf = await photosToPdf(files.photos.map((f) => f.buffer));
    ok(res, { material: await createMaterial(req, 'pdf', pdf, { title: body.title || 'Textbook photos', subjectName: body.subjectName, originalName: 'photos.pdf' }) }, 201);
  }),
);

teacherRouter.post(
  '/materials/text',
  uploadLimiter,
  validate(pastedTextSchema),
  ah(async (req, res) => {
    const { text, title, subjectName } = req.body as z.infer<typeof pastedTextSchema>;
    ok(res, { material: await createMaterial(req, 'text', Buffer.from(text, 'utf8'), { title: title || text.split('\n')[0].slice(0, 60), subjectName, originalName: 'pasted-text.txt' }) }, 201);
  }),
);

teacherRouter.get(
  '/materials/:id',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const m = await LearningMaterial.findOne({ _id: idParam(req), institutionId: ctx.institutionId, teacherId: ctx.userId }).select('+pages').lean();
    if (!m) throw notFound('Material not found');
    ok(res, { material: materialView(m), pages: m.pages.map((p) => ({ n: p.n, chars: p.text?.length ?? 0, preview: (p.text ?? '').slice(0, 1200) })) });
  }),
);

/** Retries a failed material, or starts OCR for one that was left as `needs_ocr`. */
teacherRouter.post(
  '/materials/:id/process',
  limiter({ windowMs: 60 * 60_000, max: 30, message: 'Too many processing requests. Try again later.' }),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const m = await LearningMaterial.findOne({ _id: idParam(req), institutionId: ctx.institutionId, teacherId: ctx.userId }).lean();
    if (!m) throw notFound('Material not found');
    if (m.status === 'ready') throw conflict('This material has already been processed');
    if (m.status === 'processing' || m.status === 'uploaded') throw conflict('This material is already being processed');
    if (m.status === 'needs_ocr' && !env.OCR_ENABLED) throw badRequest('OCR is turned off on this server (OCR_ENABLED=false). Upload a searchable PDF instead.');
    await startMaterialProcessing(m._id.toString());
    const updated = (await LearningMaterial.findById(m._id).lean())!;
    ok(res, { material: materialView(updated) });
  }),
);

/** Reads the pages chosen for a quiz. Returns at once when their text is stored; scanned pages continue as background OCR. */
teacherRouter.post(
  '/materials/:id/pages',
  limiter({ windowMs: 60 * 60_000, max: 60, message: 'Too many processing requests. Try again later.' }),
  validate(readPagesSchema),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const m = await LearningMaterial.findOne({ _id: idParam(req), institutionId: ctx.institutionId, teacherId: ctx.userId }).lean();
    if (!m) throw notFound('Material not found');
    if (m.status !== 'ready') throw conflict('This material is not ready yet. Try again when its status is Completed.');
    const pages = [...new Set(req.body.pages as number[])].sort((a, b) => a - b);
    if (pages[pages.length - 1] > m.pageCount) throw badRequest(`This file has ${m.pageCount} pages`);
    await readSelectedPages(m._id.toString(), pages);
    ok(res, { material: materialView((await LearningMaterial.findById(m._id).lean())!) });
  }),
);

teacherRouter.get(
  '/materials/:id/file',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const m = await LearningMaterial.findOne({ _id: idParam(req), institutionId: ctx.institutionId, teacherId: ctx.userId }).lean();
    if (!m) throw notFound('Material not found');
    const url = await storage().signedUrl(m.storageKey, m.originalName ?? 'material.pdf');
    if (url) return ok(res, { url });
    const buf = await storage().read(m.storageKey);
    res.setHeader('Content-Type', CONTENT_TYPES[(m.kind ?? 'pdf') as MaterialKind]);
    res.setHeader('Content-Disposition', `inline; filename="${(m.originalName ?? 'material.pdf').replace(/[^\w.\- ]/g, '_')}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(buf);
  }),
);

teacherRouter.delete(
  '/materials/:id',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const m = await LearningMaterial.findOneAndDelete({ _id: idParam(req), institutionId: ctx.institutionId, teacherId: ctx.userId });
    if (!m) throw notFound('Material not found');
    await storage().remove(m.storageKey).catch(() => undefined);
    await audit(req, { action: 'material.deleted', targetType: 'LearningMaterial', targetId: m._id, summary: `Deleted material ${m.title}` });
    ok(res, { success: true });
  }),
);

/* ---------------------------- AI generation jobs ---------------------------- */

/** Mounted at /api/ai so the generation endpoint matches the documented API. */
export const aiRouter = Router();
aiRouter.use(...guard('teacher'));

aiRouter.post(
  '/quizzes/generate',
  generationLimiter,
  validate(generationRequestSchema),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const key = req.get('idempotency-key');
    const idempotencyKey = key && /^[\w-]{8,80}$/.test(key) ? key : undefined;
    const job = await startGeneration(req.body as GenerationRequest, { userId: ctx.userId, institutionId: ctx.institutionId }, { idempotencyKey, correlationId: req.requestId ?? crypto.randomUUID() });
    ok(res, { jobId: job._id.toString(), status: job.status }, 202);
  }),
);

const fullQuestion = (q: { _id?: Types.ObjectId; question: string; options: Array<{ id: string; text: string; misconceptionTag?: string | null }>; correctOptionId: string; explanation: string; topic: string; difficulty: string; questionHash: string } & Parameters<typeof questionDetails>[0]) => ({
  sourceQuestionId: q._id?.toString(),
  questionHash: q.questionHash,
  question: q.question,
  // Teacher view: includes misconception tags (never sent to students).
  options: q.options.map((o) => ({ id: o.id, text: o.text, ...(o.misconceptionTag ? { misconceptionTag: o.misconceptionTag } : {}) })),
  correctOptionId: q.correctOptionId,
  explanation: q.explanation,
  topic: q.topic,
  difficulty: q.difficulty,
  ...questionDetails(q),
});

aiRouter.get(
  '/jobs/:id',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const job = await GenerationJob.findOne({ _id: idParam(req), institutionId: ctx.institutionId, teacherId: ctx.userId }).lean();
    if (!job) throw notFound('Generation job not found');
    let questions: ReturnType<typeof fullQuestion>[] = [];
    if (job.status === 'succeeded') {
      const docs = await Question.find({ _id: { $in: job.questionIds } }).lean();
      const byId = new Map(docs.map((d) => [d._id.toString(), d]));
      questions = job.questionIds.map((id) => byId.get(id.toString())).filter(Boolean).map((d) => fullQuestion(d!));
    }
    ok(res, { id: job._id.toString(), status: job.status, cacheHit: job.cacheHit, bankCount: job.bankCount ?? 0, warnings: job.warnings, error: job.error, questions, request: job.request });
  }),
);

/* --------------------------------- Quizzes --------------------------------- */

const editableQuestion = z.intersection(questionSchema, z.object({ qid: z.string().max(64).optional(), sourceQuestionId: objectIdSchema.optional() }));

const createQuizSchema = z.object({
  settings: quizSettingsSchema,
  jobId: objectIdSchema.optional(),
  questions: z.array(editableQuestion).max(100).optional(),
});

const quizView = (q: Record<string, any>, extra: Record<string, unknown> = {}) => ({
  id: q._id.toString(),
  title: q.title,
  subjectId: q.subjectId?.toString(),
  subjectName: q.subjectName,
  language: q.language,
  difficulty: q.difficulty,
  marksPerQuestion: q.marksPerQuestion,
  negativeMarking: q.negativeMarking,
  durationMinutes: q.durationMinutes,
  maxAttempts: q.maxAttempts,
  immediateFeedback: q.immediateFeedback,
  showCorrectAnswers: q.showCorrectAnswers,
  displayMode: q.displayMode,
  shuffleQuestions: q.shuffleQuestions ?? false,
  // Quizzes saved before examination mode have no exam fields: report the effective defaults.
  passingPercentage: q.passingPercentage === undefined ? null : q.passingPercentage,
  navigationPolicy: q.navigationPolicy ?? 'free',
  requireFullscreen: q.requireFullscreen ?? false,
  violationPolicy: q.violationPolicy ?? 'WARNING_ONLY',
  violationLimit: q.violationLimit ?? 3,
  recoveryPolicy: q.recoveryPolicy ?? 'ALLOW_RESUME',
  status: q.status,
  hasUnpublishedChanges: q.hasUnpublishedChanges,
  latestVersion: q.latestVersion,
  source: q.source,
  questionCount: q.questions?.length ?? 0,
  updatedAt: q.updatedAt,
  createdAt: q.createdAt,
  ...extra,
});

/** Validates edited questions, assigns stable ids and rejects duplicates within the quiz. */
function buildQuizQuestions(input: Array<z.infer<typeof editableQuestion>>, existing: Array<{ qid: string; answerConfirmedFor?: string | null }> = []) {
  const known = new Map(existing.map((q) => [q.qid, q]));
  const hashes = new Set<string>();
  return input.map((q, i) => {
    const hash = questionHash(q);
    if (hashes.has(hash)) throw badRequest(`Question ${i + 1} duplicates another question in this quiz`);
    hashes.add(hash);
    return {
      qid: q.qid && known.has(q.qid) ? q.qid : crypto.randomUUID().slice(0, 12),
      sourceQuestionId: q.sourceQuestionId ? new Types.ObjectId(q.sourceQuestionId) : undefined,
      questionHash: hash,
      question: q.question,
      options: q.options.map((o) => {
        const tag = o.id === q.correctOptionId ? undefined : normalizeMisconceptionTag(o.misconceptionTag);
        return { id: o.id, text: o.text, ...(tag ? { misconceptionTag: tag } : {}) };
      }),
      correctOptionId: q.correctOptionId,
      explanation: q.explanation,
      topic: q.topic,
      difficulty: q.difficulty,
      marks: q.marks,
      ...questionDetails(q),
      // Kept on the server; it lapses by itself when the question or its answer changes.
      answerConfirmedFor: (q.qid && known.get(q.qid)?.answerConfirmedFor) || undefined,
    };
  });
}

async function resolveSubject(institutionId: Types.ObjectId, subjectId?: string) {
  if (!subjectId) return undefined;
  const s = await Subject.findOne({ _id: subjectId, institutionId }).lean();
  if (!s) throw badRequest('Subject not found');
  return s._id;
}

teacherRouter.get(
  '/quizzes',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const status = (['draft', 'published', 'archived'] as const).find((s) => s === req.query.status);
    const quizzes = await Quiz.find({ institutionId: ctx.institutionId, teacherId: ctx.userId, ...(status ? { status } : { status: { $ne: 'archived' } }) })
      .select('-questions.explanation -questions.options')
      .sort({ updatedAt: -1 })
      .lean();
    const counts = await QuizAssignment.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { institutionId: ctx.institutionId, quizId: { $in: quizzes.map((q) => q._id) } } }, { $group: { _id: '$quizId', n: { $sum: 1 } } }]);
    ok(res, { items: quizzes.map((q) => quizView(q, { assignments: counts.find((c) => c._id.equals(q._id))?.n ?? 0 })) });
  }),
);

teacherRouter.post(
  '/quizzes',
  validate(createQuizSchema),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const { settings, jobId } = req.body as z.infer<typeof createQuizSchema>;
    let questions = req.body.questions as Array<z.infer<typeof editableQuestion>> | undefined;
    let source: Record<string, unknown> = { method: 'manual' };
    if (jobId && !questions) {
      const job = await GenerationJob.findOne({ _id: jobId, institutionId: ctx.institutionId, teacherId: ctx.userId, status: 'succeeded' }).lean();
      if (!job) throw notFound('Generated questions not found');
      const docs = await Question.find({ _id: { $in: job.questionIds } }).lean();
      questions = docs.map((d) => ({ ...fullQuestion(d), sourceQuestionId: d._id.toString(), marks: settings.marksPerQuestion }) as never);
    }
    if (jobId) {
      const job = await GenerationJob.findOne({ _id: jobId, institutionId: ctx.institutionId, teacherId: ctx.userId }).lean();
      const r = job?.request as GenerationRequest | undefined;
      if (r) source = { method: r.source.method, summary: r.source.method === 'topic' ? r.source.topic : r.source.method === 'topics' ? r.source.topics.map((t) => t.name).join(', ') : 'Uploaded material', materialId: r.source.method === 'pdf' ? r.source.materialId : undefined };
    }
    const quiz = await Quiz.create({
      institutionId: ctx.institutionId,
      teacherId: ctx.userId,
      ...settings,
      // null (no pass mark) is stored as it is; the model's type only knows the default.
      passingPercentage: settings.passingPercentage as number,
      subjectId: await resolveSubject(ctx.institutionId, settings.subjectId),
      questions: buildQuizQuestions(questions ?? []),
      status: 'draft',
      source,
      generationJobId: jobId,
    });
    void queueAnswerChecks(quiz.subjectName, checkable(quiz), ctx);
    await audit(req, { action: 'quiz.created', targetType: 'Quiz', targetId: quiz._id, summary: `Created quiz draft ${quiz.title}` });
    ok(res, { quiz: quizView(quiz.toObject()) }, 201);
  }),
);

const checkable = (quiz: { questions: unknown }) => quiz.questions as CheckableQuestion[];

async function ownQuiz(req: Parameters<typeof tenantOf>[0]) {
  const ctx = tenantOf(req);
  const quiz = await Quiz.findOne({ _id: idParam(req), institutionId: ctx.institutionId, teacherId: ctx.userId });
  if (!quiz) throw notFound('Quiz not found');
  return { ctx, quiz };
}

teacherRouter.get(
  '/quizzes/:id',
  ah(async (req, res) => {
    const { quiz } = await ownQuiz(req);
    const assignments = await QuizAssignment.find({ quizId: quiz._id }).populate('classId', 'name').sort({ createdAt: -1 }).lean();
    ok(res, {
      quiz: quizView(quiz.toObject(), {
        questions: quiz.questions.map((q) => ({ qid: q.qid, sourceQuestionId: q.sourceQuestionId?.toString(), question: q.question, options: q.options.map((o) => ({ id: o.id, text: o.text, ...(o.misconceptionTag ? { misconceptionTag: o.misconceptionTag } : {}) })), correctOptionId: q.correctOptionId, explanation: q.explanation, topic: q.topic, difficulty: q.difficulty, marks: q.marks, ...questionDetails(q) })),
        assignments: assignments.map((a) => ({ id: a._id.toString(), className: (a.classId as unknown as { name?: string })?.name, startAt: a.startAt, dueAt: a.dueAt, students: a.studentIds.length })),
      }),
    });
  }),
);

const updateQuizSchema = z.object({ settings: quizSettingsSchema.optional(), questions: z.array(editableQuestion).max(100).optional() });

teacherRouter.patch(
  '/quizzes/:id',
  validate(updateQuizSchema),
  ah(async (req, res) => {
    const { ctx, quiz } = await ownQuiz(req);
    if (quiz.status === 'archived') throw conflict('Archived quizzes cannot be edited');
    const { settings, questions } = req.body as z.infer<typeof updateQuizSchema>;
    if (settings) {
      Object.assign(quiz, { ...settings, subjectId: await resolveSubject(ctx.institutionId, settings.subjectId) });
    }
    if (questions) quiz.set('questions', buildQuizQuestions(questions, quiz.questions));
    // Published versions are immutable; edits accumulate on the draft until re-published.
    quiz.hasUnpublishedChanges = true;
    await quiz.save();
    if (questions) void queueAnswerChecks(quiz.subjectName, checkable(quiz), ctx);
    ok(res, { quiz: quizView(quiz.toObject()) });
  }),
);

/** "Check answer": how each question's key compares with the separate AI solution. */
teacherRouter.get(
  '/quizzes/:id/answer-checks',
  ah(async (req, res) => {
    const { quiz } = await ownQuiz(req);
    ok(res, { items: await answerChecksFor(checkable(quiz)) });
  }),
);

/** The teacher has checked the answer. Applies to this exact question and answer; any edit asks again. */
teacherRouter.post(
  '/quizzes/:id/questions/:qid/confirm-answer',
  validate(confirmAnswerSchema),
  ah(async (req, res) => {
    const { quiz } = await ownQuiz(req);
    if (quiz.status === 'archived') throw conflict('Archived quizzes cannot be edited');
    const q = quiz.questions.find((x) => x.qid === req.params.qid);
    if (!q) throw notFound('Question not found');
    const changed = 'This question has changed. Reload the quiz and check it again.';
    const answer = q.numeric ? numericText(q.numeric) : q.correctOptionId;
    if (q.correctOptionId !== req.body.correctOptionId || (q.numeric && req.body.numericAnswer !== answer)) throw conflict(changed);
    const set = await Quiz.updateOne(
      { _id: quiz._id, questions: { $elemMatch: { qid: q.qid, questionHash: q.questionHash, correctOptionId: q.correctOptionId } } },
      { $set: { 'questions.$.answerConfirmedFor': questionFingerprint(q as unknown as CheckableQuestion) } },
    );
    if (!set.matchedCount) throw conflict(changed);
    await audit(req, { action: 'quiz.answer_confirmed', targetType: 'Quiz', targetId: quiz._id, summary: `Confirmed answer ${answer} for question ${quiz.questions.indexOf(q) + 1} of ${quiz.title}` });
    ok(res, { qid: q.qid, status: 'confirmed' });
  }),
);

/* Explanations: what students see after a quiz. Edits apply only to the teacher's own school. */
async function explanationScope(req: Request) {
  const { ctx, quiz } = await ownQuiz(req);
  return { scope: { institutionId: ctx.institutionId, teacherId: ctx.userId, quizId: quiz._id }, quiz };
}
const explanationKey = (req: Request) => z.string().regex(/^[0-9a-f]{64}$/).parse(req.params.key);

teacherRouter.get(
  '/quizzes/:id/explanations',
  ah(async (req, res) => {
    const { scope, quiz } = await explanationScope(req);
    ok(res, { title: quiz.title, items: await feedbackReview(scope) });
  }),
);

teacherRouter.put(
  '/quizzes/:id/explanations/:key',
  validate(feedbackEditSchema),
  ah(async (req, res) => {
    const { scope, quiz } = await explanationScope(req);
    const item = await saveSchoolFeedback(scope, explanationKey(req), req.body);
    await audit(req, { action: 'feedback.edited', targetType: 'Quiz', targetId: quiz._id, summary: `Edited the explanation of question ${item.number} of ${quiz.title}` });
    ok(res, { item });
  }),
);

teacherRouter.post(
  '/quizzes/:id/explanations/:key/keep',
  ah(async (req, res) => {
    const { scope, quiz } = await explanationScope(req);
    const item = await keepReportedFeedback(scope, explanationKey(req));
    await audit(req, { action: 'feedback.kept', targetType: 'Quiz', targetId: quiz._id, summary: `Kept the reported explanation of question ${item.number} of ${quiz.title}` });
    ok(res, { item });
  }),
);

teacherRouter.delete(
  '/quizzes/:id/explanations/:key',
  ah(async (req, res) => {
    const { scope, quiz } = await explanationScope(req);
    const item = await discardSchoolFeedback(scope, explanationKey(req));
    await audit(req, { action: 'feedback.reverted', targetType: 'Quiz', targetId: quiz._id, summary: `Went back to the shared explanation of question ${item.number} of ${quiz.title}` });
    ok(res, { item });
  }),
);

teacherRouter.post(
  '/quizzes/:id/questions/:qid/regenerate',
  generationLimiter,
  ah(async (req, res) => {
    const { ctx, quiz } = await ownQuiz(req);
    const target = quiz.questions.find((q) => q.qid === req.params.qid);
    if (!target) throw notFound('Question not found');
    const job = quiz.generationJobId ? await GenerationJob.findOne({ _id: quiz.generationJobId, institutionId: ctx.institutionId }).lean() : null;
    const request = job?.request as GenerationRequest | undefined;
    const { question, questionId } = await regenerateOne(
      { userId: ctx.userId, institutionId: ctx.institutionId },
      {
        subject: quiz.subjectName,
        language: quiz.language,
        difficulty: target.difficulty as 'Easy' | 'Medium' | 'Hard',
        optionCount: target.options.length,
        topic: target.topic,
        existingHashes: quiz.questions.filter((q) => q.qid !== target.qid).map((q) => q.questionHash),
        avoid: quiz.questions.map((q) => q.question),
        request: request?.source.method === 'pdf' ? request : undefined,
        classBand: (target.classBand as ClassBand | null | undefined) ?? request?.classBand,
        trueFalse: request?.questionType === 'true_false' && target.options.length === 2,
        numeric: Boolean(target.numeric),
      },
      req.requestId ?? crypto.randomUUID(),
    );
    // Returned for review; the teacher saves the quiz to keep it.
    ok(res, { question: { ...question, sourceQuestionId: questionId?.toString(), qid: target.qid, marks: target.marks } });
  }),
);

teacherRouter.post(
  '/quizzes/:id/publish',
  validate(z.object({ confirm: z.literal(true) })),
  ah(async (req, res) => {
    const { ctx, quiz } = await ownQuiz(req);
    if (quiz.status === 'archived') throw conflict('Archived quizzes cannot be published');
    if (!quiz.questions.length) throw badRequest('Add at least one question before publishing');
    if (quiz.status === 'published' && !quiz.hasUnpublishedChanges) throw conflict('There are no changes to publish');
    const blocked = await blockingAnswerChecks(quiz.subjectName, checkable(quiz), ctx);
    if (blocked.length) throw new AppError(409, 'ANSWER_CHECK_REQUIRED', blockedMessage(blocked), { questions: blocked });
    // The checks can take a while: never publish a copy that was edited in the meantime.
    if (!(await Quiz.exists({ _id: quiz._id, updatedAt: quiz.updatedAt }))) throw conflict('The quiz changed while its answers were being checked. Review it and publish again.');
    const version = await mongoose.connection.transaction(async (session) => {
      const next = quiz.latestVersion + 1;
      const [v] = await QuizVersion.create(
        [
          {
            institutionId: ctx.institutionId,
            quizId: quiz._id,
            teacherId: ctx.userId,
            version: next,
            title: quiz.title,
            subjectId: quiz.subjectId,
            subjectName: quiz.subjectName,
            language: quiz.language,
            difficulty: quiz.difficulty,
            marksPerQuestion: quiz.marksPerQuestion,
            negativeMarking: quiz.negativeMarking,
            durationMinutes: quiz.durationMinutes,
            maxAttempts: quiz.maxAttempts,
            immediateFeedback: quiz.immediateFeedback,
            showCorrectAnswers: quiz.showCorrectAnswers,
            displayMode: quiz.displayMode,
            shuffleQuestions: quiz.shuffleQuestions,
            passingPercentage: quiz.passingPercentage,
            navigationPolicy: quiz.navigationPolicy,
            requireFullscreen: quiz.requireFullscreen,
            violationPolicy: quiz.violationPolicy,
            violationLimit: quiz.violationLimit,
            recoveryPolicy: quiz.recoveryPolicy,
            questions: quiz.questions.map((q) => q.toObject()),
            totalMarks: quiz.questions.reduce((s, q) => s + q.marks, 0),
          },
        ],
        { session },
      );
      quiz.status = 'published';
      quiz.latestVersion = next;
      quiz.latestVersionId = v._id;
      quiz.hasUnpublishedChanges = false;
      await quiz.save({ session });
      return v;
    });
    // Publishing is the teacher's approval. The quiz is already live, so a failure here must not undo it.
    await approveInBank(version.questions).catch((err) => logger.warn({ err }, 'question bank approval failed'));
    await audit(req, { action: 'quiz.published', targetType: 'Quiz', targetId: quiz._id, summary: `Published ${quiz.title} (version ${version.version})` });
    ok(res, { quiz: quizView(quiz.toObject()), version: version.version });
  }),
);

teacherRouter.delete(
  '/quizzes/:id',
  ah(async (req, res) => {
    const { quiz } = await ownQuiz(req);
    const assigned = await QuizAssignment.exists({ quizId: quiz._id });
    // Assigned quizzes are archived, never deleted, so results stay intact.
    if (assigned) {
      quiz.status = 'archived';
      await quiz.save();
    } else await quiz.deleteOne();
    await audit(req, { action: assigned ? 'quiz.archived' : 'quiz.deleted', targetType: 'Quiz', targetId: quiz._id, summary: `${assigned ? 'Archived' : 'Deleted'} quiz ${quiz.title}` });
    ok(res, { archived: Boolean(assigned) });
  }),
);

teacherRouter.post(
  '/quizzes/:id/assign',
  validate(assignQuizSchema),
  ah(async (req, res) => {
    const { ctx, quiz } = await ownQuiz(req);
    if (quiz.status !== 'published' || !quiz.latestVersionId) throw badRequest('Publish the quiz before assigning it');
    const classId = new Types.ObjectId(req.body.classId);
    const klass = await assertTeachesClass(ctx.institutionId, ctx.userId, classId, { requireActive: true });
    // Recipients: active students enrolled in this class of this institution — never anyone else.
    const enrolled = await Enrollment.find({ institutionId: ctx.institutionId, classId }).distinct('studentId');
    const activeIds = await User.find({ _id: { $in: enrolled }, institutionId: ctx.institutionId, role: 'student', status: 'active' }).distinct('_id');
    let studentIds = activeIds as Types.ObjectId[];
    const selected = req.body.studentIds?.length ? [...new Set(req.body.studentIds as string[])] : undefined;
    if (selected) {
      const allowed = new Set(studentIds.map(String));
      if (!selected.every((s) => allowed.has(s))) throw badRequest('Some selected students are not active members of this class');
      studentIds = selected.map((s) => new Types.ObjectId(s));
    }
    if (!studentIds.length) throw badRequest('This class has no active students to assign');
    // No duplicates: students who already have an open (scheduled or running) assignment of this quiz are skipped.
    const open = await QuizAssignment.find({ institutionId: ctx.institutionId, quizId: quiz._id, closedAt: null, dueAt: { $gt: new Date() }, studentIds: { $in: studentIds } }).select('studentIds').lean();
    const already = new Set(open.flatMap((a) => a.studentIds.map(String)));
    const skipped = studentIds.filter((s) => already.has(s.toString())).length;
    studentIds = studentIds.filter((s) => !already.has(s.toString()));
    if (!studentIds.length) throw conflict(skipped === 1 ? 'This student already has this quiz assigned and open.' : 'These students already have this quiz assigned and open. Close the existing assignment first, or choose other students.');
    const assignment = await QuizAssignment.create({
      institutionId: ctx.institutionId,
      quizId: quiz._id,
      quizVersionId: quiz.latestVersionId,
      teacherId: ctx.userId,
      classId,
      studentIds,
      wholeClass: !selected && skipped === 0,
      title: quiz.title,
      subjectName: quiz.subjectName,
      startAt: req.body.startAt,
      dueAt: req.body.dueAt,
      classBand: bandForClass(klass),
    });
    // Feedback for every question is generated now, in the background, so a student's submit never calls the AI.
    void queueFeedbackBuild(assignment.quizVersionId, assignment.classBand as ClassBand, { institutionId: ctx.institutionId, teacherId: ctx.userId });
    await notify(studentIds, { institutionId: ctx.institutionId, type: 'quiz.assigned', title: `New quiz: ${quiz.title}`, body: `Due ${new Date(req.body.dueAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`, link: `/student/quizzes/${assignment._id}` });
    await audit(req, { action: 'quiz.assigned', targetType: 'QuizAssignment', targetId: assignment._id, summary: `Assigned ${quiz.title} to ${klass.name} (${studentIds.length} students)` });
    ok(res, { id: assignment._id.toString(), assigned: studentIds.length, skipped, classBand: assignment.classBand }, 201);
  }),
);

/* ------------------------------- Assignments ------------------------------- */

teacherRouter.get(
  '/assignments',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const assignments = await QuizAssignment.find({ institutionId: ctx.institutionId, teacherId: ctx.userId }).sort({ createdAt: -1 }).limit(200).populate('classId', 'name').lean();
    const ids = assignments.map((a) => a._id);
    const [best, startedAgg] = await Promise.all([
      bestAttempts({ institutionId: ctx.institutionId, assignmentId: { $in: ids } }),
      QuizAttempt.aggregate<{ _id: Types.ObjectId; students: Types.ObjectId[] }>([{ $match: { institutionId: ctx.institutionId, assignmentId: { $in: ids } } }, { $group: { _id: '$assignmentId', students: { $addToSet: '$studentId' } } }]),
    ]);
    ok(res, {
      items: assignments.map((a) => {
        const rows = best.filter((b) => b.assignmentId.equals(a._id));
        const started = startedAgg.find((s) => s._id.equals(a._id))?.students.length ?? 0;
        return {
          id: a._id.toString(),
          quizId: a.quizId.toString(),
          title: a.title,
          subjectName: a.subjectName,
          className: (a.classId as unknown as { name?: string })?.name,
          startAt: a.startAt,
          dueAt: a.dueAt,
          assigned: a.studentIds.length,
          completed: rows.length,
          average: rows.length ? rows.reduce((s, r) => s + r.best, 0) / rows.length : null,
          status: assignmentStatus(a, rows.length, a.studentIds.length, started),
        };
      }),
    });
  }),
);

teacherRouter.post(
  '/assignments/:id/close',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const a = await QuizAssignment.findOneAndUpdate({ _id: idParam(req), institutionId: ctx.institutionId, teacherId: ctx.userId, closedAt: null }, { closedAt: new Date() }, { returnDocument: 'after' });
    if (!a) throw notFound('Assignment not found or already closed');
    await audit(req, { action: 'quiz.assignment_closed', targetType: 'QuizAssignment', targetId: a._id, summary: `Closed assignment ${a.title}` });
    ok(res, { success: true });
  }),
);

/* --------------------------------- Students -------------------------------- */

teacherRouter.get(
  '/students',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const classes = await teacherClasses(ctx.institutionId, ctx.userId);
    const wanted = typeof req.query.classId === 'string' && req.query.classId ? req.query.classId : null;
    // A class the teacher doesn't teach is "not found" — never a silent fallback to all their students.
    if (wanted && !classes.some((c) => c._id.toString() === wanted)) throw notFound('Class not found');
    const classFilter = wanted ? [new Types.ObjectId(wanted)] : classes.map((c) => c._id);
    const enrollments = await Enrollment.find({ institutionId: ctx.institutionId, classId: { $in: classFilter } }).lean();
    const ids = [...new Set(enrollments.map((e) => e.studentId.toString()))].map((s) => new Types.ObjectId(s));
    const [students, summaries] = await Promise.all([
      User.find({ _id: { $in: ids }, institutionId: ctx.institutionId }).sort({ fullName: 1 }).lean(),
      studentSummaries(ctx.institutionId, { teacherId: ctx.userId }, ids),
    ]);
    const className = new Map(classes.map((c) => [c._id.toString(), c.name]));
    ok(res, {
      items: students.map((s) => {
        const sum = summaries.find((x) => x.studentId === s._id.toString());
        return {
          ...publicUser(s),
          classNames: enrollments.filter((e) => e.studentId.equals(s._id) && className.has(e.classId.toString())).map((e) => className.get(e.classId.toString())),
          assigned: sum?.assigned ?? 0,
          completed: sum?.completed ?? 0,
          overdue: sum?.overdue ?? 0,
          average: sum?.average ?? null,
          needsAttention: sum?.needsAttention ?? false,
          reason: sum?.reason,
        };
      }),
    });
  }),
);

teacherRouter.get(
  '/students/:id/progress',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const id = idParam(req);
    await assertTeachesStudent(ctx.institutionId, ctx.userId, id);
    const student = await User.findById(id).lean();
    ok(res, { student: publicUser(student!), progress: await studentProgress(ctx.institutionId, id) });
  }),
);

/* -------------------------------- Analytics -------------------------------- */

teacherRouter.get(
  '/analytics',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const assignments = await QuizAssignment.find({ institutionId: ctx.institutionId, teacherId: ctx.userId }).sort({ startAt: -1 }).limit(100).populate('classId', 'name').lean();
    const best = await bestAttempts({ institutionId: ctx.institutionId, assignmentId: { $in: assignments.map((a) => a._id) } });
    const byClass = new Map<string, number[]>();
    const rows = assignments.map((a) => {
      const r = best.filter((b) => b.assignmentId.equals(a._id));
      const cname = (a.classId as unknown as { name?: string })?.name ?? '—';
      byClass.set(cname, [...(byClass.get(cname) ?? []), ...r.map((x) => x.best)]);
      return {
        id: a._id.toString(),
        title: a.title,
        className: cname,
        startAt: a.startAt,
        dueAt: a.dueAt,
        assigned: a.studentIds.length,
        completed: r.length,
        average: r.length ? r.reduce((s, x) => s + x.best, 0) / r.length : null,
      };
    });
    const summaries = await studentSummaries(ctx.institutionId, { teacherId: ctx.userId });
    ok(res, {
      assignments: rows,
      classes: [...byClass.entries()].map(([name, scores]) => ({ name, average: scores.length ? scores.reduce((s, x) => s + x, 0) / scores.length : null, attempts: scores.length })),
      needsRevision: (await attachNames(summaries.filter((s) => s.needsAttention))).slice(0, 20),
    });
  }),
);

teacherRouter.get(
  '/analytics/assignments/:id',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const a = await QuizAssignment.findOne({ _id: idParam(req), institutionId: ctx.institutionId, teacherId: ctx.userId }).populate('classId', 'name').lean();
    if (!a) throw notFound('Assignment not found');
    const version = await QuizVersion.findById(a.quizVersionId).lean();
    if (!version) throw notFound();
    const [attempts, students] = await Promise.all([
      QuizAttempt.find({ assignmentId: a._id }).sort({ submittedAt: -1 }).lean(),
      User.find({ _id: { $in: a.studentIds } }).select('fullName username').sort({ fullName: 1 }).lean(),
    ]);
    const submitted = attempts.filter((x) => x.status === 'submitted');
    const answers = await StudentAnswer.find({ attemptId: { $in: submitted.map((x) => x._id) } }).lean();

    const studentRows = students.map((s) => {
      const mine = attempts.filter((x) => x.studentId.equals(s._id));
      const done = mine.filter((x) => x.status === 'submitted');
      const bestPct = done.length ? Math.max(...done.map((x) => x.percentage)) : null;
      const bestAttempt = done.find((x) => x.percentage === bestPct);
      const state = done.length ? 'completed' : mine.some((x) => x.status === 'in_progress') ? 'in_progress' : a.closedAt || a.dueAt < new Date() ? 'missed' : 'not_started';
      // Examination integrity: violations across all attempts, and whether any attempt was ended by policy.
      const violations = mine.reduce((n, x) => n + (x.violationCount ?? 0), 0);
      return { studentId: s._id.toString(), fullName: s.fullName, username: s.username, attempts: done.length, best: bestPct, score: bestAttempt?.score, maxScore: version.totalMarks, lastSubmittedAt: done[0]?.submittedAt, status: state, passed: bestAttempt?.passed ?? null, violations, terminated: done.some((x) => x.terminated) };
    });
    const bests = studentRows.map((r) => r.best).filter((b): b is number => b !== null);

    const questionStats = version.questions.map((q, i) => {
      const qa = answers.filter((x) => x.qid === q.qid);
      const answered = qa.filter((x) => x.selectedOptionId);
      const correct = qa.filter((x) => x.isCorrect).length;
      const wrongCounts = new Map<string, number>();
      for (const x of answered) if (!x.isCorrect) wrongCounts.set(x.selectedOptionId!, (wrongCounts.get(x.selectedOptionId!) ?? 0) + 1);
      const topWrong = [...wrongCounts.entries()].sort((x, y) => y[1] - x[1])[0];
      return {
        qid: q.qid,
        number: i + 1,
        question: q.question,
        topic: q.topic,
        correctOptionId: q.correctOptionId,
        responses: qa.length,
        correctRate: qa.length ? (correct / qa.length) * 100 : null,
        commonWrongOption: topWrong ? q.numeric ? { id: '', text: topWrong[0], count: topWrong[1] } : { id: topWrong[0], text: q.options.find((o) => o.id === topWrong[0])?.text, count: topWrong[1] } : null,
      };
    });
    const topicMap = new Map<string, { correct: number; total: number }>();
    for (const x of submitted) for (const t of x.topicStats) {
      const m = topicMap.get(t.topic ?? 'General') ?? { correct: 0, total: 0 };
      m.correct += t.correct ?? 0;
      m.total += t.total ?? 0;
      topicMap.set(t.topic ?? 'General', m);
    }
    ok(res, {
      assignment: { id: a._id.toString(), title: a.title, className: (a.classId as unknown as { name?: string })?.name, startAt: a.startAt, dueAt: a.dueAt, closedAt: a.closedAt, version: version.version, totalMarks: version.totalMarks, questionCount: version.questions.length },
      stats: {
        assigned: a.studentIds.length,
        completed: studentRows.filter((r) => r.status === 'completed').length,
        average: bests.length ? bests.reduce((s, x) => s + x, 0) / bests.length : null,
        highest: bests.length ? Math.max(...bests) : null,
        lowest: bests.length ? Math.min(...bests) : null,
      },
      students: studentRows,
      // Server-timestamped examination events, newest attempts first.
      integrity: attempts
        .filter((x) => (x.violations?.length ?? 0) > 0 || x.terminated)
        .map((x) => ({
          attemptId: x._id.toString(),
          studentId: x.studentId.toString(),
          fullName: students.find((s) => s._id.equals(x.studentId))?.fullName,
          attemptNumber: x.attemptNumber,
          violationCount: x.violationCount ?? 0,
          terminated: Boolean(x.terminated),
          terminationReason: x.terminationReason ?? null,
          events: (x.violations ?? []).map((e) => ({ type: e.type, at: e.at, counted: e.counted !== false, detail: e.detail })),
        })),
      questions: questionStats,
      frequentlyMissed: questionStats.filter((q) => q.correctRate !== null && q.correctRate < 60).sort((x, y) => (x.correctRate ?? 0) - (y.correctRate ?? 0)).slice(0, 5),
      topics: [...topicMap.entries()].map(([name, v]) => ({ name, accuracy: v.total ? (v.correct / v.total) * 100 : 0, correct: v.correct, total: v.total })).sort((x, y) => x.accuracy - y.accuracy),
      history: submitted.slice(0, 100).map((x) => ({ id: x._id.toString(), student: students.find((s) => s._id.equals(x.studentId))?.fullName, attemptNumber: x.attemptNumber, percentage: x.percentage, score: x.score, submittedAt: x.submittedAt, autoSubmitted: x.autoSubmitted })),
    });
  }),
);


/* ------------------------- Problem of the Day & engagement ------------------------- */

async function dailyProblemContext(req: Parameters<typeof tenantOf>[0]) {
  const ctx = tenantOf(req);
  // 404 for another institution's class, 403 for a class the teacher does not teach.
  const klass = await assertTeachesClass(ctx.institutionId, ctx.userId, idParam(req, 'classId'));
  const cfg = await institutionGamification(ctx.institutionId);
  const today = todayFor(cfg.timezone);
  const date = queryOf(req, dailyProblemDateQuerySchema).date ?? today;
  if (!isValidDay(date)) throw badRequest('Invalid date');
  return { ctx, klass, cfg, today, date };
}

const teacherProblemView = (dp: Record<string, any> | null) =>
  dp && {
    id: dp._id.toString(),
    day: dp.day,
    pickedBy: dp.pickedBy === 'auto' ? 'auto' : 'teacher',
    quizVersionId: dp.quizVersionId.toString(),
    qid: dp.qid,
    subjectName: dp.subjectName,
    topic: dp.topic,
    difficulty: dp.difficulty,
    question: dp.question,
    options: dp.options.map((o: { id: string; text: string }) => ({ id: o.id, text: o.text })),
    correctOptionId: dp.correctOptionId,
    explanation: dp.explanation,
  };

teacherRouter.get(
  '/classes/:classId/daily-problem',
  validate(dailyProblemDateQuerySchema.extend({ search: z.string().trim().max(100).optional() }), 'query'),
  ah(async (req, res) => {
    const { ctx, klass, cfg, today, date } = await dailyProblemContext(req);
    if (!cfg.enabled) return ok(res, { enabled: false, day: date, today, problem: null, editable: false, responses: { answered: 0, correct: 0 }, candidates: [] });
    // Today's problem is picked lazily, exactly as for students; future days show only overrides.
    const dp = await dailyProblemFor(ctx.institutionId, klass, date, date === today);
    const [answered, correct, pool] = await Promise.all([
      dp ? DailyProblemResponse.countDocuments({ institutionId: ctx.institutionId, dailyProblemId: dp._id }) : 0,
      dp ? DailyProblemResponse.countDocuments({ institutionId: ctx.institutionId, dailyProblemId: dp._id, isCorrect: true }) : 0,
      date >= today ? candidatePool(ctx.institutionId, klass, date, { search: (req as { validatedQuery?: { search?: string } }).validatedQuery?.search, limit: 100 }) : [],
    ]);
    ok(res, {
      enabled: true,
      day: date,
      today,
      className: klass.name,
      problem: teacherProblemView(dp),
      editable: date >= today && answered === 0,
      responses: { answered, correct },
      candidates: pool.map((c) => ({ quizVersionId: c.versionId.toString(), qid: c.q.qid, question: c.q.question, topic: c.q.topic, difficulty: c.q.difficulty, subjectName: c.subjectName })),
    });
  }),
);

teacherRouter.put(
  '/classes/:classId/daily-problem',
  validate(dailyProblemDateQuerySchema, 'query'),
  validate(dailyProblemOverrideSchema),
  ah(async (req, res) => {
    const { ctx, klass, cfg, today, date } = await dailyProblemContext(req);
    if (!cfg.enabled) throw badRequest('Gamification is turned off for your institution');
    if (date < today) throw badRequest('You can only choose the problem for today or a future day');
    const dp = await overrideDailyProblem(ctx.institutionId, klass, date, { quizVersionId: new Types.ObjectId(req.body.quizVersionId as string), qid: req.body.qid }, ctx.userId);
    await audit(req, { action: 'daily_problem.override', targetType: 'DailyProblem', targetId: dp._id, summary: `Set Problem of the Day for ${klass.name} on ${date}`, metadata: { classId: klass._id.toString(), day: date, quizVersionId: req.body.quizVersionId, qid: req.body.qid } });
    ok(res, { problem: teacherProblemView(dp) });
  }),
);

teacherRouter.get(
  '/classes/:classId/engagement',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const klass = await assertTeachesClass(ctx.institutionId, ctx.userId, idParam(req, 'classId'));
    const data = await classEngagement(ctx.institutionId, klass._id);
    ok(res, { className: klass.name, ...data, rows: data.enabled ? data.rows : [] });
  }),
);

/* --------------------------- Mastery & misconceptions --------------------------- */

/** Topic mastery for one of the teacher's classes: class averages plus each student's weak topics. */
teacherRouter.get(
  '/classes/:classId/mastery',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const klass = await assertTeachesClass(ctx.institutionId, ctx.userId, idParam(req, 'classId'));
    const studentIds = (await Enrollment.find({ institutionId: ctx.institutionId, classId: klass._id }).distinct('studentId')) as Types.ObjectId[];
    const [topics, students, rows] = await Promise.all([
      groupMastery(ctx.institutionId, studentIds),
      User.find({ _id: { $in: studentIds }, institutionId: ctx.institutionId, role: 'student' }).select('fullName').sort({ fullName: 1 }).lean(),
      ConceptMastery.find({ institutionId: ctx.institutionId, studentId: { $in: studentIds } }).lean(),
    ]);
    const { masteryLevel } = await import('../../services/learning');
    ok(res, {
      className: klass.name,
      topics,
      students: students.map((s) => {
        const mine = rows
          .filter((r) => r.studentId.equals(s._id))
          .map((r) => ({ subjectName: r.subjectName, topic: r.topic, mastery: Math.round(r.mastery * 1000) / 10, confidence: Math.round(r.confidence * 100) / 100, answered: r.answered, correct: r.correct, level: masteryLevel(r), lastPractisedAt: r.lastPractisedAt?.toISOString() ?? null }))
          .sort((a, b) => a.mastery - b.mastery);
        return { studentId: s._id.toString(), fullName: s.fullName, assessedTopics: mine.filter((m) => m.level !== 'not_started').length, weakTopics: weakTopicsOf(mine).map((m) => m.topic) };
      }),
    });
  }),
);

/** Most frequently chosen misconceptions across the teacher's assignments, optionally for one class. */
teacherRouter.get(
  '/analytics/misconceptions',
  validate(misconceptionQuerySchema, 'query'),
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const { classId } = queryOf(req, misconceptionQuerySchema);
    if (classId) await assertTeachesClass(ctx.institutionId, ctx.userId, new Types.ObjectId(classId));
    const classIds = classId ? [new Types.ObjectId(classId)] : await teacherClassIds(ctx.institutionId, ctx.userId);
    ok(res, { items: await misconceptions(ctx.institutionId, { teacherId: ctx.userId, classId: { $in: classIds } }) });
  }),
);

/** "What to work on next" for a class, from aggregated numbers only (no student names). */
teacherRouter.get(
  '/classes/:classId/recommendations',
  ah(async (req, res) => {
    const ctx = tenantOf(req);
    const klass = await assertTeachesClass(ctx.institutionId, ctx.userId, idParam(req, 'classId'));
    const rec = await recommendationFor({
      institutionId: ctx.institutionId,
      scope: 'class',
      targetId: klass._id,
      userId: ctx.userId,
      facts: async () => {
        const studentIds = (await Enrollment.find({ institutionId: ctx.institutionId, classId: klass._id }).distinct('studentId')) as Types.ObjectId[];
        const [topics, mis] = await Promise.all([groupMastery(ctx.institutionId, studentIds), misconceptions(ctx.institutionId, { classId: klass._id })]);
        return { students: studentIds.length, topics, misconceptions: mis.map((m) => ({ topic: m.topic, tag: m.tag, count: m.count })) };
      },
    });
    ok(res, rec);
  }),
);
