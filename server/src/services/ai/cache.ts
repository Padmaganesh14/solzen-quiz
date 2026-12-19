import crypto from 'node:crypto';
import type { Types } from 'mongoose';
import { isDuplicateKeyError } from '../../lib/errors';
import { QuizGenerationCache } from '../../models/AI';

export const LOCK_MS = 90_000;
const HEARTBEAT_MS = 30_000;

type Entry = InstanceType<typeof QuizGenerationCache>;
export type Acquired = { kind: 'hit'; entry: Entry } | { kind: 'owner'; entry: Entry; token: string } | { kind: 'wait'; entry: Entry };

interface Meta {
  scope: 'global' | 'institution';
  institutionId: Types.ObjectId | null;
  cacheKey: string;
  model: string;
  promptVersion: string;
  cacheVersion: number;
  requestSummary: string;
  subject: string;
}

const isFreshReady = (e: Entry, now: Date) => e.status === 'ready' && (!e.expiresAt || e.expiresAt > now);

/**
 * Database-backed cache lookup and generation lock in one document per key.
 * The unique index on {scope, institutionId, cacheKey} guarantees that only one request
 * can own a miss; others either reuse the ready set or wait for the owner. Locks expire,
 * so a crashed owner is taken over safely by the next request.
 */
export async function acquire(meta: Meta): Promise<Acquired> {
  const filter = { scope: meta.scope, institutionId: meta.institutionId, cacheKey: meta.cacheKey };
  for (let attempt = 0; attempt < 5; attempt++) {
    const now = new Date();
    const existing = await QuizGenerationCache.findOne(filter);
    if (existing) {
      if (isFreshReady(existing, now)) {
        await QuizGenerationCache.updateOne({ _id: existing._id }, { $inc: { hitCount: 1 }, lastHitAt: now });
        return { kind: 'hit', entry: existing };
      }
      if (existing.status === 'generating' && existing.lockExpiresAt && existing.lockExpiresAt > now) return { kind: 'wait', entry: existing };
      // Failed, invalidated, expired, or abandoned lock: try an atomic takeover.
      const token = crypto.randomUUID();
      const taken = await QuizGenerationCache.findOneAndUpdate(
        {
          _id: existing._id,
          $or: [
            { status: { $in: ['failed', 'invalidated'] } },
            { status: 'generating', lockExpiresAt: { $lte: now } },
            { status: 'ready', expiresAt: { $lte: now } },
          ],
        },
        {
          $set: { status: 'generating', lockOwner: token, lockExpiresAt: new Date(now.getTime() + LOCK_MS), questionIds: [], error: null, model: meta.model, promptVersion: meta.promptVersion, reviewStatus: 'unreviewed', invalidatedReason: null },
          $inc: { attempts: 1 },
        },
        { returnDocument: 'after' },
      );
      if (taken) return { kind: 'owner', entry: taken, token };
      continue; // someone else changed it first; re-read
    }
    const token = crypto.randomUUID();
    try {
      const entry = await QuizGenerationCache.create({ ...filter, ...meta, status: 'generating', lockOwner: token, lockExpiresAt: new Date(now.getTime() + LOCK_MS), attempts: 1 });
      return { kind: 'owner', entry, token };
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err; // lost the insert race; re-read
    }
  }
  throw new Error('Could not acquire generation cache entry');
}

/** Polls until the owner finishes or its lock expires. */
export async function waitForEntry(id: Types.ObjectId, timeoutMs = LOCK_MS + 10_000, intervalMs = 400) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, intervalMs));
    const e = await QuizGenerationCache.findById(id);
    if (!e) return null;
    if (e.status !== 'generating' || !e.lockExpiresAt || e.lockExpiresAt <= new Date()) return e;
  }
  return QuizGenerationCache.findById(id);
}

/** Extends the lock while a long generation call is in flight. Returns a stop function. */
export function heartbeat(id: Types.ObjectId, token: string) {
  const timer = setInterval(() => {
    QuizGenerationCache.updateOne({ _id: id, lockOwner: token, status: 'generating' }, { lockExpiresAt: new Date(Date.now() + LOCK_MS) }).catch(() => undefined);
  }, HEARTBEAT_MS);
  timer.unref();
  return () => clearInterval(timer);
}

export async function complete(id: Types.ObjectId, token: string, questionIds: Types.ObjectId[], ttlDays: number) {
  const res = await QuizGenerationCache.updateOne(
    { _id: id, lockOwner: token, status: 'generating' },
    { status: 'ready', questionIds, lockOwner: null, lockExpiresAt: null, expiresAt: ttlDays ? new Date(Date.now() + ttlDays * 86400_000) : null, error: null },
  );
  return res.modifiedCount === 1;
}

export async function fail(id: Types.ObjectId, token: string, error: string) {
  await QuizGenerationCache.updateOne({ _id: id, lockOwner: token, status: 'generating' }, { status: 'failed', lockOwner: null, lockExpiresAt: null, error });
}
