import { describe, expect, it } from 'vitest';
import { GenerationJob, Question } from '../src/models';
import { backfillApprovals } from '../src/services/ai/bank';
import { loginAs, seedWorld, type TestClient } from './helpers';
import { generate, settings, topicRequest, useMock } from './quiz-helpers';

type Job = Awaited<ReturnType<typeof generate>> & { bankCount: number; warnings: string[] };
const ask = (teacher: TestClient, overrides: Record<string, unknown> = {}) => generate(teacher, topicRequest(overrides)) as Promise<Job>;
const stems = (j: Job) => j.questions.map((q) => q.question);

/** Generates and publishes a quiz; `edit` changes the questions before publishing. */
async function publish(teacher: TestClient, overrides: Record<string, unknown> = {}, edit?: (qs: any[]) => any[]) {
  const job = await ask(teacher, overrides);
  const quizId = (await teacher.post('/api/teacher/quizzes', { settings: settings(), jobId: job.id }).expect(201)).body.data.quiz.id;
  if (edit) {
    const qs = (await teacher.get(`/api/teacher/quizzes/${quizId}`).expect(200)).body.data.quiz.questions;
    await teacher.patch(`/api/teacher/quizzes/${quizId}`, { questions: edit(qs) }).expect(200);
  }
  await teacher.post(`/api/teacher/quizzes/${quizId}/publish`, { confirm: true }).expect(200);
  return job;
}

async function setup() {
  await seedWorld();
  const mock = useMock();
  return { mock, alpha: await loginAs('alpha.teacher', 'teacher'), beta: await loginAs('beta.teacher', 'teacher') };
}

describe('approved bank questions are used before the AI', () => {
  it('asks the AI only for the shortfall, and reuses that too', async () => {
    const { mock, alpha, beta } = await setup();
    const first = await publish(alpha);
    expect(first.bankCount).toBe(0);

    const six = await ask(beta, { questionCount: 6 });
    expect(six).toMatchObject({ status: 'succeeded', bankCount: 4, cacheHit: false });
    expect(stems(six).slice(0, 4).sort()).toEqual(stems(first).sort());
    expect(new Set(stems(six)).size).toBe(6);
    expect(mock.calls).toBe(2);

    expect(stems(await ask(beta, { questionCount: 6 }))).toEqual(stems(six));
    expect(await ask(beta, { questionCount: 3 })).toMatchObject({ bankCount: 3, cacheHit: true });
    expect(mock.calls).toBe(2);
  });

  it('leaves out questions no teacher has published unchanged, flagged ones and other requests', async () => {
    const { alpha, beta } = await setup();
    await ask(alpha); // generated, never published
    expect((await ask(beta, { questionCount: 2 })).bankCount).toBe(0);

    // One question gets another stem, one another answer; the answer change needs confirming, so its check is skipped by removing it.
    const job = await publish(alpha, {}, ([a, , c, d]) => [{ ...a, question: `${a.question} (edited)` }, c, d]);
    expect(await Question.countDocuments({ approvedKey: { $type: 'string' } })).toBe(2);
    await Question.updateOne({ question: stems(job)[2] }, { flagged: true });
    const next = await ask(beta, { questionCount: 3 });
    expect(next.bankCount).toBe(1);
    expect(stems(next)).toContain(stems(job)[3]);

    for (const other of [{ difficulty: 'Hard' }, { optionCount: 3 }, { classBand: '6-8' }, { language: 'Tamil' }, { instructions: 'Word problems only.' }]) expect((await ask(beta, { questionCount: 2, ...other })).bankCount).toBe(0);
  });

  it('never offers a school’s private questions to another school', async () => {
    const { alpha, beta } = await setup();
    const own = await publish(alpha, { instructions: 'Use our school garden.' });
    expect(await Question.countDocuments({ scope: 'institution' })).toBe(4);
    expect((await ask(beta)).bankCount).toBe(0);

    const mine = await ask(alpha, { questionCount: 5 });
    expect(mine.bankCount).toBe(4);
    expect(stems(mine)).toEqual(expect.arrayContaining(stems(own)));
    // The AI was told about private questions, so what it wrote stays private as well.
    const added = await Question.findOne({ question: stems(mine)[4] }).sort({ createdAt: -1 }).lean();
    expect(added!.scope).toBe('institution');
  });

  it('still returns the approved questions when the AI is down', async () => {
    const { mock, alpha, beta } = await setup();
    await publish(alpha);
    mock.failNext = 4;
    const job = await ask(beta, { questionCount: 6 });
    expect(job).toMatchObject({ status: 'succeeded', bankCount: 4 });
    expect(job.questions).toHaveLength(4);
    expect(job.warnings.join()).toContain('4 of 6');
  });

  it('can mark questions published earlier, once', async () => {
    const { alpha, beta } = await setup();
    await publish(alpha);
    await Question.updateMany({}, { $unset: { approvedKey: 1, approvedAt: 1 } });
    expect(await backfillApprovals()).toBe(4);
    expect(await backfillApprovals()).toBe(0);
    const job = await ask(beta);
    expect(job).toMatchObject({ bankCount: 4, cacheHit: true });
    expect((await GenerationJob.findById(job.id).lean())!.bankCount).toBe(4);
  });
});
