import { env } from '../config/env';
import { logger } from '../lib/logger';
import { LearningMaterial } from '../models';
import { extractPdfText, lacksText, MIN_PAGE_CHARS, ocrPdfPages } from './pdf';
import { storage } from './storage';

/**
 * Course-material processing.
 *
 * The text-layer pass is fast (pdf.js), so it runs inside the upload request. OCR is slow
 * (seconds per page), so scanned documents are handed to an in-process queue that works on
 * one document at a time, and the client polls the material's status and progress.
 */

type Page = { n: number; text: string };

function readError(err: unknown) {
  const name = (err as { name?: string } | null)?.name;
  if (name === 'PasswordException') return 'This PDF is password-protected. Remove the password and upload it again.';
  if (name === 'InvalidPDFException') return 'The PDF could not be read. It appears to be damaged.';
  return 'The PDF could not be read. It may be encrypted or damaged.';
}

const NO_OCR_TEXT =
  'OCR finished but found too little readable text. Check that the scan is clear, upright and in English, or upload a searchable PDF.';

/** Only acts on a material that is still processing, so a delete or a newer run is never overwritten. */
const updateIfProcessing = (id: string, set: Record<string, unknown>) =>
  LearningMaterial.updateOne({ _id: id, status: 'processing' }, { $set: set });

/**
 * Moves a material into `processing` and runs the text-layer pass. Resolves once the material is
 * `ready`, `failed`, `needs_ocr`, or still `processing` with OCR queued in the background.
 */
export async function startMaterialProcessing(id: string, buf?: Buffer) {
  const claimed = await LearningMaterial.findOneAndUpdate(
    { _id: id, status: { $in: ['uploaded', 'processing', 'needs_ocr', 'failed'] } },
    { $set: { status: 'processing', stage: 'extracting', progress: { done: 0, total: 0 } }, $unset: { error: 1 } },
    { new: true },
  );
  if (!claimed) return;
  try {
    buf ??= await storage().read(claimed.storageKey);
  } catch (err) {
    logger.error({ err, materialId: id }, 'material file could not be read from storage');
    await updateIfProcessing(id, { status: 'failed', stage: null, error: 'The stored file could not be read. Delete it and upload it again.' });
    return;
  }

  let pages: Page[];
  let pageCount: number;
  try {
    const extracted = await extractPdfText(buf);
    pages = extracted.pages;
    pageCount = extracted.pageCount;
  } catch (err) {
    logger.warn({ err, materialId: id }, 'pdf text extraction failed');
    await updateIfProcessing(id, { status: 'failed', stage: null, error: readError(err) });
    return;
  }
  const textChars = pages.reduce((s, p) => s + p.text.length, 0);
  const base = { pages, pageCount, textChars };

  if (!lacksText(pages)) {
    await updateIfProcessing(id, { ...base, status: 'ready', stage: null, extractionMethod: 'text', progress: { done: pages.length, total: pages.length }, processedAt: new Date() });
    return;
  }
  if (!env.OCR_ENABLED) {
    await updateIfProcessing(id, { ...base, status: 'needs_ocr', stage: null, extractionMethod: null });
    return;
  }
  const targets = pages.filter((p) => p.text.length < MIN_PAGE_CHARS).length;
  await updateIfProcessing(id, { ...base, stage: 'ocr', progress: { done: 0, total: targets } });
  enqueueOcr(id);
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
  const m = await LearningMaterial.findOne({ _id: id, status: 'processing', stage: 'ocr' }).select('+pages storageKey');
  if (!m) return;
  const pages: Page[] = m.pages.map((p) => ({ n: p.n ?? 0, text: p.text ?? '' }));
  const targets = pages.filter((p) => p.text.length < MIN_PAGE_CHARS).map((p) => p.n);
  const buf = await storage().read(m.storageKey);
  const started = Date.now();
  const result = await ocrPdfPages(buf, targets, (done, total) => updateIfProcessing(id, { progress: { done, total } }).then(() => undefined));

  const byPage = new Map(result.pages.map((p) => [p.n, p.text]));
  const merged = pages.map((p) => (byPage.has(p.n) && byPage.get(p.n)!.length > p.text.length ? { n: p.n, text: byPage.get(p.n)! } : p));
  const textChars = merged.reduce((s, p) => s + p.text.length, 0);
  const confidence = result.pages.length ? Math.round(result.pages.reduce((s, p) => s + p.confidence, 0) / result.pages.length) : undefined;
  const common = { pages: merged, textChars, ocrConfidence: confidence, stage: null, processedAt: new Date() };
  logger.info({ materialId: id, pages: targets.length, textChars, confidence, ms: Date.now() - started }, 'material OCR finished');

  // Keep whatever was recognised so the teacher can inspect it, but never call an empty result a success.
  if (lacksText(merged)) {
    await updateIfProcessing(id, { ...common, status: 'failed', error: NO_OCR_TEXT });
    return;
  }
  await updateIfProcessing(id, { ...common, status: 'ready', extractionMethod: targets.length === pages.length ? 'ocr' : 'mixed' });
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
