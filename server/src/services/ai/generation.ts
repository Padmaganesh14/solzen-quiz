import crypto from 'node:crypto';
import type { Types } from 'mongoose';
import { BLOOM_LEVELS, DIFFICULTIES, MAX_QUIZ_PAGES, mixCounts, normalizeMisconceptionTag, OPTION_IDS, questionDetails, questionSchema, type ClassBand, type Difficulty, type DifficultyMix, type GenerationRequest, type QuestionInput } from '@portal/shared';
import { AppError, badRequest, isDuplicateKeyError, notFound, serviceUnavailable, tooMany } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { AIUsageLog, GenerationJob, LearningMaterial, Question, QuizGenerationCache, type QuestionDoc } from '../../models/AI';
import { Institution } from '../../models/Institution';
import { estimateCost, getSettings } from '../settings';
import { approvedFor } from './bank';
import { acquire, complete, fail, heartbeat, waitForEntry } from './cache';
import { generator, notConfiguredMessage, type GenerateParams, type RawQuestion } from './generator';
import { buildCacheKey, normText, planCells, planTopics, PROMPT_VERSION, questionHash, selectSourceText, type TopicPlan } from './normalize';

type Id = Types.ObjectId;
export interface Actor {
  userId: Id;
  institutionId: Id;
}

/* ----------------------------- Validation ----------------------------- */

export interface ValidQuestion extends QuestionInput {
  questionHash: string;
}

/**
 * Normalises raw model output and keeps only questions that pass the shared schema:
 * the requested number of distinct options, exactly one existing correct id, a meaningful
 * explanation, and no duplicates (by normalized hash) within the set or against `existing`.
 */
export function validateQuestions(raw: RawQuestion[], opts: { optionCount: number; difficulty: GenerationRequest['difficulty']; topics: string[]; existing?: Set<string>; classBand?: ClassBand; pages?: number[] }) {
  const seen = new Set(opts.existing ?? []);
  const valid: ValidQuestion[] = [];
  const rejected: string[] = [];
  const fallbackTopic = opts.topics[0] ?? 'General';
  for (const r of raw) {
    if (r.options?.length !== opts.optionCount) {
      rejected.push('wrong number of options');
      continue;
    }
    // Re-letter options A, B, C… in order so ids are always consistent.
    const correctIndex = r.options.findIndex((o) => o.id === r.correctOptionId);
    // Misconception tags are kept on wrong options only; the correct option never carries one.
    const options = r.options.map((o, i) => {
      const tag = i === correctIndex ? undefined : normalizeMisconceptionTag(o.misconceptionTag);
      return { id: OPTION_IDS[i], text: (o.text ?? '').trim(), ...(tag ? { misconceptionTag: tag } : {}) };
    });
    const topic = opts.topics.find((t) => normText(t) === normText(r.topic ?? '')) ?? (r.topic?.trim() || fallbackTopic);
    const parsed = questionSchema.safeParse({
      question: (r.question ?? '').trim(),
      options,
      correctOptionId: correctIndex >= 0 ? OPTION_IDS[correctIndex] : 'Z',
      explanation: (r.explanation ?? '').trim(),
      topic: topic.slice(0, 120),
      difficulty: opts.difficulty === 'Mixed' ? (DIFFICULTIES.find((d) => d === r.difficulty) ?? 'Medium') : opts.difficulty,
      marks: 1,
      // A wrong or missing detail is dropped; it is no reason to lose the question.
      ...questionDetails({
        conceptTag: r.conceptTag?.replace(/\s+/g, ' ').trim().slice(0, 80).trim(),
        bloomLevel: BLOOM_LEVELS.find((b) => b === r.bloomLevel),
        classBand: opts.classBand,
        sourcePage: opts.pages?.find((n) => n === r.sourcePage),
        numeric: r.numeric,
      }),
    });
    if (!parsed.success) {
      rejected.push(parsed.error.issues[0]?.message ?? 'invalid');
      continue;
    }
    const hash = questionHash(parsed.data);
    if (seen.has(hash)) {
      rejected.push('duplicate');
      continue;
    }
    seen.add(hash);
    valid.push({ ...parsed.data, questionHash: hash });
  }
  return { valid, rejected };
}

