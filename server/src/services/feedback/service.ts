/**
 * Feedback generation and storage (requirements v1.0, Sections 5 and 8).
 *
 * When a quiz is assigned to a class, every question gets its feedback generated once per class
 * band and language, validated, and stored in FeedbackContent. Students' submits and result
 * pages only read this store; nothing a student does ever calls the AI.
 *
 * Duplicate calls are prevented by the unique cache key: the first builder inserts a
 * `generating` row and owns the call; concurrent builders see the row and skip. Expired locks
 * and failed rows are taken over atomically. Phase 2 moves the lock to Redis.
 */
import crypto from 'node:crypto';
import type { Types } from 'mongoose';
import { CONTENT_LANGUAGES, DEFAULT_CLASS_BAND, classBandOf, type ClassBand, type ContentLanguage } from '@portal/shared';
import { sha256 } from '../../lib/crypto';
import { AppError, isDuplicateKeyError } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { AIUsageLog, FeedbackContent, QuizAssignment, QuizVersion, SchoolFeedback } from '../../models';
import { questionFingerprint } from '../ai/fingerprint';
import { generator } from '../ai/generator';
import { estimateCost, getSettings } from '../settings';
import { FEEDBACK_PROMPT_VERSION, FEEDBACK_VARIANT, type FeedbackOutput, type FeedbackParams } from './prompt';
import { validateFeedback, type FeedbackPayload } from './validate';

type Id = Types.ObjectId;

/** Renewed before every provider call, so only an owner that has crashed is ever taken over. */
export const FEEDBACK_LOCK_MS = 10 * 60_000;
/** The first call plus 3 retries (Section 8: "retry 3 times"). */
export const PROVIDER_ATTEMPTS = 1 + 3;
/** Sweeper back-off after a failed build round: 5 min, 10 min, 20 min … capped at 6 h. Retries never stop. */
const retryDelayMs = (failures: number) => Math.min(6 * 3600_000, 5 * 60_000 * 2 ** Math.max(0, failures - 1));
/** Concurrent AI calls per build. */
const BUILD_CONCURRENCY = 3;

let backoffMs = [1000, 3000, 9000];
/** Test hook: delays between provider attempts. */
export function setProviderBackoff(ms: number[]) {
  backoffMs = ms;
}

export interface VersionQuestion {
  qid: string;
  question: string;
  options: Array<{ id: string; text: string; misconceptionTag?: string | null }>;
  correctOptionId: string;
  topic: string;
}

export const feedbackKey = (fingerprint: string, band: ClassBand, language: ContentLanguage) => sha256([fingerprint, band, language, FEEDBACK_VARIANT, FEEDBACK_PROMPT_VERSION].join('|'));
export const keyForQuestion = (q: VersionQuestion, band: ClassBand, language: ContentLanguage) => feedbackKey(questionFingerprint(q), band, language);

/** The band of a class from its grade level, else its name ("Grade 9 – A"), else the default. */
export function bandForClass(klass: { gradeLevel?: string | null; name?: string | null }): ClassBand {
  return classBandOf(klass.gradeLevel) ?? classBandOf(klass.name) ?? DEFAULT_CLASS_BAND;
}

/* ------------------------------- Background jobs ------------------------------- */

const running = new Set<Promise<unknown>>();
/** Test helper: resolves when every feedback job in this process has finished. */
export async function drainFeedbackJobs() {
  while (running.size) await Promise.allSettled([...running]);
}
function track<T>(p: Promise<T>) {
  const tracked = p.catch((err) => logger.error({ err }, 'feedback job failed')).finally(() => running.delete(tracked));
  running.add(tracked);
  return tracked;
}

interface BuildCtx {
  institutionId: Id;
  teacherId?: Id | null;
  subject: string;
  /** Resuming after a restart: nobody asked for this content again, so it is not a cache hit, and retry back-off still applies. */
  resume?: boolean;
}

/** Starts building feedback for a published version in the background. Never throws. */
export function queueFeedbackBuild(versionId: Id, band: ClassBand, ctx: { institutionId: Id; teacherId?: Id | null }) {
  return track(buildFeedbackForVersion(versionId, band, ctx));
}

export interface BuildSummary {
  ready: number;
  generated: number;
  pending: number;
  needsReview: number;
  disputed: number;
  failed: number;
}

