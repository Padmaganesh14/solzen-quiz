import { beforeEach, describe, expect, it } from 'vitest';
import { AIUsageLog, GenerationJob, Question, QuizGenerationCache } from '../src/models';
import { acquire } from '../src/services/ai/cache';
import { drainJobs, validateQuestions } from '../src/services/ai/generation';
import { buildCacheKey, planTopics, questionHash } from '../src/services/ai/normalize';
import { resetSettingsCache } from '../src/services/settings';
import { loginAs, seedWorld } from './helpers';
import { generate, topicRequest, useMock } from './quiz-helpers';

beforeEach(() => resetSettingsCache());

describe('quiz generation cache', () => {
  it('misses once, then reuses the stored set without calling the model', async () => {
    await seedWorld();
    const mock = useMock();
    const t = await loginAs('alpha.teacher', 'teacher');
    const first = await generate(t);
    expect(first.status).toBe('succeeded');
    expect(first.cacheHit).toBe(false);
    expect(first.questions).toHaveLength(4);
    const second = await generate(t);
    expect(second.cacheHit).toBe(true);
    expect(second.questions.map((q) => q.question)).toEqual(first.questions.map((q) => q.question));
    expect(mock.calls).toBe(1);
    expect(await AIUsageLog.countDocuments({ cacheHit: true })).toBe(1);
    expect(await AIUsageLog.countDocuments({ cacheHit: false })).toBe(1);
  });

  it('treats cosmetic differences (case, spacing, topic order) as the same request', async () => {
    await seedWorld();
    const mock = useMock();
    const t = await loginAs('alpha.teacher', 'teacher');
    const a = { ...topicRequest(), source: { method: 'topics', distribution: 'even', topics: [{ name: 'Fractions', weight: 1 }, { name: 'Decimals', weight: 1 }] } };
    const b = { ...topicRequest(), subject: '  mathematics ', source: { method: 'topics', distribution: 'even', topics: [{ name: 'decimals', weight: 1 }, { name: 'FRACTIONS ', weight: 1 }] } };
    await generate(t, a);
    const second = await generate(t, b);
    expect(second.cacheHit).toBe(true);
    expect(mock.calls).toBe(1);
  });

  it('generates anew when a material input changes', async () => {
    await seedWorld();
    const mock = useMock();
    const t = await loginAs('alpha.teacher', 'teacher');
    await generate(t);
    await generate(t, topicRequest({ difficulty: 'Hard' }));
    await generate(t, topicRequest({ questionCount: 5 }));
    await generate(t, topicRequest({ language: 'Hindi' }));
    await generate(t, topicRequest({ instructions: 'Use cricket examples' }));
    expect(mock.calls).toBe(5);
  });

  it('shares topic-only sets across institutions but keeps instruction-scoped sets private', async () => {
    await seedWorld();
    const mock = useMock();
    const a = await loginAs('alpha.teacher', 'teacher');
    const b = await loginAs('beta.teacher', 'teacher');
    await generate(a);
    expect((await generate(b)).cacheHit).toBe(true);
    await generate(a, topicRequest({ instructions: 'Our syllabus chapter 4' }));
    expect((await generate(b, topicRequest({ instructions: 'Our syllabus chapter 4' }))).cacheHit).toBe(false);
    expect(mock.calls).toBe(3);
    const scopes = await QuizGenerationCache.find().select('scope institutionId').lean();
    expect(scopes.filter((s) => s.scope === 'institution')).toHaveLength(2);
  });

  it('makes exactly one model call for concurrent identical requests', async () => {
    await seedWorld();
    const mock = useMock();
    mock.delayMs = 300;
    const t = await loginAs('alpha.teacher', 'teacher');
    const results = await Promise.all(Array.from({ length: 6 }, () => t.post('/api/ai/quizzes/generate', topicRequest())));
    results.forEach((r) => expect(r.status).toBe(202));
    await drainJobs();
    expect(mock.calls).toBe(1);
    const jobs = await GenerationJob.find().lean();
    expect(jobs.every((j) => j.status === 'succeeded')).toBe(true);
    expect(jobs.filter((j) => !j.cacheHit)).toHaveLength(1);
    expect(await QuizGenerationCache.countDocuments()).toBe(1);
  });

  it('recovers from an abandoned lock and from failures', async () => {
    const w = await seedWorld();
    const mock = useMock();
    const t = await loginAs('alpha.teacher', 'teacher');
    mock.failNext = 5; // more than the retry budget
    const failed = await generate(t);
    expect(failed.status).toBe('failed');
    expect((await QuizGenerationCache.findOne().lean())?.status).toBe('failed');
    const retried = await generate(t);
    expect(retried.status).toBe('succeeded');

    // A crashed owner leaves an expired lock behind; the next request takes over.
    const meta = { scope: 'global' as const, institutionId: null, cacheKey: 'abandoned', model: 'm', promptVersion: 'p', cacheVersion: 1, requestSummary: 's', subject: 'x' };
    const owner = await acquire(meta);
    expect(owner.kind).toBe('owner');
    expect((await acquire(meta)).kind).toBe('wait');
    await QuizGenerationCache.updateOne({ cacheKey: 'abandoned' }, { lockExpiresAt: new Date(Date.now() - 1000) });
    expect((await acquire(meta)).kind).toBe('owner');
    expect(w).toBeTruthy();
  });

  it('honours invalidation and cache-version bumps', async () => {
    await seedWorld();
    const mock = useMock();
    const t = await loginAs('alpha.teacher', 'teacher');
    await generate(t);
    const admin = await loginAs('admin', 'admin');
    const entry = await QuizGenerationCache.findOne().lean();
    await admin.post(`/api/admin/ai-cache/${entry!._id}/invalidate`, { reason: 'Ambiguous options' }).expect(200);
    expect((await generate(t)).cacheHit).toBe(false);
    await admin.put('/api/admin/settings', { cacheVersion: 2 }).expect(200);
    resetSettingsCache();
    expect((await generate(t)).cacheHit).toBe(false);
    expect(mock.calls).toBe(3);
  });

  it('enforces the institution quota for misses but still serves cache hits', async () => {
    const w = await seedWorld();
    useMock();
    const { Institution } = await import('../src/models');
    await Institution.updateOne({ _id: w.a.inst._id }, { dailyGenerationQuota: 1 });
    const t = await loginAs('alpha.teacher', 'teacher');
    await generate(t);
    await t.post('/api/ai/quizzes/generate', topicRequest({ difficulty: 'Hard' })).expect(429);
    expect((await generate(t)).cacheHit).toBe(true);
  });

  it('reports AI as not configured instead of faking success', async () => {
    await seedWorld();
    const mock = useMock();
    Object.defineProperty(mock, 'configured', { value: false });
    const t = await loginAs('alpha.teacher', 'teacher');
    const res = await t.post('/api/ai/quizzes/generate', topicRequest()).expect(503);
    expect(res.body.error.code).toBe('NOT_CONFIGURED');
  });

  it('is idempotent per Idempotency-Key', async () => {
    await seedWorld();
    useMock();
    const t = await loginAs('alpha.teacher', 'teacher');
    const r1 = await t.post('/api/ai/quizzes/generate', topicRequest()).set('Idempotency-Key', 'same-key-123');
    const r2 = await t.post('/api/ai/quizzes/generate', topicRequest()).set('Idempotency-Key', 'same-key-123');
    await drainJobs();
    expect(r1.body.data.jobId).toBe(r2.body.data.jobId);
  });
});

