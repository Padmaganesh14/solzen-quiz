/**
 * "Check answer" (requirements v1.0, Section 3). AI-written questions are solved by a separate AI
 * call. When the solution differs from the key, or the check could not be done, publishing is blocked
 * until the teacher corrects the question or confirms the answer. Questions a teacher wrote by hand
 * are not checked.
 *
 * Checks start in the background when a quiz is saved, so publishing rarely has to wait.
 */
import crypto from 'node:crypto';
import type { Types } from 'mongoose';
import { checkNumeric, readNumericAnswer, type AnswerCheckStatus, type AnswerCheckView, type NumericSpec } from '@portal/shared';
import { sha256 } from '../../lib/crypto';
import { AppError, isDuplicateKeyError } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { AIUsageLog, AnswerCheck, type AnswerCheckDoc } from '../../models';
import { estimateCost, getSettings } from '../settings';
import { fingerprintText, questionFingerprint } from './fingerprint';
import { generator } from './generator';
import { SOLVER_VERSION, type SolveParams, type SolveResult } from './solver';

export interface CheckableQuestion {
  qid: string;
  question: string;
  options: Array<{ id: string; text: string }>;
  correctOptionId: string;
  numeric?: NumericSpec | null;
  /** Set on AI-written and question-bank questions. */
  sourceQuestionId?: unknown;
  /** Fingerprint of the exact question and answer the teacher confirmed. */
  answerConfirmedFor?: string | null;
}
interface Ctx {
  institutionId: Types.ObjectId;
  userId: Types.ObjectId;
}