/** Stores questions in the bank. The unique hash index makes concurrent inserts of the same question converge on one document. */
export async function persistQuestions(questions: ValidQuestion[], scope: 'global' | 'institution', institutionId: Id | null, meta: { subject: string; language: string }) {
  const ids: Id[] = [];
  for (const q of questions) {
    const filter = { scope, institutionId, questionHash: q.questionHash };
    const doc = { ...filter, question: q.question, options: q.options, correctOptionId: q.correctOptionId, explanation: q.explanation, topic: q.topic, difficulty: q.difficulty, ...questionDetails(q), subject: meta.subject, language: meta.language };
    try {
      const saved = await Question.findOneAndUpdate(filter, { $setOnInsert: doc }, { upsert: true, returnDocument: 'after' });
      ids.push(saved._id);
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
      const existing = await Question.findOne(filter).select('_id');
      if (existing) ids.push(existing._id);
    }
  }
  return ids;
}

/* --------------------------- Request preparation --------------------------- */

export interface Prepared {
  request: GenerationRequest;
  scope: 'global' | 'institution';
  institutionId: Id | null;
  cacheKey: string;
  topics: TopicPlan[];
  sourceText?: string;
  /** Pages the source text was taken from. */
  pages?: number[];
  summary: string;
  truncated: boolean;
  /** Questions wanted per difficulty, for a mixed quiz. */
  mix?: DifficultyMix;
  /** Approved bank questions the request already has; the new ones must differ from them. */
  bank?: Array<{ questionHash: string; question: string }>;
}

export async function prepare(asked: GenerationRequest, actor: Actor): Promise<Prepared> {
  const request: GenerationRequest = asked.questionType === 'true_false' ? { ...asked, optionCount: 2 } : asked.questionType === 'numeric' ? { ...asked, optionCount: 1 } : asked;
  const settings = await getSettings();
  const gen = generator();
  let sourceText: string | undefined;
  let sourceHash: string | undefined;
  let pages: number[] | undefined;
  let truncated = false;
  let summary: string;
  if (request.source.method === 'pdf') {
    const material = await LearningMaterial.findOne({ _id: request.source.materialId, institutionId: actor.institutionId, teacherId: actor.userId }).select('+pages title status error pageCount');
    if (!material) throw notFound('Material not found');
    if (material.status !== 'ready') {
      throw badRequest(
        material.status === 'needs_ocr'
          ? 'This PDF has no extractable text (it looks scanned). Run OCR on it from Course materials before generating questions.'
          : material.status === 'failed'
            ? `This material could not be processed${material.error ? `: ${material.error}` : '.'} Retry it from Course materials.`
            : 'This material is still being processed. Try again when its status is Completed.',
      );
    }
    const chosen = request.source.pages?.length ? request.source.pages : undefined;
    if (!chosen && material.pageCount > MAX_QUIZ_PAGES) throw badRequest(`This file has ${material.pageCount} pages. Choose up to ${MAX_QUIZ_PAGES} pages for a quiz.`);
    const stored = new Set(material.pages.map((p) => p.n));
    if (chosen?.some((n) => n <= material.pageCount && !stored.has(n))) throw badRequest('The selected pages have not been read yet. Select them again and wait until they are ready.');
    const sel = selectSourceText(material.pages.map((p) => ({ n: p.n ?? 0, text: p.text ?? '' })), request.source.pages);
    if (sel.chars < 200) throw badRequest('The selected pages contain too little text to generate questions from');
    sourceText = sel.text;
    pages = sel.pages;
    truncated = sel.truncated;
    // Hash the normalized extracted content, never the filename.
    sourceHash = crypto.createHash('sha256').update(normText(sel.text)).digest('hex');
    summary = `${material.title} (${sel.pages.length} page${sel.pages.length === 1 ? '' : 's'})`;
  } else {
    summary = request.source.method === 'topic' ? request.source.topic : request.source.topics.map((t) => t.name).join(', ');
  }
  const topics = planTopics(request.source, request.questionCount);
  // Only plain topic prompts are shareable; private material and teacher instructions stay institution-scoped.
  const shareable = request.source.method !== 'pdf' && !request.instructions && settings.globalCacheEnabled;
  const scope = shareable ? 'global' : 'institution';
  const mix = request.difficulty === 'Mixed' ? mixCounts(request.questionCount) : undefined;
  const cacheKey = buildCacheKey({ request, topics, mix, sourceHash, model: gen.model, temperature: gen.temperature, cacheVersion: settings.cacheVersion });
  return { request, scope, institutionId: scope === 'global' ? null : actor.institutionId, cacheKey, topics, sourceText, pages, summary: `${request.subject}: ${summary}`.slice(0, 200), truncated, mix };
}

