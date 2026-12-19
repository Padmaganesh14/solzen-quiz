/**
 * The institution-administrator → teacher → student workflow, end to end through the HTTP API:
 * create a class, assign a teacher, enrol students, then the teacher assigns a quiz to the class.
 */
import { describe, expect, it } from 'vitest';
import { Class, QuizAssignment, User } from '../src/models';
import { hashPassword } from '../src/services/accounts';
import { loginAs, PASSWORD, seedWorld } from './helpers';
import { generate, settings, useMock } from './quiz-helpers';

async function world() {
  const w = await seedWorld();
  const passwordHash = await hashPassword(PASSWORD);
  const iid = w.a.inst._id;
  // A teacher who, like a freshly created account, is not yet in any class.
  const vignesh = await User.create({ role: 'teacher', institutionId: iid, fullName: 'Vignesh', username: 'vignesh', passwordHash });
  const [p1, p2, p3] = await User.create([1, 2, 3].map((n) => ({ role: 'student' as const, institutionId: iid, fullName: `Pupil ${n}`, username: `pupil${n}`, passwordHash })));
  const suspended = await User.create({ role: 'student', institutionId: iid, fullName: 'Away', username: 'pupil.away', passwordHash, status: 'suspended' });
  return { w, vignesh, pupils: [p1, p2, p3], suspended };
}

async function publishedQuiz(teacher: Awaited<ReturnType<typeof loginAs>>) {
  useMock();
  const job = await generate(teacher);
  const quizId = (await teacher.post('/api/teacher/quizzes', { settings: settings({ title: 'C++ basics' }), jobId: job.id }).expect(201)).body.data.quiz.id as string;
  await teacher.post(`/api/teacher/quizzes/${quizId}/publish`, { confirm: true }).expect(200);
  return quizId;
}

const window = () => ({ startAt: new Date(Date.now() - 60_000), dueAt: new Date(Date.now() + 7 * 86_400_000) });

