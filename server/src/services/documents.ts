import { badRequest } from '../lib/errors';
import { allPages, isPdf, tidy, type ExtractedPdf } from './pdf';

/** How a stored file is read. Photos are stored as a PDF with one page per photo, so they share its viewer and OCR. */
export const MATERIAL_KINDS = ['pdf', 'docx', 'text'] as const;
export type MaterialKind = (typeof MATERIAL_KINDS)[number];
export const CONTENT_TYPES: Record<MaterialKind, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  text: 'text/plain; charset=utf-8',
};

/** DOCX and pasted text have no pages of their own; they are split into parts of about one textbook page. */
const PART_CHARS = 3000;
/** Larger than any real school document; stops a small archive from expanding until the server runs out of memory. */
const MAX_DOCX_UNZIPPED = 100 * 1024 * 1024;

/** The kind of an uploaded document by its content, never by its name or MIME type. */
export function documentKind(buf: Buffer): 'pdf' | 'docx' | null {
  if (isPdf(buf)) return 'pdf';
  const entries = zipEntries(buf);
  if (!entries?.some((e) => e.name === 'word/document.xml')) return null;
  if (entries.reduce((s, e) => s + e.size, 0) > MAX_DOCX_UNZIPPED) throw badRequest('This Word file is too large to read. Save it as a PDF and upload that.');
  return 'docx';
}

/** Names and unpacked sizes from a ZIP file's directory, without unpacking anything. Null when it is not a ZIP file. */
function zipEntries(buf: Buffer) {
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) return null;
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 > buf.length) return null;
  const out: Array<{ name: string; size: number }> = [];
  let at = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) return null;
    const nameLength = buf.readUInt16LE(at + 28);
    out.push({ name: buf.toString('utf8', at + 46, at + 46 + nameLength), size: buf.readUInt32LE(at + 24) });
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return out;
}

/** Splits text at paragraph ends, then at spaces when one paragraph is longer than a part. */
export function splitText(text: string): string[] {
  const parts: string[] = [];
  let rest = tidy(text.replace(/\r\n?/g, '\n'), Infinity);
  while (rest.length > PART_CHARS) {
    const head = rest.slice(0, PART_CHARS);
    const cut = [head.lastIndexOf('\n'), head.lastIndexOf('. ') + 1, head.lastIndexOf(' ')].find((i) => i > PART_CHARS / 2) ?? PART_CHARS;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** The text of a DOCX or pasted-text file in parts, in the same shape as a PDF's pages. */
export async function extractDocumentText(kind: 'docx' | 'text', buf: Buffer, choose: (pageCount: number) => number[] = allPages): Promise<Pick<ExtractedPdf, 'pageCount' | 'pages'>> {
  const text = kind === 'text' ? buf.toString('utf8') : (await (await import('mammoth')).default.extractRawText({ buffer: buf })).value;
  const parts = splitText(text);
  return { pageCount: parts.length, pages: choose(parts.length).filter((n) => n >= 1 && n <= parts.length).map((n) => ({ n, text: parts[n - 1] })) };
}