/** The mix still needed after some questions are there, for exactly `missing` more. */
function lessOf(mix: DifficultyMix, have: string[], missing: number): DifficultyMix {
  const out = { ...mix };
  let left = missing;
  for (const d of ['Medium', 'Easy', 'Hard'] as const) {
    out[d] = Math.min(left, Math.max(0, mix[d] - have.filter((h) => h === d).length));
    left -= out[d];
  }
  return out;
}

/** What is left for the cache or the AI once the bank questions are taken out of the request. Null: nothing. */
async function shortfall(p: Prepared, bank: QuestionDoc[], actor: Actor): Promise<Prepared | null> {
  if (!bank.length) return p;
  const missing = p.request.questionCount - bank.length;
  if (missing <= 0) return null;
  const topics = p.topics.map((t) => ({ name: t.name, count: t.count - bank.filter((q) => normText(q.topic) === normText(t.name)).length })).filter((t) => t.count > 0);
  // The AI is shown the questions to avoid. If any is private to the school, the new set stays private too.
  const isPrivate = p.scope === 'institution' || bank.some((q) => q.scope === 'institution');
  const request = { ...p.request, questionCount: missing };
  const mix = p.mix && lessOf(p.mix, bank.map((q) => q.difficulty), missing);
  const [settings, gen] = [await getSettings(), generator()];
  return {
    ...p,
    request,
    topics,
    mix,
    scope: isPrivate ? 'institution' : 'global',
    institutionId: isPrivate ? actor.institutionId : null,
    cacheKey: buildCacheKey({ request, topics, mix, model: gen.model, temperature: gen.temperature, cacheVersion: settings.cacheVersion, exclude: bank.map((q) => q.questionHash) }),
    bank: bank.map((q) => ({ questionHash: q.questionHash, question: q.question })),
  };
}

/* ------------------------------ Generation ------------------------------ */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retries after a failed first call (requirements v1.0, Section 8: "retry 3 times"). */
const PROVIDER_RETRIES = 3;

/** Calls the model with bounded retries on transient errors, then tops up once if validation dropped questions. */
async function generateValidated(params: GenerateParams, existing = new Set<string>()) {
  const gen = generator();
  let inputTokens = 0;
  let outputTokens = 0;
  let model = gen.model;
  const call = async (p: GenerateParams) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await gen.generate(p);
        inputTokens += r.inputTokens;
        outputTokens += r.outputTokens;
        model = r.model;
        return r.questions;
      } catch (err) {
        const retryable = err instanceof AppError && err.code === 'AI_RETRYABLE';
        if (!retryable || attempt >= PROVIDER_RETRIES) throw err;
        await sleep(500 * 2 ** attempt + Math.random() * 250);
      }
    }
  };
  const topicNames = params.topics.map((t) => t.name);
  const validate = (raw: RawQuestion[], seen: Set<string>) => validateQuestions(raw, { optionCount: params.optionCount, difficulty: params.difficulty, topics: topicNames.length ? topicNames : [params.subject], existing: seen, classBand: params.classBand, pages: params.pages });

  const first = validate(await call(params), existing);
  const valid = first.valid;
  const target = params.count;
  const warnings: string[] = [];
  if (valid.length < target) {
    const missing = target - valid.length;
    const seen = new Set([...existing, ...valid.map((q) => q.questionHash)]);
    const topUp = validate(await call({ ...params, count: missing, mix: params.mix && lessOf(params.mix, valid.map((q) => q.difficulty), missing), topics: params.topics.length ? [{ name: params.topics[0].name, count: missing }] : [], avoid: [...valid.map((q) => q.question), ...(params.avoid ?? [])].slice(0, 40) }), seen);
    valid.push(...topUp.valid.slice(0, missing));
  }
  if (valid.length > target) valid.length = target;
  if (valid.length < target) warnings.push(`Generated ${valid.length} of ${target} questions; some outputs failed validation and were discarded.`);
  if (!valid.length) throw new AppError(502, 'AI_INVALID', 'The AI output did not contain any valid questions. Try again or adjust the topic.');
  return { questions: valid, warnings, model, inputTokens, outputTokens };
}

