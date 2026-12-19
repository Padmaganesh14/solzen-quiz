import { afterEach, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { AIUsageLog, ConceptMastery, Institution, PracticeSession, QuizAttempt, Recommendation, ReviewItem, XpEvent } from '../src/models';
import { MockGenerator, setGenerator } from '../src/services/ai/generator';
import { addDays, dayKey, onAttemptGraded } from '../src/services/gamification';
import { onAttemptGradedLearning, recomputeMastery } from '../src/services/learning';
import { gradedAttempt, makeVersion } from './gamification-helpers';
import { loginAs, seedWorld } from './helpers';
import { publishedAssignment, useMock } from './quiz-helpers';

type Side = Awaited<ReturnType<typeof seedWorld>>['a'];
const today = () => dayKey(new Date(), 'Asia/Kolkata');

/** A graded attempt run through both post-grading hooks, as finalize() does. */
async function graded(side: Side, studentId: Types.ObjectId, opts: Parameters<typeof gradedAttempt>[2] = {}) {
  const r = await gradedAttempt(side, studentId, opts);
  await onAttemptGradedLearning(r.attempt);
  await onAttemptGraded(r.attempt);
  return r;
}

afterEach(() => setGenerator(null));

describe('academic mastery', () => {
  it('updates after every graded attempt through the API and drives weak topics everywhere', async () => {
    useMock();
    const w = await seedWorld();
    const teacher = await loginAs('alpha.teacher', 'teacher');
    const { assignmentId } = await publishedAssignment(teacher, w.a.klass._id.toString());
    const student = await loginAs('alpha.s1', 'student');
    const start = await student.post(`/api/student/quizzes/${assignmentId}/start`);
    const attemptId = start.body.data.attemptId;
    // Answer nothing correctly: every question wrong.
    const attempt = await QuizAttempt.findById(attemptId).lean();
    const { QuizVersion } = await import('../src/models');
    const v = (await QuizVersion.findById(attempt!.quizVersionId).lean())!;
    for (const q of v.questions) await student.put(`/api/student/attempts/${attemptId}/answers`, { questionId: q.qid, selectedOptionId: q.options.find((o) => o.id !== q.correctOptionId)!.id }).expect(200);
    await student.post(`/api/student/attempts/${attemptId}/submit`).expect(200);

    const rows = await ConceptMastery.find({ studentId: w.a.students[0]._id }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ topic: 'Linear equations', mastery: 0, answered: v.questions.length, correct: 0 });
    const mine = (await student.get('/api/student/mastery').expect(200)).body.data;
    expect(mine.weakTopics.map((t: { topic: string }) => t.topic)).toEqual(['Linear equations']);
    // The same source feeds student, teacher and institution progress views.
    expect((await student.get('/api/student/progress').expect(200)).body.data.progress.revisionTopics).toEqual(['Linear equations']);
    expect((await teacher.get(`/api/teacher/students/${w.a.students[0]._id}/progress`).expect(200)).body.data.progress.revisionTopics).toEqual(['Linear equations']);
    const inst = await loginAs('alpha.office', 'institution');
    expect((await inst.get(`/api/institution/students/${w.a.students[0]._id}/progress`).expect(200)).body.data.progress.revisionTopics).toEqual(['Linear equations']);
    const report = (await inst.get('/api/institution/reports/mastery').expect(200)).body.data.items;
    expect(report[0]).toMatchObject({ topic: 'Linear equations', averageMastery: 0, students: 1, weakStudents: 1 });
    const beta = await loginAs('beta.office', 'institution');
    expect((await beta.get('/api/institution/reports/mastery').expect(200)).body.data.items).toEqual([]);
  });

  it('is an idempotent full recompute with recent answers weighted more', async () => {
    const w = await seedWorld();
    const sid = w.a.students[0]._id;
    const { version } = await makeVersion(w.a, ['Medium', 'Medium', 'Medium', 'Medium'], 'Fractions');
    await graded(w.a, sid, { version, correct: [false, false, false, false], submittedAt: new Date(Date.now() - 2 * 86_400_000) });
    await graded(w.a, sid, { version, correct: [true, true, true, true], submittedAt: new Date(Date.now() - 86_400_000) });
    const first = await ConceptMastery.findOne({ studentId: sid }).lean();
    expect(first!.mastery).toBeCloseTo(0.68359375, 6); // 0,0,0,0 then 1,1,1,1
    expect(first!.answered).toBe(8);
    await recomputeMastery(w.a.inst._id, sid);
    await recomputeMastery(w.a.inst._id, sid);
    const again = await ConceptMastery.find({ studentId: sid }).lean();
    expect(again).toHaveLength(1);
    expect(again[0].mastery).toBe(first!.mastery);
  });
});