/** Builds (or reuses) feedback for every question of a version, in English and Tamil, for one band. */
export async function buildFeedbackForVersion(versionId: Id, band: ClassBand, ctx: Omit<BuildCtx, 'subject'>): Promise<BuildSummary> {
  const v = await QuizVersion.findById(versionId).lean();
  const summary: BuildSummary = { ready: 0, generated: 0, pending: 0, needsReview: 0, disputed: 0, failed: 0 };
  if (!v) return summary;
  const tasks = v.questions.flatMap((q) => CONTENT_LANGUAGES.map((lang) => () => ensureFeedback(q as VersionQuestion, band, lang, { ...ctx, subject: v.subjectName })));
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const r = await tasks[next++]();
      if (r.generated) summary.generated++;
      if (r.status === 'ready') summary.ready++;
      else if (r.status === 'generating') summary.pending++;
      else if (r.status === 'needs_review') summary.needsReview++;
      else if (r.status === 'disputed') summary.disputed++;
      else summary.failed++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(BUILD_CONCURRENCY, tasks.length) }, worker));
  return summary;
}

type Ensure = { status: 'ready' | 'generating' | 'needs_review' | 'disputed' | 'failed'; generated: boolean };

/** Returns stored feedback for one key, generating it if this caller wins the lock. */
export async function ensureFeedback(q: VersionQuestion, band: ClassBand, language: ContentLanguage, ctx: BuildCtx): Promise<Ensure> {
  const fingerprint = questionFingerprint(q);
  const cacheKey = feedbackKey(fingerprint, band, language);
  const claim = await claimKey(cacheKey, {
    fingerprint,
    band,
    language,
    variant: FEEDBACK_VARIANT,
    promptVersion: FEEDBACK_PROMPT_VERSION,
    question: { subject: ctx.subject, topic: q.topic, text: q.question, options: q.options.map((o) => ({ id: o.id, text: o.text, wrongIdea: o.misconceptionTag ?? undefined })), correctOptionId: q.correctOptionId },
    firstInstitutionId: ctx.institutionId,
  }, ctx.resume);
  if (claim.kind === 'existing') {
    if (claim.status === 'ready' && !ctx.resume) await logUsage(ctx, { cacheHit: true, status: 'success', model: generator().model });
    return { status: claim.status, generated: false };
  }
  return { status: await generateInto(claim.id, claim.token, ctx), generated: true };
}

type Claim = { kind: 'owner'; id: Id; token: string } | { kind: 'existing'; status: Ensure['status'] };

async function claimKey(cacheKey: string, meta: Record<string, unknown>, respectBackoff = false): Promise<Claim> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const now = new Date();
    const token = crypto.randomUUID();
    const lock = { status: 'generating' as const, lockOwner: token, lockExpiresAt: new Date(now.getTime() + FEEDBACK_LOCK_MS) };
    try {
      const doc = await FeedbackContent.create({ cacheKey, ...meta, ...lock });
      return { kind: 'owner', id: doc._id, token };
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
    }
    // Failed rows and abandoned locks are taken over atomically; teacher-written content never is.
    const taken = await FeedbackContent.findOneAndUpdate(
      { cacheKey, source: 'ai', $or: [{ status: 'failed', ...(respectBackoff ? { nextRetryAt: { $lte: now } } : {}) }, { status: 'generating', lockExpiresAt: { $lte: now } }] },
      { $set: lock },
      { returnDocument: 'after' },
    ).lean();
    if (taken) return { kind: 'owner', id: taken._id, token };
    const existing = await FeedbackContent.findOne({ cacheKey }).select('status source').lean();
    if (existing) return { kind: 'existing', status: existing.source === 'teacher' ? 'ready' : (existing.status as Ensure['status']) };
  }
  throw new Error('Could not claim feedback cache entry');
}

/** The row was taken over by another builder; this one stops without calling the AI again. */
class LockLostError extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One provider call with up to PROVIDER_ATTEMPTS tries on retryable errors. Every try is logged. */
async function callProvider(params: FeedbackParams, ctx: BuildCtx, counter: { calls: number }, renewLock: () => Promise<void>) {
  const gen = generator();
  let lastErr: unknown;
  for (let i = 0; i < PROVIDER_ATTEMPTS; i++) {
    await renewLock();
    const started = Date.now();
    counter.calls++;
    try {
      const res = await gen.feedback(params);
      await logUsage(ctx, { cacheHit: false, status: 'success', model: res.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens, durationMs: Date.now() - started });
      return res;
    } catch (err) {
      lastErr = err;
      await logUsage(ctx, { cacheHit: false, status: 'failed', model: gen.model, durationMs: Date.now() - started, errorCode: err instanceof AppError ? err.code : 'ERROR' });
      const retryable = err instanceof AppError ? err.code === 'AI_RETRYABLE' : true;
      if (!retryable || i === PROVIDER_ATTEMPTS - 1) break;
      await sleep(backoffMs[Math.min(i, backoffMs.length - 1)] ?? 0);
    }
  }
  throw lastErr;
}