describe('question validation and deduplication', () => {
  const base = (text: string, opts = ['Two', 'Three', 'Four', 'Five']) => ({
    question: text,
    options: opts.map((t, i) => ({ id: 'ABCD'[i], text: t })),
    correctOptionId: 'B',
    explanation: 'Because one plus two equals three, which is option B.',
    topic: 'Arithmetic',
  });

  it('rejects malformed questions and duplicates within a set', () => {
    const { valid, rejected } = validateQuestions(
      [
        base('What is 1 + 2?'),
        base('  what is 1 +   2? ', ['Five', 'Four', 'Three', 'Two']), // same question, options reordered
        { ...base('What is 2 + 2?'), correctOptionId: 'Z' }, // correct id not among options
        { ...base('What is 3 + 3?'), explanation: 'Six.' }, // explanation too short
        base('What is 4 + 4?', ['Eight', 'Eight', 'Nine', 'Ten']), // duplicate options
        { ...base('What is 5 + 5?'), options: base('x').options.slice(0, 3) }, // wrong option count
      ],
      { optionCount: 4, difficulty: 'Easy', topics: ['Arithmetic'] },
    );
    expect(valid).toHaveLength(1);
    expect(rejected).toHaveLength(5);
  });

  it('stores each normalized question once in the bank (unique index)', async () => {
    await seedWorld();
    useMock();
    const t = await loginAs('alpha.teacher', 'teacher');
    await generate(t);
    const count = await Question.countDocuments();
    // Same questions arriving via a different cache key (version bump) do not duplicate the bank.
    const admin = await loginAs('admin', 'admin');
    await admin.put('/api/admin/settings', { cacheVersion: 7 }).expect(200);
    resetSettingsCache();
    await generate(t);
    expect(await Question.countDocuments()).toBe(count);
  });

  it('hashes are order- and whitespace-insensitive', () => {
    const a = questionHash({ question: 'What is 2+2?', options: [{ text: 'Four' }, { text: 'Five' }] });
    const b = questionHash({ question: '  what IS 2+2? ', options: [{ text: 'five' }, { text: 'four ' }] });
    expect(a).toBe(b);
  });

  it('plans topic distribution deterministically', () => {
    expect(planTopics({ method: 'topics', distribution: 'even', topics: [{ name: 'B', weight: 1 }, { name: 'A', weight: 1 }, { name: 'C', weight: 1 }] }, 7)).toEqual([
      { name: 'A', count: 3 },
      { name: 'B', count: 2 },
      { name: 'C', count: 2 },
    ]);
    expect(planTopics({ method: 'topics', distribution: 'weighted', topics: [{ name: 'X', weight: 3 }, { name: 'Y', weight: 1 }] }, 8)).toEqual([
      { name: 'X', count: 6 },
      { name: 'Y', count: 2 },
    ]);
    const key = (topics: Array<{ name: string; count: number }>) =>
      buildCacheKey({ request: topicRequest() as never, topics, model: 'm', temperature: 0.4, cacheVersion: 1 });
    expect(key([{ name: 'X', count: 6 }, { name: 'Y', count: 2 }])).not.toBe(key([{ name: 'Y', count: 6 }, { name: 'X', count: 2 }]));
  });
});