describe('adaptive practice', () => {
  it('serves only the caller’s institution and closed quizzes, adapts difficulty, earns XP once and never touches mastery or results', async () => {
    const w = await seedWorld();
    const sid = w.a.students[0]._id;
    await makeVersion(w.a, ['Easy', 'Medium', 'Hard', 'Easy', 'Medium', 'Hard'], 'Fractions');
    const betaVersion = await makeVersion(w.b, ['Easy', 'Medium', 'Hard'], 'Fractions');
    // An open assignment's questions must not appear in practice.
    const openOne = await gradedAttempt(w.a, w.a.students[1]._id, { difficulties: ['Medium'], topic: 'Secret topic', open: true });
    await graded(w.a, sid, { difficulties: ['Medium', 'Medium', 'Medium'], topic: 'Fractions', correct: [false, false, true] });
    const masteryBefore = await ConceptMastery.find({ studentId: sid }).lean();
    const attemptsBefore = await QuizAttempt.find({ studentId: sid }).lean();
    const xpBefore = await XpEvent.countDocuments({ studentId: sid });

    const student = await loginAs('alpha.s1', 'student');
    const { id } = (await student.post('/api/student/practice', { questionCount: 4 }).expect(201)).body.data;
    expect((await student.post('/api/student/practice', { questionCount: 4 }).expect(201)).body.data.id).toBe(id); // resumes
    const hashesSeen: string[] = [];
    let view = (await student.get(`/api/student/practice/${id}`).expect(200)).body.data.session;
    expect(view.items[0].result).toBeUndefined();
    expect(JSON.stringify(view)).not.toMatch(/correctOptionId|misconceptionTag/);
    let rewards = null;
    for (let i = 0; i < view.targetCount; i++) {
      const before = view.currentDifficulty;
      const s = await PracticeSession.findById(id).lean();
      const item = s!.items[i];
      hashesSeen.push(item.questionHash);
      const right = i % 2 === 0;
      const res = (await student.post(`/api/student/practice/${id}/answer`, { index: i, selectedOptionId: right ? item.correctOptionId : 'B' }).expect(200)).body.data;
      expect(res.result.isCorrect).toBe(right);
      view = res.session;
      if (i < view.targetCount - 1) expect(view.currentDifficulty).toBe(right ? (before === 'Hard' ? 'Hard' : before === 'Easy' ? 'Medium' : 'Hard') : before === 'Easy' ? 'Easy' : before === 'Hard' ? 'Medium' : 'Easy');
      rewards = res.rewards;
    }
    expect(view.status).toBe('completed');
    expect(rewards).toBeTruthy();
    expect(rewards.xpGained).toBeGreaterThan(0);
    // Double answer is refused; XP for the session is awarded once.
    await student.post(`/api/student/practice/${id}/answer`, { index: 0, selectedOptionId: 'A' }).expect(409);
    expect(await XpEvent.countDocuments({ studentId: sid, sourceType: 'practice' })).toBe(2);

    const betaHashes = betaVersion.version.questions.map((q) => q.questionHash);
    const secretHash = openOne.version.questions[0].questionHash;
    expect(hashesSeen.some((h) => betaHashes.includes(h) || h === secretHash)).toBe(false);
    expect(new Set(hashesSeen).size).toBe(hashesSeen.length);

    // Mastery and graded attempts are unchanged by practice.
    expect((await ConceptMastery.find({ studentId: sid }).lean()).map((m) => [m.topic, m.mastery, m.answered])).toEqual(masteryBefore.map((m) => [m.topic, m.mastery, m.answered]));
    expect((await QuizAttempt.find({ studentId: sid }).lean()).map((a) => [a.percentage, a.score])).toEqual(attemptsBefore.map((a) => [a.percentage, a.score]));
    expect(await XpEvent.countDocuments({ studentId: sid })).toBeGreaterThan(xpBefore);

    // Another student (or tenant) cannot see or answer the session.
    const other = await loginAs('alpha.s2', 'student');
    await other.get(`/api/student/practice/${id}`).expect(404);
    const beta = await loginAs('beta.s1', 'student');
    await beta.post(`/api/student/practice/${id}/answer`, { index: 0, selectedOptionId: 'A' }).expect(404);
  });
});

