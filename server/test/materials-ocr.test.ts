import { createCanvas } from '@napi-rs/canvas';
import { afterEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { loginAs, seedWorld } from './helpers';
import { generate, useMock } from './quiz-helpers';

const PARAGRAPH = [
  'Functions in C++',
  'A function is a block of code that performs',
  'a specific task. Dividing a program into',
  'functions makes it easier to read, test and',
  'reuse. Arguments can be passed by value or',
  'by reference, and every function declares',
  'a return type before its name.',
];

/** A one-page PDF whose only content is a JPEG picture of text: no text layer, like a scan. */
function scannedPdf(lines: string[]) {
  const w = 1240;
  const h = 1754;
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#000';
  ctx.font = '44px sans-serif';
  lines.forEach((l, i) => ctx.fillText(l, 100, 180 + i * 70));
  const jpg = canvas.toBuffer('image/jpeg');

  const content = 'q 612 0 0 792 0 0 cm /Im0 Do Q';
  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let len = 0;
  const push = (b: Buffer | string) => {
    const buf = typeof b === 'string' ? Buffer.from(b, 'latin1') : b;
    parts.push(buf);
    len += buf.length;
  };
  const obj = (n: number, body: Array<Buffer | string>) => {
    offsets[n] = len;
    push(`${n} 0 obj\n`);
    body.forEach(push);
    push('\nendobj\n');
  };
  push('%PDF-1.4\n');
  obj(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  obj(2, ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>']);
  obj(3, ['<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>']);
  obj(4, [`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`, jpg, '\nendstream']);
  obj(5, [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`]);
  const xref = len;
  push(`xref\n0 6\n0000000000 65535 f \n`);
  for (let i = 1; i <= 5; i++) push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return Buffer.concat(parts);
}

type Client = Awaited<ReturnType<typeof loginAs>>;

async function waitForStatus(t: Client, id: string, timeoutMs = 90_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const res = await t.get(`/api/teacher/materials/${id}`).expect(200);
    const m = res.body.data.material;
    if (m.status !== 'processing' && m.status !== 'uploaded') return res.body.data;
    if (Date.now() > until) throw new Error(`material still ${m.status} (${m.stage})`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

describe('scanned PDF materials', () => {
  afterEach(() => {
    env.OCR_ENABLED = false;
  });

  it('marks a scanned PDF needs_ocr when OCR is off, then OCRs it on request and allows generation', async () => {
    await seedWorld();
    const t = await loginAs('alpha.teacher', 'teacher');
    const up = await t.upload('/api/teacher/materials', 'file', scannedPdf(PARAGRAPH), 'function.pdf').expect(201);
    const id = up.body.data.material.id;
    expect(up.body.data.material.status).toBe('needs_ocr');
    expect(up.body.data.material.textChars).toBe(0);
    await t.post(`/api/teacher/materials/${id}/process`, {}).expect(400);

    env.OCR_ENABLED = true;
    const started = await t.post(`/api/teacher/materials/${id}/process`, {}).expect(200);
    expect(started.body.data.material.status).toBe('processing');
    expect(started.body.data.material.stage).toBe('ocr');
    // A second request while it runs is rejected instead of starting duplicate work.
    await t.post(`/api/teacher/materials/${id}/process`, {}).expect(409);

    const done = await waitForStatus(t, id);
    expect(done.material.status).toBe('ready');
    expect(done.material.extractionMethod).toBe('ocr');
    expect(done.material.progress).toEqual({ done: 1, total: 1 });
    expect(done.material.textChars).toBeGreaterThan(200);
    expect(done.pages[0].preview).toMatch(/function/i);

    useMock();
    const job = await generate(t, { subject: 'Computer Science', source: { method: 'pdf', materialId: id }, questionCount: 3, difficulty: 'Easy', optionCount: 4, language: 'English' });
    expect(job.status).toBe('succeeded');
  }, 120_000);

  it('fails with a clear message when OCR finds no text, and can be retried', async () => {
    await seedWorld();
    env.OCR_ENABLED = true;
    const t = await loginAs('alpha.teacher', 'teacher');
    const up = await t.upload('/api/teacher/materials', 'file', scannedPdf([]), 'blank.pdf').expect(201);
    expect(up.body.data.material.status).toBe('processing');
    const done = await waitForStatus(t, up.body.data.material.id);
    expect(done.material.status).toBe('failed');
    expect(done.material.error).toMatch(/OCR finished/);
    await t.post(`/api/teacher/materials/${up.body.data.material.id}/process`, {}).expect(200);
    await waitForStatus(t, up.body.data.material.id);
  }, 120_000);
});