describe('institution admin → teacher → students: assigning a quiz to a class', () => {
  it('runs the full scenario', async () => {
    const { w, vignesh, pupils, suspended } = await world();
    const ids = (xs: Array<{ _id: unknown }>) => xs.map((x) => String(x._id));

    // Before any class exists the teacher's class list is empty (the "No classes available" case).
    let teacher = await loginAs('vignesh', 'teacher');
    expect((await teacher.get('/api/teacher/lookups').expect(200)).body.data.classes).toEqual([]);
    const quizId = await publishedQuiz(teacher);

    // 1–4. Institution administrator creates a class, assigns Vignesh and enrols students.
    const admin = await loginAs('alpha.office', 'institution');
    const classId = (await admin.post('/api/institution/classes', { name: 'C++ Batch A', teacherIds: [vignesh._id.toString()] }).expect(201)).body.data.id as string;
    await admin.put(`/api/institution/classes/${classId}/students`, { studentIds: [...ids(pupils), suspended._id.toString()] }).expect(200);
    const stored = (await Class.findById(classId).lean())!;
    expect(stored.teacherIds.map(String)).toEqual([vignesh._id.toString()]); // stored as the teacher's real ObjectId
    expect(stored.institutionId.toString()).toBe(w.a.inst._id.toString());

    // 5–9. Vignesh signs in again and sees the class, with its enrolment count.
    teacher = await loginAs('vignesh', 'teacher');
    const classes = (await teacher.get('/api/teacher/lookups').expect(200)).body.data.classes;
    expect(classes).toEqual([{ id: classId, name: 'C++ Batch A', subjectIds: [], studentCount: 4 }]);

    // 10–11. Whole class: every active enrolled student receives it; suspended and other students don't.
    const res = (await teacher.post(`/api/teacher/quizzes/${quizId}/assign`, { classId, ...window() }).expect(201)).body.data;
    expect(res).toMatchObject({ assigned: 3, skipped: 0 });
    expect((await QuizAssignment.findById(res.id).lean())!.studentIds.map(String).sort()).toEqual(ids(pupils).sort());
    for (const p of ['pupil1', 'pupil2', 'pupil3']) {
      const items = (await (await loginAs(p, 'student')).get('/api/student/quizzes').expect(200)).body.data.items;
      expect(items.map((i: { title: string }) => i.title)).toEqual(['C++ basics']);
    }
    for (const outsider of ['alpha.s1', 'beta.s1']) {
      expect((await (await loginAs(outsider, 'student')).get('/api/student/quizzes').expect(200)).body.data.items).toHaveLength(0);
    }

    // Duplicate assignment is refused.
    await teacher.post(`/api/teacher/quizzes/${quizId}/assign`, { classId, ...window() }).expect(409);
  });

  it('keeps a class’s teachers and subjects when it is renamed, archived and restored', async () => {
    const { vignesh } = await world();
    const admin = await loginAs('alpha.office', 'institution');
    const subjectId = (await admin.post('/api/institution/subjects', { name: 'C++ Programming' }).expect(201)).body.data.id as string;
    const classId = (await admin.post('/api/institution/classes', { name: 'C++ Batch B', teacherIds: [vignesh._id.toString()], subjectIds: [subjectId] }).expect(201)).body.data.id as string;
    const teacher = await loginAs('vignesh', 'teacher');
    const names = async () => (await teacher.get('/api/teacher/lookups').expect(200)).body.data.classes.map((c: { name: string }) => c.name);

    await admin.patch(`/api/institution/classes/${classId}`, { name: 'C++ Batch B (2026)' }).expect(200);
    await admin.patch(`/api/institution/classes/${classId}`, { status: 'archived' }).expect(200);
    expect(await names()).toEqual([]); // archived classes are not offered for new assignments
    await admin.patch(`/api/institution/classes/${classId}`, { status: 'active' }).expect(200);

    const klass = (await Class.findById(classId).lean())!;
    expect(klass.teacherIds.map(String)).toEqual([vignesh._id.toString()]);
    expect(klass.subjectIds.map(String)).toEqual([subjectId]);
    expect(await names()).toEqual(['C++ Batch B (2026)']);
    // Explicitly clearing teachers still works.
    await admin.patch(`/api/institution/classes/${classId}`, { teacherIds: [] }).expect(200);
    expect(await names()).toEqual([]);
  });

  it('explains empty classes and keeps institutions apart', async () => {
    const { w, vignesh, pupils } = await world();
    const admin = await loginAs('alpha.office', 'institution');
    const emptyId = (await admin.post('/api/institution/classes', { name: 'Empty batch', teacherIds: [vignesh._id.toString()] }).expect(201)).body.data.id as string;
    const teacher = await loginAs('vignesh', 'teacher');
    expect((await teacher.get('/api/teacher/lookups').expect(200)).body.data.classes).toEqual([{ id: emptyId, name: 'Empty batch', subjectIds: [], studentCount: 0 }]);
    const quizId = await publishedQuiz(teacher);
    const empty = await teacher.post(`/api/teacher/quizzes/${quizId}/assign`, { classId: emptyId, ...window() }).expect(400);
    expect(empty.body.error.message).toMatch(/no active students/);

    // Another institution cannot put Vignesh or these students into its classes…
    const otherAdmin = await loginAs('beta.office', 'institution');
    expect((await otherAdmin.post('/api/institution/classes', { name: 'Poach', teacherIds: [vignesh._id.toString()] }).expect(400)).body.error.message).toMatch(/teachers were not found/);
    await otherAdmin.put(`/api/institution/classes/${w.b.klass._id}/students`, { studentIds: [pupils[0]._id.toString()] }).expect(400);
    await otherAdmin.patch(`/api/institution/classes/${emptyId}`, { name: 'Hijack' }).expect(404);
    // …and Vignesh cannot assign to another institution's class, nor see it.
    await teacher.post(`/api/teacher/quizzes/${quizId}/assign`, { classId: w.b.klass._id.toString(), ...window() }).expect(404);
    // Teachers and students cannot manage classes.
    await teacher.post('/api/institution/classes', { name: 'Self-made', teacherIds: [vignesh._id.toString()] }).expect(403);
    await (await loginAs('pupil1', 'student')).get('/api/institution/classes').expect(403);
    expect(await Class.countDocuments({ name: { $in: ['Poach', 'Self-made'] } })).toBe(0);
  });
});