describe('spaced repetition and flashcards', () => {
  it('schedules missed questions, grades reviews on the server with SM-2 and rejects double answers', async () => {
    const w = await seedWorld();
    const sid = w.a.students[0]._id;
    const { attempt } = await graded(w.a, sid, { correct: [false, true, false], topic: 'Ratios' });
    await onAttemptGradedLearning(attempt); // re-run: still one item per miss, no extra lapse
    const items = await ReviewItem.find({ studentId: sid }).lean();
    expect(items).toHaveLength(2);
    expect(items.every((i) => i.dueDay === addDays(today(), 1) && i.lapses === 0)).toBe(true);

    const student = await loginAs('alpha.s1', 'student');
    expect((await student.get('/api/student/reviews/due').expect(200)).body.data.total).toBe(0);
    await ReviewItem.updateMany({ studentId: sid }, { dueDay: today() });
    const due = (await student.get('/api/student/reviews/due').expect(200)).body.data;
    expect(due.total).toBe(2);
    expect(JSON.stringify(due)).not.toMatch(/correctOptionId|explanation/);
    const r = await student.post(`/api/student/reviews/${due.items[0].id}/answer`, { selectedOptionId: 'A' }).expect(200);
    expect(r.body.data).toMatchObject({ isCorrect: true, correctOptionId: 'A', intervalDays: 1, nextDueDay: addDays(today(), 1) });
    await student.post(`/api/student/reviews/${due.items[0].id}/answer`, { selectedOptionId: 'A' }).expect(409);
    const beta = await loginAs('beta.s1', 'student');
    await beta.post(`/api/student/reviews/${due.items[1].id}/answer`, { selectedOptionId: 'A' }).expect(404);

    // Flashcards: "don't know" schedules a new card; "know" on an unscheduled card is a no-op.
    await makeVersion(w.a, ['Easy', 'Easy'], 'Percentages');
    const cards = (await student.get('/api/student/flashcards?topic=Percentages').expect(200)).body.data.items;
    expect(cards.length).toBe(2);
    expect(cards[0].back).toBeTruthy();
    expect((await student.post(`/api/student/flashcards/${cards[0].id}/grade`, { known: true }).expect(200)).body.data.scheduled).toBe(false);
    expect((await student.post(`/api/student/flashcards/${cards[1].id}/grade`, { known: false }).expect(200)).body.data.scheduled).toBe(true);
    expect(await ReviewItem.countDocuments({ studentId: sid })).toBe(3);
    await beta.post(`/api/student/flashcards/${cards[1].id}/grade`, { known: false }).expect(404);
  });

  it('hides reviews and flashcards from quizzes that are still open', async () => {
    const w = await seedWorld();
    const sid = w.a.students[0]._id;
    await graded(w.a, sid, { correct: [false, false, false], topic: 'Locked', open: true });
    await ReviewItem.updateMany({ studentId: sid }, { dueDay: today() });
    const student = await loginAs('alpha.s1', 'student');
    expect((await student.get('/api/student/reviews/due').expect(200)).body.data.total).toBe(0);
    expect((await student.get('/api/student/flashcards?topic=Locked').expect(200)).body.data.items).toHaveLength(0);
  });
});

