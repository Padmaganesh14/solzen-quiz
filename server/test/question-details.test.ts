import { describe, expect, it } from 'vitest';
import { Question, QuizVersion } from '../src/models';
import { validateQuestions } from '../src/services/ai/generation';
import { buildPrompt } from '../src/services/ai/generator';
import { selectSourceText, SOURCE_CHAR_BUDGET } from '../src/services/ai/normalize';
import { loginAs, seedWorld } from './helpers';
import { generate, settings, topicRequest, useMock } from './quiz-helpers';

type Details = { conceptTag?: string; bloomLevel?: string; classBand?: string; sourcePage?: number };

describe('question details: concept, Bloom level, class band, source page', () => {
  it('keeps them from the bank to the published version, for teachers only', async () => {
    const w = await seedWorld();
    useMock();
    const teacher = await loginAs('alpha.teacher', 'teacher');
    const job = await generate(teacher, topicRequest({ classBand: '6-8' }));
    const expected = { conceptTag: 'Linear equations basics', classBand: '6-8' as const };
    for (const q of job.questions as Details[]) {
      expect(q).toMatchObject(expected);
      expect(['remember', 'understand', 'apply', 'analyse']).toContain(q.bloomLevel);
      expect(q.sourcePage).toBeUndefined(); // no file was used
    }
    expect(await Question.countDocuments(expected)).toBe(4);

    const quizId = (await teacher.post('/api/teacher/quizzes', { settings: settings(), jobId: job.id }).expect(201)).body.data.quiz.id;
    const saved = (await teacher.get(`/api/teacher/quizzes/${quizId}`).expect(200)).body.data.quiz.questions;
    expect(saved[0]).toMatchObject(expected);
    const [first, ...rest] = saved;
    await teacher.patch(`/api/teacher/quizzes/${quizId}`, { questions: [{ ...first, conceptTag: 'Balancing', bloomLevel: 'analyse' }, ...rest] }).expect(200);
    await teacher.patch(`/api/teacher/quizzes/${quizId}`, { questions: [{ ...first, bloomLevel: 'guess' }] }).expect(400);
    await teacher.post(`/api/teacher/quizzes/${quizId}/publish`, { confirm: true }).expect(200);
    expect((await QuizVersion.findOne({ quizId }).lean())!.questions[0]).toMatchObject({ conceptTag: 'Balancing', bloomLevel: 'analyse', classBand: '6-8' });

    const now = Date.now();
    const assignmentId = (await teacher.post(`/api/teacher/quizzes/${quizId}/assign`, { classId: w.a.klass._id.toString(), startAt: new Date(now - 60_000), dueAt: new Date(now + 3600_000) }).expect(201)).body.data.id;
    const student = await loginAs('alpha.s1', 'student');
    const started = await student.post(`/api/student/quizzes/${assignmentId}/start`, { acceptInstructions: true }).expect(201);
    const attempt = await student.get(`/api/student/attempts/${started.body.data.attemptId}`).expect(200);
    expect(attempt.body.data.questions).toHaveLength(4);
    expect(JSON.stringify(attempt.body)).not.toMatch(/conceptTag|bloomLevel|sourcePage|classBand/);
  });

  it('makes a new set for another class band', async () => {
    await seedWorld();
    const mock = useMock();
    const teacher = await loginAs('alpha.teacher', 'teacher');
    await generate(teacher, topicRequest({ classBand: '6-8' }));
    expect((await generate(teacher, topicRequest({ classBand: '6-8' }))).cacheHit).toBe(true);
    expect((await generate(teacher, topicRequest({ classBand: '11-12' }))).cacheHit).toBe(false);
    expect(mock.calls).toBe(2);
  });

  it('drops a detail the AI got wrong but keeps the question', () => {
    const raw = (over: object) => ({ question: 'What is the area of a 2 by 3 rectangle?', options: [{ id: 'A', text: '6' }, { id: 'B', text: '5' }], correctOptionId: 'A', explanation: 'Multiply the length by the width: 2 x 3 = 6.', topic: 'Area', ...over });
    const run = (over: object) => validateQuestions([raw(over)], { optionCount: 2, difficulty: 'Easy', topics: ['Area'], pages: [4, 5] }).valid[0] as Details;
    expect(run({ conceptTag: '  area of a \n rectangle ', bloomLevel: 'apply', sourcePage: 5 })).toMatchObject({ conceptTag: 'area of a rectangle', bloomLevel: 'apply', sourcePage: 5 });
    const bad = run({ conceptTag: 'x'.repeat(200), bloomLevel: 'create', sourcePage: 9 });
    expect(bad.conceptTag).toHaveLength(80);
    expect(bad.bloomLevel).toBeUndefined();
    expect(bad.sourcePage).toBeUndefined();
    expect(run({})).toBeTruthy();
  });

  it('marks pages in the source, also when long files are sampled', () => {
    const short = selectSourceText([{ n: 4, text: 'Cells.' }, { n: 5, text: '' }, { n: 7, text: 'Leaves.' }]);
    expect(short).toMatchObject({ text: '[Page 4]\nCells.\n\n[Page 7]\nLeaves.', truncated: false, chars: 13 });
    const long = selectSourceText(Array.from({ length: 10 }, (_, i) => ({ n: i + 1, text: `p${i + 1} `.repeat(SOURCE_CHAR_BUDGET / 10) })));
    expect(long.truncated).toBe(true);
    for (const part of long.text.split('\n[…]\n')) {
      const m = /^\[Page (\d+)\]\n[p\d]*\s?(p\d+)/.exec(part)!;
      expect(m[2]).toBe(`p${m[1]}`);
    }
  });

  it('asks for the details in the prompt', () => {
    const base = { subject: 'Biology', language: 'English', difficulty: 'Easy' as const, optionCount: 4, topics: [], count: 2 };
    const withFile = buildPrompt({ ...base, sourceText: '[Page 3]\nText', pages: [3], classBand: '6-8' }).system;
    expect(withFile).toContain('Class 6-8');
    expect(withFile).toContain('[Page n]');
    const plain = buildPrompt(base).system;
    expect(plain).toContain('Set "sourcePage" to 0');
    expect(plain).not.toContain('Write for Class');
  });
});