/**
 * Generates content for a claimed row. The class-band checks failing means one regeneration with
 * the problems listed; failing again sends it to the teacher (`needs_review`). Writes only while
 * this caller still owns the lock.
 */
async function generateInto(id: Id, token: string, ctx: BuildCtx): Promise<Ensure['status']> {
  const row = (await FeedbackContent.findById(id).lean())!;
  const q = row.question!;
  const snapshot = { text: q.text!, options: q.options.map((o) => ({ id: o.id!, text: o.text! })), correctOptionId: q.correctOptionId! };
  const base: FeedbackParams = {
    subject: q.subject ?? ctx.subject,
    topic: q.topic ?? '',
    question: q.text!,
    options: q.options.map((o) => ({ id: o.id!, text: o.text!, wrongIdea: o.wrongIdea })),
    correctOptionId: q.correctOptionId!,
    band: row.band as ClassBand,
    language: row.language as ContentLanguage,
  };
  const owned = { _id: id, lockOwner: token };
  const counter = { calls: 0 };
  const renewLock = async () => {
    const r = await FeedbackContent.updateOne(owned, { $set: { lockExpiresAt: new Date(Date.now() + FEEDBACK_LOCK_MS) } });
    if (!r.matchedCount) throw new LockLostError();
  };
  let tokens = { input: 0, output: 0 };
  let model = generator().model;
  try {
    let issues: string[] = [];
    let last: FeedbackOutput | null = null;
    for (let round = 0; round < 2; round++) {
      const res = await callProvider(round === 0 ? base : { ...base, retryIssues: issues }, ctx, counter, renewLock);
      tokens = { input: tokens.input + res.inputTokens, output: tokens.output + res.outputTokens };
      model = res.model;
      last = res.output;
      const check = validateFeedback(res.output, snapshot, base.band, base.language);
      if (check.issues.length) {
        issues = check.issues;
        continue; // regenerate once
      }
      const correct = snapshot.options.find((o) => o.id === snapshot.correctOptionId)?.text ?? '';
      const status = check.disputed ? 'disputed' : 'ready';
      await FeedbackContent.updateOne(owned, {
        $set: { status, content: check.payload, draft: null, issues: check.disputed ? [`The AI's own solution ("${res.output.solvedAnswerText.slice(0, 120)}") differs from the answer key ("${correct.slice(0, 120)}")`] : [], model, readyAt: status === 'ready' ? new Date() : null, lockOwner: null, lockExpiresAt: null, nextRetryAt: null },
        $inc: { calls: counter.calls, inputTokens: tokens.input, outputTokens: tokens.output },
      });
      return status;
    }
    await FeedbackContent.updateOne(owned, {
      $set: { status: 'needs_review', content: null, draft: last, issues, model, lockOwner: null, lockExpiresAt: null, nextRetryAt: null },
      $inc: { calls: counter.calls, inputTokens: tokens.input, outputTokens: tokens.output },
    });
    logger.warn({ feedbackId: id.toString(), issues }, 'feedback failed class-band checks twice; held for teacher review');
    return 'needs_review';
  } catch (err) {
    if (err instanceof LockLostError) return 'generating'; // another builder owns the row now
    const failures = (row.failures ?? 0) + 1;
    await FeedbackContent.updateOne(owned, {
      $set: { status: 'failed', failures, issues: [err instanceof AppError ? `${err.code}: ${err.message}` : 'Unexpected error'], lockOwner: null, lockExpiresAt: null, nextRetryAt: new Date(Date.now() + retryDelayMs(failures)), model },
      $inc: { calls: counter.calls, inputTokens: tokens.input, outputTokens: tokens.output },
    });
    if (!(err instanceof AppError)) logger.error({ err, feedbackId: id.toString() }, 'feedback generation failed');
    return 'failed';
  }
}

/**
 * Retries failed rows whose back-off has passed and takes over abandoned locks (Section 8: "keep
 * retrying"). Run periodically by the server. Returns how many rows it processed.
 */
let sweeping = false;
export async function retryFeedback(limit = 20, now = new Date()) {
  // One sweep at a time per process: a slow round must not stack AI calls on the next tick.
  if (sweeping) return 0;
  sweeping = true;
  try {
    return await sweepOnce(limit, now);
  } finally {
    sweeping = false;
  }
}