describe('revision from mistakes', () => {
  it('uses mistakes first, then the approved bank, and never calls the AI when there are too few', async () => {
    const mock = useMock();
    const w = await seedWorld();
    const sid = w.a.students[0]._id;
    const student = await loginAs('alpha.s1', 'student');
    await student.post('/api/student/revision', {}).expect(400); // no mistakes yet

    await graded(w.a, sid, { correct: [false, false, true], topic: 'Ratios' });
    await makeVersion(w.a, ['Easy'], 'Ratios'); // one more approved question in the topic
    const calls = mock.calls;
    const { id } = (await student.post('/api/student/revision', { questionCount: 8 }).expect(201)).body.data;
    const s = (await PracticeSession.findById(id).lean())!;
    // 2 mistakes + the 2 other approved questions in the topic, all from published quizzes.
    expect(s.items).toHaveLength(4);
    expect(s.items.every((i) => i.quizVersionId && !i.bankQuestionId)).toBe(true);
    const view = (await student.get(`/api/student/practice/${id}`).expect(200)).body.data.session;
    expect(view.warnings).toEqual(['There are only 4 approved questions to revise on Ratios right now. Your teacher can add more.']);
    expect(mock.calls).toBe(calls);
    expect(await AIUsageLog.countDocuments({ feature: 'revision_generation' })).toBe(0);
  });

  it('withholds unapproved AI questions left over from older sessions and reviews', async () => {
    const mock = useMock();
    const w = await seedWorld();
    const sid = w.a.students[0]._id;
    await graded(w.a, sid, { correct: [false, true, true], topic: 'Ratios' });
    const student = await loginAs('alpha.s1', 'student');
    const { id } = (await student.post('/api/student/revision', {}).expect(201)).body.data;
    const before = (await PracticeSession.findById(id).lean())!;
    const old = { ...before.items[0], questionHash: 'old-ai', question: 'Unapproved AI question', quizVersionId: null, qid: null, bankQuestionId: new Types.ObjectId() };
    await PracticeSession.updateOne({ _id: id }, { $push: { items: old }, $set: { targetCount: before.items.length + 1 } });
    const seen = (await student.get(`/api/student/practice/${id}`).expect(200)).body.data.session;
    expect(seen.items).toHaveLength(before.items.length);
    expect(seen.targetCount).toBe(before.items.length);
    expect(JSON.stringify(seen)).not.toContain('Unapproved');

    const review = (await ReviewItem.findOne({ studentId: sid }).lean())!;
    const { _id, ...copy } = review;
    await ReviewItem.create({ ...copy, questionHash: 'old-ai', question: 'Unapproved AI question', quizVersionId: null, qid: null, bankQuestionId: new Types.ObjectId(), dueDay: today() });
    expect(JSON.stringify((await student.get('/api/student/reviews/due').expect(200)).body.data)).not.toContain('Unapproved');
    expect(JSON.stringify((await student.get('/api/student/flashcards').expect(200)).body.data)).not.toContain('Unapproved');
    expect(await ReviewItem.countDocuments({ studentId: sid, questionHash: 'old-ai' })).toBe(1); // kept, not served
    expect(mock.calls).toBe(0);
  });
});

describe('study plan and recommendations', () => {
  it('builds a weekly plan from deadlines, reviews and weak topics', async () => {
    useMock();
    const w = await seedWorld();
    const sid = w.a.students[0]._id;
    await graded(w.a, sid, { correct: [false, false, false], topic: 'Fractions' });
    const teacher = await loginAs('alpha.teacher', 'teacher');
    await publishedAssignment(teacher, w.a.klass._id.toString());
    const student = await loginAs('alpha.s1', 'student');
    const plan = (await student.get('/api/student/study-plan').expect(200)).body.data;
    expect(plan.days).toHaveLength(7);
    const all = plan.days.flatMap((d: { items: Array<{ kind: string; title: string }> }) => d.items);
    expect(all.some((i: { kind: string }) => i.kind === 'assignment')).toBe(true);
    expect(all.some((i: { kind: string }) => i.kind === 'review')).toBe(true);
    expect(all.some((i: { title: string }) => i.title === 'Practise Fractions')).toBe(true);
  });

  it('caches one recommendation per student per day, sends no personal data and falls back without AI', async () => {
    const mock = new MockGenerator();
    setGenerator(mock);
    const w = await seedWorld();
    const sid = w.a.students[0]._id;
    await graded(w.a, sid, { correct: [false, false, true], topic: 'Fractions' });
    const student = await loginAs('alpha.s1', 'student');
    const r1 = (await student.get('/api/student/recommendations').expect(200)).body.data;
    const r2 = (await student.get('/api/student/recommendations').expect(200)).body.data;
    expect(r1).toEqual(r2);
    expect(r1.source).toBe('ai');
    expect(mock.adviceCalls).toBe(1);
    const prompt = JSON.stringify(mock.advicePrompts);
    for (const pii of [w.a.students[0].fullName, w.a.students[0].username, sid.toString(), w.a.inst.name, w.a.inst._id.toString(), '@']) expect(prompt).not.toContain(pii);
    expect(prompt).toContain('Fractions');
    expect(await AIUsageLog.countDocuments({ feature: 'recommendation' })).toBe(1);

    // Class recommendation for the teacher; tenancy enforced.
    const teacher = await loginAs('alpha.teacher', 'teacher');
    const c = (await teacher.get(`/api/teacher/classes/${w.a.klass._id}/recommendations`).expect(200)).body.data;
    expect(c.text).toBeTruthy();
    const classPrompt = JSON.stringify(mock.advicePrompts[1]);
    for (const s of w.a.students) expect(classPrompt).not.toContain(s.fullName);
    await (await loginAs('beta.teacher', 'teacher')).get(`/api/teacher/classes/${w.a.klass._id}/recommendations`).expect(404);
    await (await loginAs('alpha.teacher2', 'teacher')).get(`/api/teacher/classes/${w.a.klass._id}/recommendations`).expect(403);

    // Not configured (or failing): rule-based fallback, still cached.
    setGenerator({ ...mock, configured: false, model: 'none', temperature: null, generate: mock.generate.bind(mock), advise: mock.advise.bind(mock), feedback: mock.feedback.bind(mock), solve: mock.solve.bind(mock) });
    await Recommendation.deleteMany({});
    const fb = (await student.get('/api/student/recommendations').expect(200)).body.data;
    expect(fb.source).toBe('fallback');
    expect(fb.text).toMatch(/Fractions/);
    expect(mock.adviceCalls).toBe(2);
  });
});

