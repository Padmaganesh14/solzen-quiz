import { badRequest } from '../lib/errors';

/** Longest side kept, the same as the size pages are rendered at for OCR. */
const MAX_SIDE = 2400;
/** A decoded photo needs 4 bytes per pixel, so very large ones are refused before they are opened. */
const MAX_PIXELS = 50_000_000;

/** Width and height from a JPEG or PNG header; null for anything else. */
export function photoSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.length < 4 || buf.readUInt16BE(0) !== 0xffd8) return null;
  for (let at = 2; at + 9 < buf.length && buf[at] === 0xff; ) {
    const marker = buf[at + 1];
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: buf.readUInt16BE(at + 5), width: buf.readUInt16BE(at + 7) };
    at += 2 + buf.readUInt16BE(at + 2);
  }
  return null;
}

/** One PDF page per photo, turned upright. The same photos always give the same file, so their text is reused too. */
export async function photosToPdf(photos: Buffer[]): Promise<Buffer> {
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const pages: Array<{ jpg: Buffer; width: number; height: number }> = [];
  for (const [i, photo] of photos.entries()) {
    const size = photoSize(photo);
    if (!size) throw badRequest('Photos must be JPG or PNG files');
    if (size.width * size.height > MAX_PIXELS) throw badRequest(`Photo ${i + 1} is too large. Take it again at a lower resolution.`);
    const image = await loadImage(photo).catch(() => {
      throw badRequest(`Photo ${i + 1} could not be opened. Take it again.`);
    });
    const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0, width, height);
    pages.push({ jpg: canvas.toBuffer('image/jpeg', 85), width, height });
  }

  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (chunk: Buffer | string) => {
    const b = typeof chunk === 'string' ? Buffer.from(chunk, 'latin1') : chunk;
    parts.push(b);
    length += b.length;
  };
  const object = (id: number, ...body: Array<Buffer | string>) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
    body.forEach(push);
    push('\nendobj\n');
  };
  push('%PDF-1.4\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  pages.forEach((p, i) => {
    const id = 3 + i * 3;
    const w = 612;
    const h = Math.round((612 * p.height) / p.width);
    const draw = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    object(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${id + 1} 0 R >> >> /Contents ${id + 2} 0 R >>`);
    object(id + 1, `<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpg.length} >>\nstream\n`, p.jpg, '\nendstream');
    object(id + 2, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
  });
  const xref = length;
  push(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (let id = 1; id < offsets.length; id++) push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return Buffer.concat(parts);
}