const BATCH = 10;
/** The first call plus 3 retries (Section 8: "retry 3 times"). */
const PROVIDER_ATTEMPTS = 1 + 3;
/** Longer than one batch with every retry, so only a crashed owner is taken over. */
const LOCK_MS = 10 * 60_000;
/** How long publishing waits for checks that are still running. */
let publishWaitMs = 25_000;
let backoffMs = 1000;
/** Test hook. */
export function setAnswerCheckTiming(t: { publishWaitMs?: number; backoffMs?: number }) {
  publishWaitMs = t.publishWaitMs ?? publishWaitMs;
  backoffMs = t.backoffMs ?? backoffMs;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Identity of a question without its answer. The only option of a numeric question is its answer, so the unit is used instead. */
export const solveKey = (q: Pick<CheckableQuestion, 'question' | 'options' | 'numeric'>) =>
  sha256(JSON.stringify({ v: SOLVER_VERSION, stem: fingerprintText(q.question), ...(q.numeric ? { numeric: true, unit: q.numeric.unit ?? '' } : { options: q.options.map((o) => fingerprintText(o.text)).sort() }) }));

const isConfirmed = (q: CheckableQuestion) => Boolean(q.answerConfirmedFor) && q.answerConfirmedFor === questionFingerprint(q);
const needsCheck = (q: CheckableQuestion) => Boolean(q.sourceQuestionId) && !isConfirmed(q);

/* --------------------------------- Running --------------------------------- */

const running = new Set<Promise<unknown>>();
/** Test helper: resolves when every answer check in this process has finished. */
export async function drainAnswerChecks() {
  while (running.size) await Promise.allSettled([...running]);
}

/** Solves every question that has no stored solution yet, in the background. Never throws. */
export function queueAnswerChecks(subject: string, questions: CheckableQuestion[], ctx: Ctx): Promise<unknown> {
  if (!generator().configured) return Promise.resolve();
  const job: Promise<unknown> = runChecks(subject, questions.filter(needsCheck), ctx)
    .catch((err) => logger.error({ err }, 'answer check failed'))
    .finally(() => running.delete(job));
  running.add(job);
  return job;
}

async function claim(key: string, token: string) {
  const now = new Date();
  const lock = { status: 'checking' as const, lockOwner: token, lockExpiresAt: new Date(now.getTime() + LOCK_MS) };
  try {
    await AnswerCheck.create({ key, ...lock });
    return true;
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
  }
  const taken = await AnswerCheck.updateOne({ key, $or: [{ status: 'failed' }, { status: 'checking', lockExpiresAt: { $lte: now } }] }, { $set: lock });
  return taken.modifiedCount > 0;
}

async function runChecks(subject: string, questions: CheckableQuestion[], ctx: Ctx) {
  const unique = [...new Map(questions.map((q) => [solveKey(q), q] as const))];
  // Numbers and options are asked for differently, so they never share a request.
  await runBatches(subject, unique.filter(([, q]) => !q.numeric), ctx);
  await runBatches(subject, unique.filter(([, q]) => q.numeric), ctx);
}

async function runBatches(subject: string, unique: Array<readonly [string, CheckableQuestion]>, ctx: Ctx) {
  for (let i = 0; i < unique.length; i += BATCH) {
    // Each batch is claimed just before it is solved, so its lock never ages while it waits.
    const token = crypto.randomUUID();
    const mine: Array<readonly [string, CheckableQuestion]> = [];
    for (const entry of unique.slice(i, i + BATCH)) if (await claim(entry[0], token)) mine.push(entry);
    if (mine.length) await solveBatch(subject, mine, token, ctx);
  }
}

async function solveBatch(subject: string, batch: Array<readonly [string, CheckableQuestion]>, token: string, ctx: Ctx) {
  const release = { lockOwner: null, lockExpiresAt: null };
  try {
    // Only the stem and options are passed on: the solver must not see the key.
    const numeric = Boolean(batch[0][1].numeric);
    const res = await callSolver({ subject, ...(numeric ? { numeric } : {}), questions: batch.map(([, q]) => (q.numeric ? { question: q.question, options: [], unit: q.numeric.unit ?? undefined } : { question: q.question, options: q.options.map((o) => ({ id: o.id, text: o.text })) })) }, ctx);
    const byNumber = new Map(res.answers.map((a) => [a.number, numeric ? a.value : a.optionId]));
    for (const [i, [key, q]] of batch.entries()) {
      const optionId = byNumber.get(i + 1);
      const solved = q.numeric ? (optionId && readNumericAnswer(optionId) ? optionId.trim() : null) : q.options.find((o) => o.id === optionId)?.text;
      // A skipped question was not checked; an unknown option or NONE means no single right option was found.
      const result = optionId === undefined ? { status: 'failed' } : { status: 'solved', answer: solved ? (q.numeric ? solved : fingerprintText(solved)) : null, model: res.model };
      await AnswerCheck.updateOne({ key, lockOwner: token }, { $set: { ...release, ...result } });
    }
  } catch (err) {
    await AnswerCheck.updateMany({ key: { $in: batch.map(([key]) => key) }, lockOwner: token }, { $set: { ...release, status: 'failed' } });
    if (!(err instanceof AppError)) throw err;
  }
}

async function callSolver(params: SolveParams, ctx: Ctx): Promise<SolveResult> {
  const gen = generator();
  for (let attempt = 1; ; attempt++) {
    const started = Date.now();
    try {
      const res = await gen.solve(params);
      await logUsage(ctx, { status: 'success', model: res.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens, durationMs: Date.now() - started, questionCount: params.questions.length });
      return res;
    } catch (err) {
      const code = err instanceof AppError ? err.code : 'ERROR';
      await logUsage(ctx, { status: 'failed', model: gen.model, durationMs: Date.now() - started, questionCount: params.questions.length, errorCode: code });
      if (code !== 'AI_RETRYABLE' || attempt >= PROVIDER_ATTEMPTS) throw err;
      await sleep(backoffMs * attempt);
    }
  }
}

async function logUsage(ctx: Ctx, entry: { status: 'success' | 'failed'; model: string; inputTokens?: number; outputTokens?: number; durationMs: number; questionCount: number; errorCode?: string }) {
  try {
    const settings = await getSettings();
    await AIUsageLog.create({ institutionId: ctx.institutionId, userId: ctx.userId, feature: 'answer_check', cacheHit: false, ...entry, estimatedCostUsd: estimateCost(settings, entry.model, entry.inputTokens ?? 0, entry.outputTokens ?? 0) });
  } catch (err) {
    logger.warn({ err }, 'usage log failed');
  }
}

/* --------------------------------- Reading --------------------------------- */

function viewOf(q: CheckableQuestion, row: Pick<AnswerCheckDoc, 'status' | 'answer' | 'lockExpiresAt'> | undefined): AnswerCheckView {
  const view = (status: AnswerCheckStatus, solvedOptionId?: string | null): AnswerCheckView => ({ qid: q.qid, status, ...(solvedOptionId !== undefined ? { solvedOptionId } : {}) });
  if (isConfirmed(q)) return view('confirmed');
  if (!q.sourceQuestionId) return view('not_needed');
  if (!row) return view('unchecked');
  if (row.status === 'failed') return view('failed');
  if (row.status === 'checking') return view(row.lockExpiresAt && row.lockExpiresAt > new Date() ? 'checking' : 'unchecked');
  // Compared like a student's answer, so a tolerance the teacher set counts here too. Fields are named because `numeric` can be a Mongoose sub-document, which does not spread.
  if (q.numeric) return row.answer && checkNumeric({ answer: q.numeric.answer, tolerance: q.numeric.tolerance, unit: q.numeric.unit }, row.answer).isCorrect ? view('agrees') : { ...view('differs'), solvedValue: row.answer ?? null };
  const solved = row.answer ? q.options.find((o) => fingerprintText(o.text) === row.answer) : undefined;
  return solved?.id === q.correctOptionId ? view('agrees') : view('differs', solved?.id ?? null);
}

/** The state of every question's answer check. Read-only: never calls the AI. */
export async function answerChecksFor(questions: CheckableQuestion[]): Promise<AnswerCheckView[]> {
  const keys = new Map(questions.map((q) => [q.qid, solveKey(q)]));
  const rows = await AnswerCheck.find({ key: { $in: [...keys.values()] } }).lean();
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return questions.map((q) => viewOf(q, byKey.get(keys.get(q.qid)!)));
}

const PASSES = new Set<AnswerCheckStatus>(['agrees', 'confirmed', 'not_needed']);

/** Runs any missing checks, waits a limited time for them, and returns the questions that still block publishing. */
export async function blockingAnswerChecks(subject: string, questions: CheckableQuestion[], ctx: Ctx) {
  const deadline = Date.now() + publishWaitMs;
  let checks = await answerChecksFor(questions);
  if (checks.some((c) => c.status === 'unchecked' || c.status === 'failed')) {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([queueAnswerChecks(subject, questions, ctx), new Promise((r) => (timer = setTimeout(r, publishWaitMs)))]);
    clearTimeout(timer);
    checks = await answerChecksFor(questions);
  }
  // Another request or server may be solving them.
  while (checks.some((c) => c.status === 'checking') && Date.now() < deadline) {
    await sleep(Math.min(500, Math.max(1, deadline - Date.now())));
    checks = await answerChecksFor(questions);
  }
  return checks.flatMap((c, i) => (PASSES.has(c.status) ? [] : [{ ...c, number: i + 1 }]));
}

export function blockedMessage(blocked: Array<{ number: number; status: AnswerCheckStatus }>) {
  const list = (items: typeof blocked) => `question${items.length === 1 ? '' : 's'} ${items.map((b) => b.number).join(', ')}`;
  const differs = blocked.filter((b) => b.status === 'differs');
  const checking = blocked.filter((b) => b.status === 'checking');
  const rest = blocked.filter((b) => b.status !== 'differs' && b.status !== 'checking');
  return [
    differs.length ? `Check the answer to ${list(differs)}: correct it or confirm it.` : '',
    checking.length ? `We are still checking the answer to ${list(checking)}. Try again in a minute.` : '',
    rest.length ? `We couldn’t check the answer to ${list(rest)}. Check it yourself and confirm it.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}
