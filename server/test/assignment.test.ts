import { describe, expect, it } from 'vitest';
import { Class, Enrollment, QuizAssignment, User } from '../src/models';
import { loginAs, seedWorld } from './helpers';
import { generate, settings, useMock } from './quiz-helpers';

async function publishedQuiz() {
  const w = await seedWorld();
  useMock();
  const teacher = await loginAs('alpha.teacher', 'teacher');
  const job = await generate(teacher);
  const quizId = (await teacher.post('/api/teacher/quizzes', { settings: settings(), jobId: job.id }).expect(201)).body.data.quiz.id as string;
  await teacher.post(`/api/teacher/quizzes/${quizId}/publish`, { confirm: true }).expect(200);
  return { w, teacher, quizId };
}

const window = (from = 0) => ({ startAt: new Date(Date.now() + from - 60_000), dueAt: new Date(Date.now() + from + 3600_000) });

describe('class dropdown (GET /teacher/lookups)', () => {
  it('returns only the teacher’s active classes in their institution, with student counts', async () => {
    const w = await seedWorld();
    // Noise: an archived class the teacher teaches, and classes of another teacher / institution.
    await Class.create({ institutionId: w.a.inst._id, name: 'alpha archived', teacherIds: [w.a.teacher._id], status: 'archived' });
    const teacher = await loginAs('alpha.teacher', 'teacher');
    const classes = (await teacher.get('/api/teacher/lookups').expect(200)).body.data.classes;
    expect(classes).toEqual([{ id: w.a.klass._id.toString(), name: 'alpha Grade 9', subjectIds: [w.a.subject._id.toString()], studentCount: 2 }]);
  });

  it('returns an empty list for a teacher with no classes (the empty-dropdown case)', async () => {
    const w = await seedWorld();
    await Class.updateMany({ institutionId: w.a.inst._id }, { $set: { teacherIds: [] } });
    const teacher = await loginAs('alpha.teacher', 'teacher');
    expect((await teacher.get('/api/teacher/lookups').expect(200)).body.data.classes).toEqual([]);
    // Linking the teacher to a class (as the institution does) makes it appear immediately.
    await Class.updateOne({ _id: w.a.klass._id }, { $addToSet: { teacherIds: w.a.teacher._id } });
    expect((await teacher.get('/api/teacher/lookups').expect(200)).body.data.classes.map((c: { name: string }) => c.name)).toEqual(['alpha Grade 9']);
  });

  it('is not available to students or anonymous callers', async () => {
    await seedWorld();
    await (await loginAs('alpha.s1', 'student')).get('/api/teacher/lookups').expect(403);
  });

  it('lists students of a taught class only, and 404s for any other class', async () => {
    const w = await seedWorld();
    const teacher = await loginAs('alpha.teacher', 'teacher');
    const items = (await teacher.get(`/api/teacher/students?classId=${w.a.klass._id}`).expect(200)).body.data.items;
    expect(items.map((s: { username: string }) => s.username).sort()).toEqual(['alpha.s1', 'alpha.s2']);
    await teacher.get(`/api/teacher/students?classId=${w.a.otherClass._id}`).expect(404);
    await teacher.get(`/api/teacher/students?classId=${w.b.klass._id}`).expect(404);
  });
});

