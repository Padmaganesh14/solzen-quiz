import crypto from 'node:crypto';
import { MAX_QUIZ_PAGES } from '@portal/shared';
import { env } from '../config/env';
import { isDuplicateKeyError } from '../lib/errors';
import { logger } from '../lib/logger';
import { ExtractedPage, LearningMaterial } from '../models';
import { extractDocumentText, type MaterialKind } from './documents';
import { allPages, extractPdfText, lacksText, MIN_PAGE_CHARS, ocrPdfPages } from './pdf';
import { storage } from './storage';

/**
 * Course-material processing.
 *
 * The text-layer pass is fast (pdf.js), so it runs inside the upload request. OCR is slow
 * (seconds per page), so scanned documents are handed to an in-process queue that works on
 * one document at a time, and the client polls the material's status and progress.
 */

type Page = { n: number; text: string };

function readError(err: unknown, kind: MaterialKind) {
  if (kind !== 'pdf') return 'The file could not be read. It may be damaged. Save it again, or paste its text instead.';
  const name = (err as { name?: string } | null)?.name;
  if (name === 'PasswordException') return 'This PDF is password-protected. Remove the password and upload it again.';
  if (name === 'InvalidPDFException') return 'The PDF could not be read. It appears to be damaged.';
  return 'The PDF could not be read. It may be encrypted or damaged.';
}

const NO_OCR_TEXT =
  'OCR finished but found too little readable text. Check that the scan is clear, upright and in English or Tamil, or upload a searchable PDF.';

/** Only acts on a material that is still processing, so a delete or a newer run is never overwritten. */
const updateIfProcessing = (id: string, set: Record<string, unknown>) =>
  LearningMaterial.updateOne({ _id: id, status: 'processing' }, { $set: set });

/** More extracted pages than this are not kept on one material, to stay well under MongoDB's 16 MB document limit. */
const MAX_STORED_PAGES = 350;

/**
 * Moves a material into `processing` and runs the text-layer pass. Resolves once the material is
 * `ready`, `failed`, `needs_ocr`, or still `processing` with OCR queued in the background.
 *
 * Files within the per-quiz page limit are read whole. Longer textbooks become `ready` without any
 * text; their pages are read when the teacher selects them (`readSelectedPages`). Text already
 * extracted from the same file (by SHA-256) is reused, whoever uploaded it.
 */
export async function startMaterialProcessing(id: string, buf?: Buffer, selected?: number[]) {
  const claimed = await LearningMaterial.findOneAndUpdate(
    { _id: id, status: { $in: ['uploaded', 'processing', 'needs_ocr', 'failed', ...(selected ? (['ready'] as const) : [])] } },
    { $set: { status: 'processing', stage: 'extracting', progress: { done: 0, total: 0 }, ...(selected ? { requestedPages: selected } : {}) }, $unset: { error: 1 } },
    { returnDocument: 'after' },
  ).select('+pages');
  if (!claimed) return;
  try {
    buf ??= await storage().read(claimed.storageKey);
  } catch (err) {
    logger.error({ err, materialId: id }, 'material file could not be read from storage');
    await updateIfProcessing(id, { status: 'failed', stage: null, error: 'The stored file could not be read. Delete it and upload it again.' });
    return;
  }

  const fileHash = sha256File(buf);
  const requested = claimed.requestedPages ?? [];
  const wantedOf = (count: number) => (requested.length ? requested.filter((n) => n <= count) : count <= MAX_QUIZ_PAGES ? allPages(count) : []);
  const cached = new Map((await ExtractedPage.find({ fileHash, page: requested.length ? { $in: requested } : { $lte: MAX_QUIZ_PAGES } }).lean()).map((p) => [p.page, p]));
  const kind = (claimed.kind ?? 'pdf') as MaterialKind;
  let pageCount: number;
  let fresh: Page[];
  try {
    const missing = (count: number) => wantedOf(count).filter((n) => !cached.has(n));
    const extracted = kind === 'pdf' ? await extractPdfText(buf, missing) : await extractDocumentText(kind, buf, missing);
    pageCount = extracted.pageCount;
    fresh = extracted.pages;
  } catch (err) {
    logger.warn({ err, materialId: id }, 'pdf text extraction failed');
    await updateIfProcessing(id, { status: 'failed', stage: null, error: readError(err, kind) });
    return;
  }
  await storePages(fileHash, fresh.map((p) => ({ ...p, method: 'text' as const })));
  const freshText = new Map(fresh.map((p) => [p.n, p.text]));
  const wanted = wantedOf(pageCount);
  const read: Page[] = wanted.map((n) => ({ n, text: cached.get(n)?.text ?? freshText.get(n) ?? '' }));
  const pages = mergePages(claimed.pages.map((p) => ({ n: p.n ?? 0, text: p.text ?? '' })), read);
  const base = { fileHash, pages, pageCount, textChars: charsIn(pages) };

  // Pages already read with OCR are not read again, even when they turned out to be blank.
  const targets = read.filter((p) => p.text.length < MIN_PAGE_CHARS && cached.get(p.n)?.method !== 'ocr');
  if (kind !== 'pdf' || !wanted.length || !lacksText(read) || !targets.length) {
    const usedOcr = read.filter((p) => cached.get(p.n)?.method === 'ocr').length;
    await updateIfProcessing(id, {
      ...base,
      ...outcome(read, requested.length > 0),
      ...(kind !== 'pdf' && lacksText(read) && !requested.length && pageCount <= MAX_QUIZ_PAGES ? { status: 'failed', error: 'This file contains too little text to write questions from.' } : {}),
      stage: null,
      extractionMethod: !read.length ? null : usedOcr === 0 ? 'text' : usedOcr === read.length ? 'ocr' : 'mixed',
      progress: { done: read.length, total: read.length },
      processedAt: new Date(),
    });
    return;
  }
  if (!env.OCR_ENABLED) {
    // A scanned selection must not lock the other pages of a textbook.
    await updateIfProcessing(id, { ...base, status: requested.length ? 'ready' : 'needs_ocr', stage: null, extractionMethod: null });
    return;
  }
  await updateIfProcessing(id, { ...base, stage: 'ocr', progress: { done: 0, total: targets.length } });
  enqueueOcr(id);
}

