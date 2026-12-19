import { EXAM_SESSION_HEADER, type Confidence, type ContentLanguage, type ExamSessionResponse, type ViolationResponse, type ViolationType } from '@portal/shared';
import { ApiError, api, apiRequest } from '@/lib/api';

/**
 * One random key per page load, kept only in memory. The server stores its hash on the attempt
 * and accepts writes only from the page holding it. A reload or a second tab necessarily has a
 * different key, so the *server* recognises recovery and applies the institution's policy.
 */
function makeKey() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
export const PAGE_EXAM_KEY = makeKey();

type Json = Record<string, unknown>;
const write = <T>(method: 'POST' | 'PUT', path: string, body: Json = {}) => apiRequest<T>(path, { method, body, headers: { [EXAM_SESSION_HEADER]: PAGE_EXAM_KEY } });

export const examApi = {
  start: (assignmentId: string, acceptInstructions: boolean) => api.post<ExamSessionResponse>(`/student/quizzes/${assignmentId}/start`, { sessionKey: PAGE_EXAM_KEY, acceptInstructions }),
  resume: (attemptId: string) => api.post<ExamSessionResponse>(`/student/attempts/${attemptId}/resume`, { sessionKey: PAGE_EXAM_KEY }),
  answer: <T>(attemptId: string, body: { questionId: string; selectedOptionId: string | null; lock?: boolean; seq: number } & AnswerMeta) => write<T>('PUT', `/student/attempts/${attemptId}/answers`, body),
  review: (attemptId: string, questionId: string, marked: boolean) => write('PUT', `/student/attempts/${attemptId}/review`, { questionId, marked }),
  navigate: (attemptId: string, index: number) => write<{ currentIndex: number }>('POST', `/student/attempts/${attemptId}/navigate`, { index }),
  violation: (attemptId: string, type: ViolationType, detail?: string) => write<ViolationResponse>('POST', `/student/attempts/${attemptId}/violations`, { type, clientAt: new Date().toISOString(), detail }),
  submit: <T>(attemptId: string) => write<T>('POST', `/student/attempts/${attemptId}/submit`),
};

/** Network trouble or a busy server: safe to retry. Anything else is a real answer from the server. */
export const isRetryable = (e: unknown) => !(e instanceof ApiError) || e.status >= 500 || e.status === 429 || e.status === 408;

/** Monotonic save sequence; survives reloads because it is time based. */
let lastSeq = 0;
export const nextSeq = () => (lastSeq = Math.max(lastSeq + 1, Date.now() * 1000));

export type SaveStatus = 'saved' | 'saving' | 'retrying';
/** Sent with each answer: Sure / Not sure / Guessed, the language the question was read in, and device-measured time on it. */
export type AnswerMeta = { confidence?: Confidence | null; language?: ContentLanguage; timeMs?: number };
type Job = AnswerMeta & { qid: string; selectedOptionId: string | null; seq: number };

/**
 * Autosave queue. Keeps only the latest selection per question, sends it with a sequence number
 * (the server ignores anything older than what it stored), retries network failures with
 * back-off, and reports non-retryable answers from the server (time up, attempt closed) once.
 */
export class AnswerSaver<R = unknown> {
  private pending = new Map<string, Job>();
  private inflight = new Set<string>();
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(
    private send: (job: Job) => Promise<R>,
    private on: { status: (s: SaveStatus, unsaved: number) => void; saved: (qid: string, result: R, stillPending: boolean) => void; fatal: (err: unknown) => void },
  ) {}

  get unsaved() {
    return this.pending.size;
  }

  /** Queues the question's full current state; a newer call for the same question replaces an unsent one. */
  enqueue(qid: string, selectedOptionId: string | null, meta: AnswerMeta = {}) {
    this.pending.set(qid, { qid, selectedOptionId, ...meta, seq: nextSeq() });
    this.flush();
  }

  /** Sends everything pending now (also called when the browser comes back online). */
  flush() {
    if (this.disposed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const job of this.pending.values()) if (!this.inflight.has(job.qid)) void this.run(job);
    this.emit();
  }

  /** Resolves once nothing is pending or in flight, or after `timeoutMs`. */
  async drain(timeoutMs = 5000) {
    const until = Date.now() + timeoutMs;
    this.flush();
    while ((this.pending.size || this.inflight.size) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    return this.pending.size === 0;
  }

  /** (Re)enables sending; pairs with dispose() so React StrictMode's double effects are harmless. */
  activate() {
    this.disposed = false;
    if (this.pending.size) this.flush();
  }

  dispose() {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private emit() {
    this.on.status(this.pending.size === 0 ? 'saved' : this.failures > 0 ? 'retrying' : 'saving', this.pending.size);
  }

  private async run(job: Job) {
    this.inflight.add(job.qid);
    try {
      const result = await this.send(job);
      this.failures = 0;
      if (this.pending.get(job.qid)?.seq === job.seq) this.pending.delete(job.qid);
      this.on.saved(job.qid, result, this.pending.has(job.qid));
    } catch (e) {
      if (isRetryable(e)) {
        this.failures++;
        // 1s, 2s, 4s … capped at 15s. The pending entry stays, so the newest choice is what gets retried.
        if (!this.timer && !this.disposed) this.timer = setTimeout(() => this.flush(), Math.min(15_000, 1000 * 2 ** (this.failures - 1)));
      } else {
        if (this.pending.get(job.qid)?.seq === job.seq) this.pending.delete(job.qid);
        this.on.fatal(e);
      }
    } finally {
      this.inflight.delete(job.qid);
      // A newer choice made while this one was in flight goes out now.
      if (!this.disposed && this.pending.has(job.qid) && !this.timer) void this.run(this.pending.get(job.qid)!);
      this.emit();
    }
  }
}

/* ------------------------------- Full screen ------------------------------- */

type FsDoc = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void> };
type FsEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };
type KbNav = Navigator & { keyboard?: { lock?: (keys: string[]) => Promise<void>; unlock?: () => void } };

export const fullscreenSupported = () => typeof document !== 'undefined' && Boolean(document.documentElement.requestFullscreen || (document.documentElement as FsEl).webkitRequestFullscreen);
export const isFullscreen = () => Boolean(document.fullscreenElement || (document as FsDoc).webkitFullscreenElement);

/** Must run inside a click handler. Returns false where the browser refuses or lacks support. */
export async function enterFullscreen() {
  const el = document.documentElement as FsEl;
  try {
    if (!isFullscreen()) await (el.requestFullscreen ? el.requestFullscreen({ navigationUI: 'hide' }) : el.webkitRequestFullscreen?.());
    // Chromium: with Escape locked the browser asks the student to press and hold Esc to leave,
    // which is the closest thing to a warning before exit that a web page can get.
    await (navigator as KbNav).keyboard?.lock?.(['Escape']).catch(() => undefined);
    return isFullscreen();
  } catch {
    return false;
  }
}

export function exitFullscreen() {
  (navigator as KbNav).keyboard?.unlock?.();
  if (!isFullscreen()) return;
  const d = document as FsDoc;
  void (d.exitFullscreen ? d.exitFullscreen() : d.webkitExitFullscreen?.())?.catch?.(() => undefined);
}
