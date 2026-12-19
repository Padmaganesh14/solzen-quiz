import { existsSync } from 'node:fs';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import JSZip from 'jszip';
import { afterEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { ExtractedPage } from '../src/models';
import { splitText } from '../src/services/documents';
import { extractPdfText, ocrPdfPages } from '../src/services/pdf';
import { photosToPdf } from '../src/services/photos';
import { loginAs, seedWorld } from './helpers';
import { generate, useMock } from './quiz-helpers';

type Client = Awaited<ReturnType<typeof loginAs>>;
const SENTENCE = 'Plants make glucose from carbon dioxide and water, using light that chlorophyll absorbs in the leaves. ';

async function docx(paragraphs: string[]) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs.map((p) => `<w:p><w:r><w:t xml:space="preserve">${p}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

function photo(lines: string[], font = 'sans-serif') {
  const canvas = createCanvas(1240, 900);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 1240, 900);
  ctx.fillStyle = '#000';
  ctx.font = `44px ${font}`;
  lines.forEach((l, i) => ctx.fillText(l, 80, 120 + i * 80));
  return canvas.toBuffer('image/jpeg');
}

async function finished(t: Client, id: string) {
  const until = Date.now() + 90_000;
  for (;;) {
    const { material, pages } = (await t.get(`/api/teacher/materials/${id}`).expect(200)).body.data;
    if (!['processing', 'uploaded'].includes(material.status)) return { material, pages };
    if (Date.now() > until) throw new Error(`still ${material.status}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

describe('Word, pasted text and photo materials', () => {
  afterEach(() => {
    env.OCR_ENABLED = false;
  });

  it('reads a Word file and generates from it', async () => {
    await seedWorld();
    useMock();
    const t = await loginAs('alpha.teacher', 'teacher');
    const m = (await t.upload('/api/teacher/materials', 'file', await docx([SENTENCE.repeat(3), 'Stomata control gas exchange.']), 'leaf.docx').expect(201)).body.data.material;
    expect(m).toMatchObject({ kind: 'docx', title: 'leaf', status: 'ready', pageCount: 1, extractionMethod: 'text' });
    expect((await finished(t, m.id)).pages[0].preview).toContain('Stomata control gas exchange.');
    const file = await t.get(`/api/teacher/materials/${m.id}/file`).expect(200);
    expect(file.headers['content-type']).toContain('wordprocessingml');
    expect((await generate(t, { subject: 'Biology', source: { method: 'pdf', materialId: m.id }, questionCount: 3, difficulty: 'Easy', optionCount: 4, language: 'English' })).status).toBe('succeeded');

    const empty = (await t.upload('/api/teacher/materials', 'file', await docx(['Too short']), 'short.docx').expect(201)).body.data.material;
    expect(empty).toMatchObject({ status: 'failed', error: expect.stringMatching(/too little text/) });
  });

  it('refuses files that only look like Word files', async () => {
    await seedWorld();
    const t = await loginAs('alpha.teacher', 'teacher');
    const zip = new JSZip();
    zip.file('notes.txt', SENTENCE);
    await t.upload('/api/teacher/materials', 'file', await zip.generateAsync({ type: 'nodebuffer' }), 'fake.docx').expect(400);
    await t.upload('/api/teacher/materials', 'photos', Buffer.from('not a photo'), 'page.jpg').expect(400);
    // A file that would unpack to far more than any real document is refused before it is opened.
    const bomb = await docx([SENTENCE]);
    const entry = bomb.lastIndexOf(Buffer.from('word/document.xml'));
    bomb.writeUInt32LE(2_000_000_000, entry - 46 + 24);
    await t.upload('/api/teacher/materials', 'file', bomb, 'big.docx').expect(400);
  });

  it('stores pasted text as a material, in parts of about a page', async () => {
    await seedWorld();
    const t = await loginAs('alpha.teacher', 'teacher');
    await t.post('/api/teacher/materials/text', { text: 'Too short' }).expect(400);
    const m = (await t.post('/api/teacher/materials/text', { title: 'Leaf notes', text: SENTENCE.repeat(70) }).expect(201)).body.data.material;
    expect(m).toMatchObject({ kind: 'text', title: 'Leaf notes', status: 'ready', pageCount: 3 });
    const parts = splitText(`${SENTENCE.repeat(70)}`);
    expect(parts.every((p) => p.length <= 3000)).toBe(true);
    expect(parts.join(' ')).toBe(SENTENCE.repeat(70).trim()); // nothing is lost
  });

  it('reads photos with OCR, one page per photo, and reuses the text for the same photos', async () => {
    await seedWorld();
    env.OCR_ENABLED = true;
    const t = await loginAs('alpha.teacher', 'teacher');
    const page = photo(['Photosynthesis happens in the chloroplasts of', 'green leaves. Chlorophyll absorbs light energy', 'and the plant stores it as chemical energy in', 'glucose. Oxygen is released through stomata,', 'which also let carbon dioxide into the leaf.']);
    const m = (await t.upload('/api/teacher/materials', 'photos', page, 'page.jpg').expect(201)).body.data.material;
    expect(m).toMatchObject({ kind: 'pdf', title: 'Textbook photos', status: 'processing', pageCount: 1 });
    const done = await finished(t, m.id);
    expect(done.material).toMatchObject({ status: 'ready', extractionMethod: 'ocr' });
    expect(done.pages[0].preview).toMatch(/chlorophyll/i);

    // The same photo again is ready at once, without OCR.
    expect((await t.upload('/api/teacher/materials', 'photos', page, 'again.jpg').expect(201)).body.data.material.status).toBe('ready');
    expect(await ExtractedPage.countDocuments()).toBe(1);
  }, 120_000);

  const tamilFont = ['C:/Windows/Fonts/Nirmala.ttc', 'C:/Windows/Fonts/Nirmala.ttf', '/usr/share/fonts/truetype/noto/NotoSansTamil-Regular.ttf'].find(existsSync);
  it.skipIf(!tamilFont)('reads Tamil', async () => {
    GlobalFonts.registerFromPath(tamilFont!, 'TamilTest');
    const pdf = await photosToPdf([photo(['ஒளிச்சேர்க்கை என்பது தாவரங்கள்', 'சூரிய ஒளியைப் பயன்படுத்தி உணவு'], 'TamilTest')]);
    expect((await extractPdfText(pdf)).pageCount).toBe(1);
    const [page] = (await ocrPdfPages(pdf, [1])).pages;
    expect(page.text).toContain('தாவரங்கள்');
    expect(page.text).not.toMatch(/\u200c/);
  }, 120_000);
});