const sha256File = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');
const charsIn = (pages: Page[]) => pages.reduce((s, p) => s + p.text.length, 0);

/** Newly read pages replace older copies of themselves; everything else the material already had is kept. */
function mergePages(existing: Page[], read: Page[]) {
  const numbers = new Set(read.map((p) => p.n));
  const kept = existing.filter((p) => !numbers.has(p.n));
  return [...(kept.length + read.length > MAX_STORED_PAGES ? [] : kept), ...read].sort((a, b) => a.n - b.n);
}

/** An unreadable selection must not lock the rest of a textbook; generation rejects it with its own message. */
const outcome = (read: Page[], selection: boolean) => (read.length && lacksText(read) && !selection ? { status: 'failed', error: NO_OCR_TEXT } : { status: 'ready' });

async function storePages(fileHash: string, pages: Array<Page & { method: 'text' | 'ocr'; confidence?: number }>) {
  if (!pages.length) return;
  await ExtractedPage.bulkWrite(
    pages.map(({ n, ...p }) => ({ updateOne: { filter: { fileHash, page: n }, update: { $set: p }, upsert: true } })),
    { ordered: false },
  ).catch((err) => {
    // Two uploads of the same file at once: the other one stored the same text.
    if (!isDuplicateKeyError(err)) throw err;
  });
}

/** Reads the pages chosen for a quiz that this material has no text for yet. Returns false when there is nothing to read. */
export async function readSelectedPages(id: string, selected: number[]) {
  const m = await LearningMaterial.findById(id).select('+pages').lean();
  if (!m) return false;
  const have = new Set(m.pages.map((p) => p.n));
  if (selected.every((n) => have.has(n))) return false;
  await startMaterialProcessing(id, undefined, selected);
  return true;
}

/* --------------------------------- OCR queue --------------------------------- */

const queue: string[] = [];
const queued = new Set<string>();
let draining = false;

function enqueueOcr(id: string) {
  if (queued.has(id)) return;
  queued.add(id);
  queue.push(id);
  void drain();
}

async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (queue.length) {
      const id = queue.shift()!;
      try {
        await runOcr(id);
      } catch (err) {
        logger.error({ err, materialId: id }, 'material OCR failed');
        await updateIfProcessing(id, { status: 'failed', stage: null, error: 'Text recognition (OCR) failed unexpectedly. Try again.' }).catch(() => undefined);
      } finally {
        queued.delete(id);
      }
    }
  } finally {
    draining = false;
  }
}

async function runOcr(id: string) {
  const m = await LearningMaterial.findOne({ _id: id, status: 'processing', stage: 'ocr' }).select('+pages storageKey fileHash requestedPages');
  if (!m) return;
  const pages: Page[] = m.pages.map((p) => ({ n: p.n ?? 0, text: p.text ?? '' }));
  const selection = new Set(m.requestedPages ?? []);
  const inScope = (p: Page) => !selection.size || selection.has(p.n);
  const targets = pages.filter((p) => inScope(p) && p.text.length < MIN_PAGE_CHARS).map((p) => p.n);
  const buf = await storage().read(m.storageKey);
  const started = Date.now();
  const result = await ocrPdfPages(buf, targets, (done, total) => updateIfProcessing(id, { progress: { done, total } }).then(() => undefined));

  const before = new Map(pages.map((p) => [p.n, p.text]));
  const best = result.pages.map((p) => ({ ...p, text: p.text.length > (before.get(p.n)?.length ?? 0) ? p.text : before.get(p.n)! }));
  await storePages(m.fileHash ?? sha256File(buf), best.map((p) => ({ ...p, method: 'ocr' as const })));
  const merged = mergePages(pages, best.map(({ n, text }) => ({ n, text })));
  const read = merged.filter(inScope);
  const confidence = result.pages.length ? Math.round(result.pages.reduce((s, p) => s + p.confidence, 0) / result.pages.length) : undefined;
  logger.info({ materialId: id, pages: targets.length, textChars: charsIn(read), confidence, ms: Date.now() - started }, 'material OCR finished');

  // Keep whatever was recognised so the teacher can inspect it, but never call an empty result a success.
  await updateIfProcessing(id, {
    pages: merged,
    textChars: charsIn(merged),
    ocrConfidence: confidence,
    stage: null,
    processedAt: new Date(),
    extractionMethod: targets.length === read.length ? 'ocr' : 'mixed',
    ...outcome(read, selection.size > 0),
  });
}

/** Picks up work interrupted by a restart, so nothing stays `processing` forever. */
export async function resumeMaterialProcessing() {
  const pending = await LearningMaterial.find({ status: { $in: ['uploaded', 'processing'] } }).select('_id stage').lean();
  for (const m of pending) {
    const id = m._id.toString();
    if (m.stage === 'ocr' && env.OCR_ENABLED) enqueueOcr(id);
    else await startMaterialProcessing(id).catch((err) => logger.error({ err, materialId: id }, 'resuming material processing failed'));
  }
  if (pending.length) logger.info({ count: pending.length }, 'resumed material processing');
}