async function sweepOnce(limit: number, now: Date) {
  const due = await FeedbackContent.find({
    source: 'ai',
    $or: [{ status: 'failed', nextRetryAt: { $lte: now } }, { status: 'generating', lockExpiresAt: { $lte: now } }],
  })
    .select('cacheKey firstInstitutionId question')
    .limit(limit)
    .lean();
  let processed = 0;
  for (const row of due) {
    const token = crypto.randomUUID();
    const taken = await FeedbackContent.findOneAndUpdate(
      { _id: row._id, source: 'ai', $or: [{ status: 'failed' }, { status: 'generating', lockExpiresAt: { $lte: new Date() } }] },
      { $set: { status: 'generating', lockOwner: token, lockExpiresAt: new Date(Date.now() + FEEDBACK_LOCK_MS) } },
    ).lean();
    if (!taken) continue;
    await generateInto(row._id, token, { institutionId: row.firstInstitutionId as Id, subject: row.question?.subject ?? '' });
    processed++;
  }
  return processed;
}

/** After a restart: finishes feedback for open assignments that were created with a class band. */
export async function ensureFeedbackForOpenAssignments(limit = 200) {
  const open = await QuizAssignment.find({ classBand: { $ne: null }, closedAt: null, dueAt: { $gt: new Date() } })
    .sort({ createdAt: -1 })
    .limit(limit)
    .select('quizVersionId classBand institutionId teacherId')
    .lean();
  const builds = new Map(open.map((a) => [`${a.quizVersionId}|${a.classBand}`, a]));
  // One quiz at a time: a restart must not start hundreds of AI calls at once.
  void track(
    (async () => {
      for (const a of builds.values()) await buildFeedbackForVersion(a.quizVersionId, a.classBand as ClassBand, { institutionId: a.institutionId, teacherId: a.teacherId, resume: true });
    })(),
  );
  return builds.size;
}

/* ---------------------------------- Reading ---------------------------------- */

/** Section 8: "3 reports on an explanation hide it until a teacher fixes it". Counted per school. */
export const REPORTS_TO_HIDE = 3;
export const isHidden = (own: { reporterIds?: unknown[] | null } | null | undefined) => (own?.reporterIds?.length ?? 0) >= REPORTS_TO_HIDE;

export interface StoredFeedback {
  status: string;
  source: string;
  content: FeedbackPayload | null;
  /** Reported by enough students of this school; not shown until a teacher corrects or keeps it. */
  hidden: boolean;
  reporterIds: Id[];
}

/**
 * Stored feedback for each question (by qid) of a version, for one school, band and language. The
 * school's own version replaces the shared one. Read-only: never generates.
 */
export async function loadFeedback(institutionId: Id, questions: VersionQuestion[], band: ClassBand, language: ContentLanguage) {
  const keys = new Map(questions.map((q) => [q.qid, keyForQuestion(q, band, language)]));
  const cacheKey = { $in: [...keys.values()] };
  const [docs, own] = await Promise.all([FeedbackContent.find({ cacheKey }).select('cacheKey status source content').lean(), SchoolFeedback.find({ institutionId, cacheKey }).lean()]);
  const byKey = new Map(docs.map((d) => [d.cacheKey, d]));
  const ownByKey = new Map(own.map((d) => [d.cacheKey, d]));
  const out = new Map<string, StoredFeedback>();
  for (const [qid, key] of keys) {
    const d = byKey.get(key);
    const o = ownByKey.get(key);
    const school = (o?.content as FeedbackPayload | null | undefined) ?? null;
    if (!d && !school) continue;
    out.set(qid, {
      status: d?.status ?? 'ready',
      source: school ? 'teacher' : (d?.source ?? 'ai'),
      content: school ?? (d?.content as FeedbackPayload | null | undefined) ?? null,
      hidden: isHidden(o),
      reporterIds: (o?.reporterIds ?? []) as Id[],
    });
  }
  return out;
}

/** Content that may be shown to students: validated AI content, or content written by a teacher, unless it is hidden. */
export const servable = (f: StoredFeedback | undefined): FeedbackPayload | null => (f && !f.hidden && f.content && (f.status === 'ready' || f.source === 'teacher') ? f.content : null);

/* ----------------------------------- Usage ----------------------------------- */

async function logUsage(ctx: BuildCtx, entry: { cacheHit: boolean; status: 'success' | 'failed'; model: string; inputTokens?: number; outputTokens?: number; durationMs?: number; errorCode?: string }) {
  const settings = await getSettings();
  await AIUsageLog.create({
    institutionId: ctx.institutionId,
    userId: ctx.teacherId ?? undefined,
    feature: 'feedback_generation',
    ...entry,
    estimatedCostUsd: estimateCost(settings, entry.model, entry.inputTokens ?? 0, entry.outputTokens ?? 0),
  }).catch((err) => logger.warn({ err }, 'usage log failed'));
}
