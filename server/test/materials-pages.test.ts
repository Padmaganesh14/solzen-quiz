import { describe, expect, it } from 'vitest';
import { ExtractedPage, LearningMaterial } from '../src/models';
import { loginAs, seedWorld } from './helpers';
import { makePdf } from './pdf-helpers';
import { generate, useMock } from './quiz-helpers';

const line = (n: number) => `Page ${n} explains topic number ${n} in enough words to be useful for writing several school questions about it, with examples and definitions.`;
const book = (count: number) => makePdf(Array.from({ length: count }, (_, i) => line(i + 1)));
const request = (materialId: string, pages?: number[]) => ({ subject: 'Biology', source: { method: 'pdf', materialId, pages }, questionCount: 3, difficulty: 'Easy', optionCount: 4, language: 'English' });

describe('PDF page selection and reuse', () => {
  it('accepts a long textbook and reads only the selected pages', async () => {
    await seedWorld();
    useMock();
    const t = await loginAs('alpha.teacher', 'teacher');
    const m = (await t.upload('/api/teacher/materials', 'file', book(60), 'textbook.pdf').expect(201)).body.data.material;
    expect(m).toMatchObject({ status: 'ready', pageCount: 60, textChars: 0 });
    expect(await ExtractedPage.countDocuments()).toBe(0);

    await t.post('/api/ai/quizzes/generate', request(m.id)).expect(400); // pages must be chosen
    await t.post('/api/ai/quizzes/generate', request(m.id, [10, 11, 12])).expect(400); // not read yet
    const tooMany = Array.from({ length: 51 }, (_, i) => i + 1);
    await t.post(`/api/teacher/materials/${m.id}/pages`, { pages: tooMany }).expect(400);
    await t.post(`/api/teacher/materials/${m.id}/pages`, { pages: [61] }).expect(400);
    await (await loginAs('beta.teacher', 'teacher')).post(`/api/teacher/materials/${m.id}/pages`, { pages: [1] }).expect(404);

    const read = (await t.post(`/api/teacher/materials/${m.id}/pages`, { pages: [12, 10, 11] }).expect(200)).body.data.material;
    expect(read.status).toBe('ready');
    expect((await ExtractedPage.find().sort({ page: 1 }).lean()).map((p) => p.page)).toEqual([10, 11, 12]);
    expect((await generate(t, request(m.id, [10, 11, 12]))).status).toBe('succeeded');
  });

  it('reuses text already extracted from the same file, across schools', async () => {
    await seedWorld();
    const file = book(3);
    const first = (await (await loginAs('alpha.teacher', 'teacher')).upload('/api/teacher/materials', 'file', file, 'a.pdf').expect(201)).body.data.material;
    // Mark the stored text, so that reuse is visible.
    await ExtractedPage.updateOne({ page: 2 }, { $set: { text: `${line(2)} Stored copy.` } });
    const beta = await loginAs('beta.teacher', 'teacher');
    const second = (await beta.upload('/api/teacher/materials', 'file', file, 'renamed.pdf').expect(201)).body.data;
    expect(second.material.status).toBe('ready');
    expect((await beta.get(`/api/teacher/materials/${second.material.id}`).expect(200)).body.data.pages[1].preview).toContain('Stored copy.');
    expect(await ExtractedPage.countDocuments()).toBe(3);
    const [a, b] = await Promise.all([LearningMaterial.findById(first.id).lean(), LearningMaterial.findById(second.material.id).lean()]);
    expect(a!.fileHash).toBe(b!.fileHash);
  });
});
