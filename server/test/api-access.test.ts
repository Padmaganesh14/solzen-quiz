import { describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Types } from 'mongoose';
import { LearningMaterial, User } from '../src/models';
import { app, client, loginAs, seedWorld } from './helpers';
import { drainJobs } from '../src/services/ai/generation';
import { generate, topicRequest, useMock } from './quiz-helpers';

/** Endpoints that failed in the browser: notifications, teacher lookups/materials, AI generation. */

async function material(teacherId: Types.ObjectId, institutionId: Types.ObjectId, title = 'Fractions notes') {
  return LearningMaterial.create({
    institutionId,
    teacherId,
    title,
    storageKey: `test/${title}.pdf`,
    status: 'ready',
    pageCount: 1,
    pages: [{ n: 1, text: 'A fraction names part of a whole. The denominator counts equal parts.' }],
    textChars: 68,
  });
}

describe('teacher API access', () => {
  it('loads notifications, lookups and materials for an authenticated teacher', async () => {
    const w = await seedWorld();
    const m = await material(w.a.teacher._id, w.a.inst._id);
    const t = await loginAs('alpha.teacher', 'teacher');

    const notes = await t.get('/api/notifications').expect(200);
    expect(notes.body.data).toBeDefined();

    const lookups = await t.get('/api/teacher/lookups').expect(200);
    expect(lookups.body.data.classes.map((c: { name: string }) => c.name)).toEqual(['alpha Grade 9']);
    expect(lookups.body.data).toMatchObject({ aiConfigured: true, aiProvider: 'mock' });

    const list = await t.get('/api/teacher/materials').expect(200);
    expect(list.body.data.items.map((x: { id: string }) => x.id)).toEqual([m._id.toString()]);

    const one = await t.get(`/api/teacher/materials/${m._id}`).expect(200);
    expect(one.body.data.material.title).toBe('Fractions notes');
    expect(one.body.data.pages[0].preview).toContain('denominator');
  });

  it('a teacher with no classes can still load lookups and generate quizzes', async () => {
    await seedWorld();
    useMock();
    const t = await loginAs('alpha.teacher2', 'teacher');
    await User.updateOne({ username: 'alpha.teacher2' }, { $set: { subjectIds: [] } });
    // otherClass is assigned to teacher2 in the seed; remove it to match a fresh account.
    const { Class } = await import('../src/models');
    await Class.updateMany({}, { $pull: { teacherIds: (await User.findOne({ username: 'alpha.teacher2' }))!._id } });
    const lookups = await t.get('/api/teacher/lookups').expect(200);
    expect(lookups.body.data.classes).toEqual([]);
    expect(lookups.body.data.subjects.length).toBeGreaterThan(0);
    const job = await generate(t);
    expect(job.status).toBe('succeeded');
  });

  it('keeps materials private to their teacher and institution', async () => {
    const w = await seedWorld();
    const mine = await material(w.a.teacher._id, w.a.inst._id);
    const colleague = await loginAs('alpha.teacher2', 'teacher');
    await colleague.get(`/api/teacher/materials/${mine._id}`).expect(404);
    expect((await colleague.get('/api/teacher/materials').expect(200)).body.data.items).toEqual([]);
    const otherInst = await loginAs('beta.teacher', 'teacher');
    await otherInst.get(`/api/teacher/materials/${mine._id}`).expect(404);
  });

  it('blocks anonymous callers and other roles', async () => {
    const w = await seedWorld();
    const m = await material(w.a.teacher._id, w.a.inst._id);
    const anon = await client();
    await anon.get('/api/notifications').expect(401);
    await anon.get('/api/teacher/lookups').expect(401);
    await anon.get('/api/teacher/materials').expect(401);
    await anon.get(`/api/teacher/materials/${m._id}`).expect(401);
    const student = await loginAs('alpha.s1', 'student');
    await student.get('/api/teacher/materials').expect(403);
    await student.get(`/api/teacher/materials/${m._id}`).expect(403);
    // Notifications are for every signed-in role.
    await student.get('/api/notifications').expect(200);
  });

  it('rejects an expired or forged access token with 401, and refresh restores access', async () => {
    await seedWorld();
    const t = await loginAs('alpha.teacher', 'teacher');
    await request(app).get('/api/teacher/materials').set('Cookie', 'tp_at=not-a-real-token').expect(401);
    await t.post('/api/auth/refresh').expect(200);
    await t.get('/api/teacher/materials').expect(200);
  });
});

describe('AI quiz generation access', () => {
  it('lets a teacher generate', async () => {
    await seedWorld();
    useMock();
    const t = await loginAs('alpha.teacher', 'teacher');
    const job = await generate(t);
    expect(job.status).toBe('succeeded');
    expect(job.questions).toHaveLength(4);
  });

  it('forbids every other role and anonymous callers', async () => {
    await seedWorld();
    useMock();
    for (const [username, role] of [['alpha.s1', 'student'], ['alpha.office', 'institution'], ['admin', 'admin']] as const) {
      const c = await loginAs(username, role);
      const res = await c.post('/api/ai/quizzes/generate', topicRequest()).expect(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
    const anon = await client();
    await anon.post('/api/ai/quizzes/generate', topicRequest()).expect(401);
  });

  it('returns 403 CSRF when the security token is missing or wrong, and succeeds with it', async () => {
    await seedWorld();
    useMock();
    const t = await loginAs('alpha.teacher', 'teacher');
    const missing = await t.agent.post('/api/ai/quizzes/generate').send(topicRequest()).expect(403);
    expect(missing.body.error.code).toBe('CSRF');
    const wrong = await t.agent.post('/api/ai/quizzes/generate').set('X-CSRF-Token', 'wrong').send(topicRequest()).expect(403);
    expect(wrong.body.error.code).toBe('CSRF');
    await t.post('/api/ai/quizzes/generate', topicRequest()).expect(202);
    await drainJobs();
  });
});