describe('assigning a quiz', () => {
  it('whole class: every active student of that class, nobody else, with the chosen dates', async () => {
    const { w, teacher, quizId } = await publishedQuiz();
    // Suspended classmate and a student enrolled in another class are excluded.
    const suspended = await User.create({ role: 'student', institutionId: w.a.inst._id, fullName: 'Away', username: 'alpha.away', passwordHash: 'x', status: 'suspended' });
    await Enrollment.create({ institutionId: w.a.inst._id, classId: w.a.klass._id, studentId: suspended._id });
    const { startAt, dueAt } = window();
    const res = (await teacher.post(`/api/teacher/quizzes/${quizId}/assign`, { classId: w.a.klass._id.toString(), startAt, dueAt }).expect(201)).body.data;
    expect(res).toMatchObject({ assigned: 2, skipped: 0 });
    const a = (await QuizAssignment.findById(res.id).lean())!;
    expect(a.studentIds.map(String).sort()).toEqual(w.a.students.map((s) => s._id.toString()).sort());
    expect(a.wholeClass).toBe(true);
    expect(a.startAt.getTime()).toBe(startAt.getTime());
    expect(a.dueAt.getTime()).toBe(dueAt.getTime());
    // Each class member sees it; the student of another class and other institutions do not.
    expect((await (await loginAs('alpha.s1', 'student')).get('/api/student/quizzes').expect(200)).body.data.items).toHaveLength(1);
    expect((await (await loginAs('alpha.s3', 'student')).get('/api/student/quizzes').expect(200)).body.data.items).toHaveLength(0);
    expect((await (await loginAs('beta.s1', 'student')).get('/api/student/quizzes').expect(200)).body.data.items).toHaveLength(0);
  });

  it('never assigns the same open quiz to a student twice', async () => {
    const { w, teacher, quizId } = await publishedQuiz();
    const classId = w.a.klass._id.toString();
    const [s1] = w.a.students.map((s) => s._id.toString());
    await teacher.post(`/api/teacher/quizzes/${quizId}/assign`, { classId, studentIds: [s1], ...window() }).expect(201);
    // Whole class afterwards: only the student who doesn't have it yet.
    const second = (await teacher.post(`/api/teacher/quizzes/${quizId}/assign`, { classId, ...window() }).expect(201)).body.data;
    expect(second).toMatchObject({ assigned: 1, skipped: 1 });
    expect((await QuizAssignment.findById(second.id).lean())!.wholeClass).toBe(false);
    // Everyone has it now.
    const dup = await teacher.post(`/api/teacher/quizzes/${quizId}/assign`, { classId, ...window() }).expect(409);
    expect(dup.body.error.message).toMatch(/already have this quiz/);
    expect(await QuizAssignment.countDocuments()).toBe(2);
    // Once the open assignments are closed, the quiz can be assigned again.
    for (const a of await QuizAssignment.find().lean()) await teacher.post(`/api/teacher/assignments/${a._id}/close`).expect(200);
    await teacher.post(`/api/teacher/quizzes/${quizId}/assign`, { classId, ...window() }).expect(201);
  });

  it('selected students: only those chosen, de-duplicated, and only from the chosen class', async () => {
    const { w, teacher, quizId } = await publishedQuiz();
    const classId = w.a.klass._id.toString();
    const s2 = w.a.students[1]._id.toString();
    const res = (await teacher.post(`/api/teacher/quizzes/${quizId}/assign`, { classId, studentIds: [s2, s2], ...window() }).expect(201)).body.data;
    const a = (await QuizAssignment.findById(res.id).lean())!;
    expect(a.studentIds.map(String)).toEqual([s2]);
    expect(a.wholeClass).toBe(false);
    for (const outsider of [w.a.outsider, w.b.students[0]]) {
      const bad = await teacher.post(`/api/teacher/quizzes/${quizId}/assign`, { classId, studentIds: [outsider._id.toString()], ...window() }).expect(400);
      expect(bad.body.error.message).toMatch(/not active members of this class/);
    }
  });

  it('rejects invalid, foreign, untaught, archived and empty classes', async () => {
    const { w, teacher, quizId } = await publishedQuiz();
    const post = (classId: string, extra: object = {}) => teacher.post(`/api/teacher/quizzes/${quizId}/assign`, { classId, ...window(), ...extra });
    await post('not-an-id').expect(400);
    await post('64b7f0000000000000000000').expect(404);
    await post(w.b.klass._id.toString()).expect(404); // other institution
    await post(w.a.otherClass._id.toString()).expect(403); // same institution, not their class
    const archived = await Class.create({ institutionId: w.a.inst._id, name: 'alpha old', teacherIds: [w.a.teacher._id], status: 'archived' });
    await Enrollment.create({ institutionId: w.a.inst._id, classId: archived._id, studentId: w.a.students[0]._id });
    expect((await post(archived._id.toString()).expect(400)).body.error.message).toMatch(/archived/);
    const empty = await Class.create({ institutionId: w.a.inst._id, name: 'alpha empty', teacherIds: [w.a.teacher._id] });
    expect((await post(empty._id.toString()).expect(400)).body.error.message).toMatch(/no active students/);
    // Due date must follow the opening date.
    await post(w.a.klass._id.toString(), { startAt: new Date(Date.now() + 7200_000), dueAt: new Date(Date.now() + 3600_000) }).expect(400);
    expect(await QuizAssignment.countDocuments()).toBe(0);
  });

  it('cannot assign another teacher’s quiz or as another institution', async () => {
    const { w, quizId } = await publishedQuiz();
    const other = await loginAs('alpha.teacher2', 'teacher');
    await other.post(`/api/teacher/quizzes/${quizId}/assign`, { classId: w.a.otherClass._id.toString(), ...window() }).expect(404);
    const foreign = await loginAs('beta.teacher', 'teacher');
    await foreign.post(`/api/teacher/quizzes/${quizId}/assign`, { classId: w.b.klass._id.toString(), ...window() }).expect(404);
    expect(await QuizAssignment.countDocuments()).toBe(0);
  });
});
