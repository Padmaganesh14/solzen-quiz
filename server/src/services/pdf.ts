import { MAX_PDF_MB } from '@portal/shared';

export const MAX_PDF_BYTES = MAX_PDF_MB * 1024 * 1024;
/** Per-page text cap keeps the stored document well under MongoDB's 16 MB limit. */
const MAX_PAGE_CHARS = 12_000;
/** A page with fewer characters than this is treated as an image (scanned) page. */
export const MIN_PAGE_CHARS = 40;

/** True when a document has too little text overall to be useful for question generation. */
export function lacksText(pages: Array<{ text: string }>) {
  const chars = pages.reduce((s, p) => s + p.text.length, 0);
  return chars < Math.max(200, pages.length * MIN_PAGE_CHARS);
}

/** Also drops invisible joiners, which OCR adds to Tamil and which would make equal words differ. */
export const tidy = (text: string, maxChars = MAX_PAGE_CHARS) =>
  text
    .replace(/[\u200b\u200c\ufeff]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxChars);

export function isPdf(buf: Buffer) {
  return buf.length > 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-';
}

export const allPages = (pageCount: number) => Array.from({ length: pageCount }, (_, i) => i + 1);

export interface ExtractedPdf {
  pageCount: number;
  pages: Array<{ n: number; text: string }>;
  textChars: number;
  /** True when almost no text was found: likely a scanned document that needs OCR. */
  needsOcr: boolean;
}

/**
 * Extracts text page by page on the server with pdf.js. Scanned PDFs yield little or no
 * text and are flagged `needsOcr`; `ocrPdfPages` then recognises them from rendered page images.
 * Reads only the pages `choose` returns for the document's page count.
 */
export async function extractPdfText(buf: Buffer, choose: (pageCount: number) => number[] = allPages): Promise<ExtractedPdf> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf),
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
  });
  const doc = await task.promise;
  try {
    const pages: ExtractedPdf['pages'] = [];
    for (const n of choose(doc.numPages)) {
      if (n < 1 || n > doc.numPages) continue;
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const text = tidy(content.items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : ' ') : '')).join(''));
      pages.push({ n, text });
      page.cleanup();
    }
    const textChars = pages.reduce((s, p) => s + p.text.length, 0);
    return { pageCount: doc.numPages, pages, textChars, needsOcr: lacksText(pages) };
  } finally {
    await task.destroy();
  }
}

/** Longest rendered side in pixels: enough for small print, bounded for memory. */
const OCR_MAX_SIDE = 2400;

export interface OcrResult {
  pages: Array<{ n: number; text: string; confidence: number }>;
}

/**
 * Renders the given pages with pdf.js (@napi-rs/canvas backend) and recognises them with
 * Tesseract in English and Tamil (WASM, data bundled locally, so no network or system binaries needed).
 */
/** Tesseract reads every language from one folder, but each language is its own package. */
let languageDir: Promise<string> | null = null;
const OCR_LANGUAGES = ['eng', 'tam'];
async function ocrLanguageDir() {
  const [{ createRequire }, path, fs, os] = await Promise.all([import('node:module'), import('node:path'), import('node:fs/promises'), import('node:os')]);
  const require = createRequire(import.meta.url);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'solzen-ocr-'));
  for (const lang of OCR_LANGUAGES) {
    const file = `${lang}.traineddata.gz`;
    await fs.copyFile(path.join(path.dirname(require.resolve(`@tesseract.js-data/${lang}/package.json`)), '4.0.0_best_int', file), path.join(dir, file));
  }
  return dir;
}

export async function ocrPdfPages(buf: Buffer, pageNumbers: number[], onPage?: (done: number, total: number) => Promise<void> | void): Promise<OcrResult> {
  const [{ createWorker }, pdfjs] = await Promise.all([import('tesseract.js'), import('pdfjs-dist/legacy/build/pdf.mjs')]);
  languageDir ??= ocrLanguageDir().catch((err) => {
    languageDir = null; // try again next time
    throw err;
  });
  const langPath = await languageDir;
  const worker = await createWorker(OCR_LANGUAGES, 1, { langPath, gzip: true, cacheMethod: 'none' });
  const task = pdfjs.getDocument({ data: new Uint8Array(buf), stopAtErrors: false });
  try {
    const doc = await task.promise;
    const out: OcrResult['pages'] = [];
    for (const [i, n] of pageNumbers.entries()) {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(3, OCR_MAX_SIDE / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale });
      // pdf.js picks the Node canvas implementation for us; its factory is not in the public typings.
      const factory = (doc as unknown as { canvasFactory: { create(w: number, h: number): { canvas: any; context: any }; destroy(c: unknown): void } }).canvasFactory;
      const surface = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
      try {
        await page.render({ canvas: surface.canvas, canvasContext: surface.context, viewport } as never).promise;
        const png: Buffer = surface.canvas.toBuffer('image/png');
        const { data } = await worker.recognize(png);
        out.push({ n, text: tidy(data.text), confidence: data.confidence });
      } finally {
        factory.destroy(surface);
        page.cleanup();
      }
      await onPage?.(i + 1, pageNumbers.length);
    }
    return { pages: out };
  } finally {
    await task.destroy();
    await worker.terminate();
  }
}