async function logUsage(entry: { institutionId: Id; userId: Id; model: string; cacheHit: boolean; status: 'success' | 'failed'; inputTokens?: number; outputTokens?: number; durationMs?: number; questionCount?: number; errorCode?: string; correlationId: string; feature?: string }) {
  const settings = await getSettings();
  await AIUsageLog.create({ ...entry, estimatedCostUsd: estimateCost(settings, entry.model, entry.inputTokens ?? 0, entry.outputTokens ?? 0) }).catch((err) => logger.warn({ err }, 'usage log failed'));
}

/** Question-generation features counted by the quotas (recommendations have their own cap). */
const GENERATION_FEATURES = ['quiz_generation', 'question_regeneration', 'revision_generation'];

/** Enforces per-teacher hourly and per-institution daily limits on billable AI calls. */
async function assertQuota(actor: Actor) {
  const settings = await getSettings();
  const hourAgo = new Date(Date.now() - 3600_000);
  const dayAgo = new Date(Date.now() - 86400_000);
  const [teacherCalls, institutionCalls, inst] = await Promise.all([
    AIUsageLog.countDocuments({ userId: actor.userId, cacheHit: false, feature: { $in: GENERATION_FEATURES }, createdAt: { $gte: hourAgo } }),
    AIUsageLog.countDocuments({ institutionId: actor.institutionId, cacheHit: false, feature: { $in: GENERATION_FEATURES }, createdAt: { $gte: dayAgo } }),
    Institution.findById(actor.institutionId).select('dailyGenerationQuota').lean(),
  ]);
  if (teacherCalls >= settings.teacherHourlyGenerationLimit) throw tooMany('You have reached the hourly limit for AI generation. Try again later.');
  if (institutionCalls >= (inst?.dailyGenerationQuota ?? settings.defaultDailyGenerationQuota)) throw tooMany('Your institution has reached its daily AI generation quota. Cached quizzes are still available.');
}

/* --------------------------------- Jobs --------------------------------- */

const running = new Set<Promise<void>>();
/** Test helper: resolves when all in-flight jobs in this process have finished. */
export async function drainJobs() {
  while (running.size) await Promise.allSettled([...running]);
}

export async function startGeneration(request: GenerationRequest, actor: Actor, opts: { idempotencyKey?: string; correlationId: string }) {
  if (opts.idempotencyKey) {
    const existing = await GenerationJob.findOne({ teacherId: actor.userId, idempotencyKey: opts.idempotencyKey });
    if (existing) return existing;
  }
  const full = await prepare(request, actor);
  const bank = await approvedFor(full.request, planCells(full.topics, request.difficulty, full.mix), actor.institutionId, (await getSettings()).globalCacheEnabled);
  const prepared = await shortfall(full, bank, actor);
  const cached = prepared && (await QuizGenerationCache.findOne({ scope: prepared.scope, institutionId: prepared.institutionId, cacheKey: prepared.cacheKey, status: 'ready' }).select('expiresAt').lean());
  const likelyHit = !prepared || Boolean(cached && (!cached.expiresAt || cached.expiresAt > new Date()));
  // Bank questions and cache hits are free, so quotas and configuration only gate real model calls.
  if (!likelyHit) {
    if (!generator().configured) throw serviceUnavailable(notConfiguredMessage());
    await assertQuota(actor);
  }
  let job;
  try {
    job = await GenerationJob.create({
      institutionId: actor.institutionId,
      teacherId: actor.userId,
      idempotencyKey: opts.idempotencyKey,
      status: 'queued',
      request,
      correlationId: opts.correlationId,
    });
  } catch (err) {
    if (isDuplicateKeyError(err) && opts.idempotencyKey) {
      const existing = await GenerationJob.findOne({ teacherId: actor.userId, idempotencyKey: opts.idempotencyKey });
      if (existing) return existing;
    }
    throw err;
  }
  const p = runJob(job._id, prepared, bank, request.questionCount, actor, opts.correlationId).finally(() => running.delete(p));
  running.add(p);
  return job;
}