describe('misconceptions and class mastery', () => {
  it('shows the most chosen misconceptions per class and topic to the class teacher only', async () => {
    const w = await seedWorld();
    const [s1, s2] = w.a.students;
    const { version } = await makeVersion(w.a, ['Medium', 'Medium', 'Medium'], 'Ratios');
    await graded(w.a, s1._id, { version, correct: [false, false, true] });
    await graded(w.a, s2._id, { version, correct: [false, true, true] });
    const teacher = await loginAs('alpha.teacher', 'teacher');
    const rows = (await teacher.get(`/api/teacher/analytics/misconceptions?classId=${w.a.klass._id}`).expect(200)).body.data.items;
    expect(rows[0]).toMatchObject({ tag: 'off by one', topic: 'Ratios', count: 3, students: 2 });
    const mastery = (await teacher.get(`/api/teacher/classes/${w.a.klass._id}/mastery`).expect(200)).body.data;
    expect(mastery.topics[0]).toMatchObject({ topic: 'Ratios', students: 2 });
    expect(mastery.students.find((s: { studentId: string }) => s.studentId === s1._id.toString()).weakTopics).toEqual(['Ratios']);

    await (await loginAs('alpha.teacher2', 'teacher')).get(`/api/teacher/analytics/misconceptions?classId=${w.a.klass._id}`).expect(403);
    const betaTeacher = await loginAs('beta.teacher', 'teacher');
    await betaTeacher.get(`/api/teacher/analytics/misconceptions?classId=${w.a.klass._id}`).expect(404);
    await betaTeacher.get(`/api/teacher/classes/${w.a.klass._id}/mastery`).expect(404);
    expect((await betaTeacher.get('/api/teacher/analytics/misconceptions').expect(200)).body.data.items).toEqual([]);
  });

  it('keeps misconception tags in the teacher bank but never sends them to students', async () => {
    useMock();
    const w = await seedWorld();
    const teacher = await loginAs('alpha.teacher', 'teacher');
    const { quizId, assignmentId, job } = await publishedAssignment(teacher, w.a.klass._id.toString());
    expect((job.questions[0] as unknown as { options: Array<{ misconceptionTag?: string }> }).options.some((o) => o.misconceptionTag)).toBe(true);
    const quiz = (await teacher.get(`/api/teacher/quizzes/${quizId}`).expect(200)).body.data;
    expect(JSON.stringify(quiz)).toContain('misconceptionTag');
    const student = await loginAs('alpha.s1', 'student');
    const start = await student.post(`/api/student/quizzes/${assignmentId}/start`);
    const view = await student.get(`/api/student/attempts/${start.body.data.attemptId}`).expect(200);
    expect(JSON.stringify(view.body.data)).not.toContain('misconceptionTag');
    await student.post(`/api/student/attempts/${start.body.data.attemptId}/submit`).expect(200);
    const result = await student.get(`/api/student/attempts/${start.body.data.attemptId}/result`).expect(200);
    expect(JSON.stringify(result.body.data)).not.toContain('misconceptionTag');
  });
});
