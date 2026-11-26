import { describe, expect, it } from 'vitest';
import { quizSettingsSchema, SUGGESTED_SUBJECTS } from '@portal/shared';
import { loginAs, seedWorld } from './helpers';
import { generate, settings, topicRequest, useMock } from './quiz-helpers';

describe('quiz subject', () => {
  it('reports a missing subject as "Please select a subject", not a raw Zod message', () => {
    const r = quizSettingsSchema.safeParse(settings({ subjectName: '' }));
    expect(r.success).toBe(false);
    const issue = r.error!.issues.find((i) => i.path[0] === 'subjectName');
    expect(issue?.message).toBe('Please select a subject');
    expect(SUGGESTED_SUBJECTS).toContain('Python Programming');
  });

  it('lists institution subjects for a teacher whose classes have none, with their own first', async () => {
    const w = await seedWorld();
    const other = await loginAs('alpha.teacher2', 'teacher');
    const res = await other.get('/api/teacher/lookups').expect(200);
    expect(res.body.data.subjects).toEqual([{ id: w.a.subject._id.toString(), name: 'Mathematics', mine: false }]);
    const own = await loginAs('alpha.teacher', 'teacher');
    expect((await own.get('/api/teacher/lookups').expect(200)).body.data.subjects[0]).toMatchObject({ name: 'Mathematics', mine: true });
  });

  it('rejects generation without a subject with a field message, and generates for Python Programming', async () => {
    await seedWorld();
    useMock();
    const t = await loginAs('alpha.teacher', 'teacher');
    const bad = await t.post('/api/ai/quizzes/generate', topicRequest({ subject: '' })).expect(400);
    expect(bad.body.error.fields).toContainEqual({ path: 'subject', message: 'Please select a subject' });

    const job = await generate(t, topicRequest({ subject: 'Python Programming', source: { method: 'topic', topic: 'Python lists and tuples' } }));
    expect(job.status).toBe('succeeded');
    const quiz = await t.post('/api/teacher/quizzes', { settings: settings({ title: 'Python basics', subjectName: 'Python Programming', negativeMarking: 0.5, maxAttempts: 3 }), jobId: job.id }).expect(201);
    const saved = await t.get(`/api/teacher/quizzes/${quiz.body.data.quiz.id}`).expect(200);
    expect(saved.body.data.quiz).toMatchObject({ subjectName: 'Python Programming', negativeMarking: 0.5, maxAttempts: 3 });
  });
});