/**
 * Cache lookup, generation lock, model call, validation and bank persistence for one prepared
 * request. Shared by teacher generation jobs and student revision top-ups; logs every request
 * to AIUsageLog (hit or miss) under `feature`.
 */
async function resolveQuestionSet(prepared: Prepared, actor: Actor, correlationId: string, feature = 'quiz_generation') {
  const started = Date.now();
  const gen = generator();
  const settings = await getSettings();
  const r = prepared.request;
  const meta = {
    scope: prepared.scope,
    institutionId: prepared.institutionId,
    cacheKey: prepared.cacheKey,
    model: gen.model,
    promptVersion: PROMPT_VERSION,
    cacheVersion: settings.cacheVersion,
    requestSummary: prepared.summary,
    subject: r.subject,
  };
  try {
    for (let round = 0; round < 3; round++) {
      const got = await acquire(meta);
      if (got.kind === 'hit') {
        await logUsage({ institutionId: actor.institutionId, userId: actor.userId, model: got.entry.model ?? gen.model, cacheHit: true, status: 'success', durationMs: Date.now() - started, questionCount: got.entry.questionIds.length, correlationId, feature });
        return { cacheHit: true, cacheId: got.entry._id, questionIds: got.entry.questionIds as Id[], warnings: [] as string[] };
      }
      if (got.kind === 'wait') {
        await waitForEntry(got.entry._id);
        continue; // re-evaluate: ready → hit, failed/expired → take over
      }
      const stop = heartbeat(got.entry._id, got.token);
      try {
        const result = await generateValidated({
          subject: r.subject,
          language: r.language,
          difficulty: r.difficulty,
          mix: prepared.mix,
          optionCount: r.optionCount,
          trueFalse: r.questionType === 'true_false',
          numeric: r.questionType === 'numeric',
          topics: prepared.topics,
          count: r.questionCount,
          sourceText: prepared.sourceText,
          pages: prepared.pages,
          instructions: r.instructions,
          classBand: r.classBand,
          avoid: prepared.bank?.map((q) => q.question).slice(0, 40),
        }, new Set(prepared.bank?.map((q) => q.questionHash)));
        const ids = await persistQuestions(result.questions, prepared.scope, prepared.institutionId, { subject: r.subject, language: r.language });
        await complete(got.entry._id, got.token, ids, settings.cacheTtlDays);
        await logUsage({ institutionId: actor.institutionId, userId: actor.userId, model: result.model, cacheHit: false, status: 'success', inputTokens: result.inputTokens, outputTokens: result.outputTokens, durationMs: Date.now() - started, questionCount: ids.length, correlationId, feature });
        return { cacheHit: false, cacheId: got.entry._id, questionIds: ids, warnings: result.warnings };
      } catch (err) {
        await fail(got.entry._id, got.token, err instanceof AppError ? err.code : 'ERROR');
        throw err;
      } finally {
        stop();
      }
    }
    throw new AppError(503, 'AI_BUSY', 'Generation is taking longer than expected. Please try again.');
  } catch (err) {
    await logUsage({ institutionId: actor.institutionId, userId: actor.userId, model: gen.model, cacheHit: false, status: 'failed', durationMs: Date.now() - started, errorCode: err instanceof AppError ? err.code : 'ERROR', correlationId, feature });
    throw err;
  }
}

async function runJob(jobId: Id, prepared: Prepared | null, bank: QuestionDoc[], wanted: number, actor: Actor, correlationId: string) {
  await GenerationJob.updateOne({ _id: jobId }, { status: 'running' });
  const bankIds = bank.map((q) => q._id);
  const succeed = (set: { cacheHit: boolean; cacheId?: Id; questionIds: Id[]; warnings: string[] }) =>
    GenerationJob.updateOne({ _id: jobId }, { status: 'succeeded', cacheHit: set.cacheHit, cacheId: set.cacheId, bankCount: bankIds.length, questionIds: [...bankIds, ...set.questionIds], warnings: set.warnings, finishedAt: new Date() });
  try {
    if (!prepared) {
      await logUsage({ institutionId: actor.institutionId, userId: actor.userId, model: generator().model, cacheHit: true, status: 'success', questionCount: bankIds.length, correlationId, feature: 'quiz_generation' });
      await succeed({ cacheHit: true, questionIds: [], warnings: [] });
      return;
    }
    const set = await resolveQuestionSet(prepared, actor, correlationId);
    await succeed({ ...set, warnings: [...set.warnings, ...(prepared.truncated ? ['Long material was sampled to fit the generation budget.'] : [])] });
  } catch (err) {
    const message = err instanceof AppError ? err.message : 'Question generation failed unexpectedly';
    if (!(err instanceof AppError)) logger.error({ err, correlationId }, 'generation job failed');
    // The approved questions are still useful without the new ones.
    if (bankIds.length) await succeed({ cacheHit: false, questionIds: [], warnings: [`Only ${bankIds.length} of ${wanted} questions are ready, from the question bank. New ones could not be written: ${message}`] });
    else await GenerationJob.updateOne({ _id: jobId }, { status: 'failed', error: message, finishedAt: new Date() });
  }
}

/**
 * Synchronous variant for server-initiated top-ups (revision from mistakes). Same cache key,
 * lock, quotas and usage log as teacher generation. Quotas gate only likely cache misses.
 */
export async function generateQuestionSetNow(request: GenerationRequest, actor: Actor, correlationId: string, feature: string) {
  const prepared = await prepare(request, actor);
  const cached = await QuizGenerationCache.findOne({ scope: prepared.scope, institutionId: prepared.institutionId, cacheKey: prepared.cacheKey, status: 'ready' }).select('expiresAt').lean();
  const likelyHit = Boolean(cached && (!cached.expiresAt || cached.expiresAt > new Date()));
  if (!likelyHit) {
    if (!generator().configured) throw serviceUnavailable('AI question generation is not configured.');
    await assertQuota(actor);
  }
  return resolveQuestionSet(prepared, actor, correlationId, feature);
}

/** Marks jobs orphaned by a server restart as failed so clients stop polling. */
export async function sweepStaleJobs() {
  const cutoff = new Date(Date.now() - 10 * 60_000);
  await GenerationJob.updateMany({ status: { $in: ['queued', 'running'] }, updatedAt: { $lt: cutoff } }, { status: 'failed', error: 'Generation was interrupted. Please try again.', finishedAt: new Date() });
}

/** Generates one replacement question (not cached: the teacher explicitly wants something new). */
export async function regenerateOne(
  actor: Actor,
  input: { subject: string; language: string; difficulty: Difficulty; optionCount: number; topic: string; existingHashes: string[]; avoid: string[]; request?: GenerationRequest; classBand?: ClassBand; trueFalse?: boolean; numeric?: boolean },
  correlationId: string,
) {
  if (!generator().configured) throw serviceUnavailable('AI question generation is not configured.');
  await assertQuota(actor);
  const started = Date.now();
  let sourceText: string | undefined;
  let pages: number[] | undefined;
  let scope: 'global' | 'institution' = 'institution';
  if (input.request) {
    const prepared = await prepare(input.request, actor);
    sourceText = prepared.sourceText;
    pages = prepared.pages;
    scope = prepared.scope;
  }
  try {
    const result = await generateValidated(
      { subject: input.subject, language: input.language, difficulty: input.difficulty, optionCount: input.optionCount, trueFalse: input.trueFalse, numeric: input.numeric, topics: [{ name: input.topic, count: 1 }], count: 1, sourceText, pages, classBand: input.classBand, avoid: input.avoid.slice(0, 40) },
      new Set(input.existingHashes),
    );
    const [id] = await persistQuestions(result.questions, scope, scope === 'global' ? null : actor.institutionId, { subject: input.subject, language: input.language });
    await logUsage({ institutionId: actor.institutionId, userId: actor.userId, model: result.model, cacheHit: false, status: 'success', inputTokens: result.inputTokens, outputTokens: result.outputTokens, durationMs: Date.now() - started, questionCount: 1, correlationId, feature: 'question_regeneration' });
    return { question: result.questions[0], questionId: id };
  } catch (err) {
    await logUsage({ institutionId: actor.institutionId, userId: actor.userId, model: generator().model, cacheHit: false, status: 'failed', durationMs: Date.now() - started, errorCode: err instanceof AppError ? err.code : 'ERROR', correlationId, feature: 'question_regeneration' });
    throw err;
  }
}
