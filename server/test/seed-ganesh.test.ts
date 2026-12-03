/**
 * Runs the Ganesh demo seed against an institution set up like the real one (one teacher, one
 * student, one class, a quiz of their own) and checks every showcased feature through the APIs.
 */
import { describe, expect, it } from 'vitest';
import { Class, Institution, Quiz, QuizAttempt, QuizVersion, User } from '../src/models';
import { hashPassword } from '../src/services/accounts';
import { DEMO_MARK, seedGanesh } from '../src/scripts/seed-ganesh';
import { loginAs, PASSWORD, seedWorld } from './helpers';

const DEMO_PASSWORD = 'Ganesh@123';

async function ganeshWorld() {
  await seedWorld(); // another institution, to check isolation
  // Like the real record: inserted directly, so it has no code and no settings.
  const { insertedId } = await Institution.collection.insertOne({ name: 'Ganesh Institution', status: 'active', createdAt: new Date(), updatedAt: new Date() });
  const inst = { _id: insertedId };
  const passwordHash = await hashPassword(PASSWORD);
  const teacher = await User.create({ role: 'teacher', institutionId: inst._id, fullName: 'Vignesh', username: 'teacher2007', passwordHash });
  const student = await User.create({ role: 'student', institutionId: inst._id, fullName: 'Ganesh', username: 'ganesh2007', passwordHash });
  await User.create({ role: 'institution', institutionId: inst._id, fullName: 'padmaganesh', username: 'ganesh_institution', passwordHash });
  const klass = await Class.create({ institutionId: inst._id, name: 'GRADE 11', teacherIds: [teacher._id] });
  const { Enrollment } = await import('../src/models');
  await Enrollment.create({ institutionId: inst._id, classId: klass._id, studentId: student._id });
  return { inst, teacher, student, klass };
}

describe('Ganesh demo seed', () => {
  it('adds a complete, consistent demo without touching existing accounts', async () => {
    const { inst, teacher, student } = await ganeshWorld();
    const before = await User.find({ institutionId: inst._id }).select('username passwordHash').lean();

    const result = await seedGanesh({ password: DEMO_PASSWORD });
    expect(result.created).toBe(true);
    // Run-once.
    expect((await seedGanesh({ password: DEMO_PASSWORD })).created).toBe(false);

    // Existing accounts keep their passwords; new ones use the demo password.
    for (const u of before) expect((await User.findOne({ username: u.username }).select('+passwordHash').lean())!.passwordHash).toBe(u.passwordHash);
    expect(await User.countDocuments({ institutionId: inst._id, role: 'teacher' })).toBe(3);
    expect(await User.countDocuments({ institutionId: inst._id, role: 'student' })).toBe(25);
    await loginAs('priya.raman', 'teacher', DEMO_PASSWORD);

    // Every quiz: 10–15 questions, four options, exactly one valid answer, explanation, no duplicates.
    const versions = await QuizVersion.find({ institutionId: inst._id }).lean();
    expect(versions).toHaveLength(16);
    for (const v of versions) {
      expect(v.questions.length).toBeGreaterThanOrEqual(10);
      expect(v.questions.length).toBeLessThanOrEqual(15);
      expect(new Set(v.questions.map((q) => q.questionHash)).size).toBe(v.questions.length);
      for (const q of v.questions) {
        expect(q.options).toHaveLength(4);
        expect(q.options.filter((o) => o.id === q.correctOptionId)).toHaveLength(1);
        expect(q.explanation.length).toBeGreaterThanOrEqual(20);
        expect(q.options.find((o) => o.id === q.correctOptionId)!.misconceptionTag).toBeFalsy();
      }
    }
    expect(await Quiz.countDocuments({ institutionId: inst._id, 'source.summary': DEMO_MARK })).toBe(16);

    // The demo student sees every quiz state.
    const s = await loginAs('ganesh2007', 'student');
    const items = (await s.get('/api/student/quizzes').expect(200)).body.data.items as Array<{ title: string; status: string; durationMinutes: number }>;
    const count = (st: string) => items.filter((i) => i.status === st).length;
    expect(count('completed')).toBe(8);
    expect(count('retake_available')).toBe(1);
    expect(count('missed')).toBe(1);
    expect(count('available')).toBe(4);
    expect(count('upcoming')).toBe(2);
    expect(items.find((i) => i.title === 'OOP Assessment (C++)')).toMatchObject({ durationMinutes: 30 });

    // Results with feedback and explanations.
    const attempt = (await QuizAttempt.findOne({ studentId: student._id, status: 'submitted' }).sort({ submittedAt: 1 }).lean())!;
    const res = (await s.get(`/api/student/attempts/${attempt._id}/result`).expect(200)).body.data;
    expect(res.questions[0].feedback.explanation).toBeTruthy();
    expect(res.attempt.timeTakenSeconds).toBeGreaterThan(0);

    // Gamification, mastery, reviews, flashcards, practice, study plan, notifications: all from records.
    const gam = (await s.get('/api/student/gamification').expect(200)).body.data;
    expect(gam.enabled).toBe(true);
    expect(gam.level.xpTotal).toBeGreaterThan(0);
    expect(gam.level.level).toBeGreaterThanOrEqual(2);
    expect(gam.streak.current).toBeGreaterThanOrEqual(3);
    expect(gam.missions.length).toBeGreaterThan(0);
    // Weekly XP chart: seven days ending today, totals from the XP ledger.
    expect(gam.weekXp).toHaveLength(7);
    expect(gam.weekXp[6].day).toBe(gam.today);
    expect(gam.weekXp.reduce((t: number, d: { xp: number }) => t + d.xp, 0)).toBeGreaterThan(0);
    // Today's Problem of the Day: one answer, feedback with the key, explanation and XP actually earned.
    const potd = gam.dailyProblem;
    expect(potd.available).toBe(true);
    expect(JSON.stringify(potd)).not.toMatch(/correctOptionId|explanation/);
    const answered = (await s.post('/api/student/daily-problem', { dailyProblemId: potd.id, selectedOptionId: potd.options[0].id }).expect(200)).body.data;
    expect(answered.alreadyAnswered).toBe(false);
    expect(answered.problem.result.correctOptionId).toBeTruthy();
    expect(answered.problem.result.explanation).toBeTruthy();
    // XP for the answer itself, straight from the ledger (mission or level rewards it triggers are separate).
    const { DailyProblemResponse, XpEvent } = await import('../src/models');
    const response = (await DailyProblemResponse.findOne({ studentId: student._id, dailyProblemId: potd.id }).lean())!;
    const ledger = (await XpEvent.find({ studentId: student._id, sourceType: 'daily_problem', sourceId: response._id }).lean()).reduce((t, e) => t + e.amount, 0);
    expect(ledger).toBeGreaterThan(0);
    expect(answered.problem.result.xpEarned).toBe(ledger);
    expect(answered.rewards.xpGained).toBeGreaterThanOrEqual(ledger);
    const again = (await s.post('/api/student/daily-problem', { dailyProblemId: potd.id, selectedOptionId: potd.options[1].id }).expect(200)).body.data;
    expect(again.alreadyAnswered).toBe(true);
    expect(again.problem.result.selectedOptionId).toBe(potd.options[0].id); // the first answer stands
    expect((await s.get('/api/student/gamification').expect(200)).body.data.dailyProblem.result.xpEarned).toBe(ledger);
    expect((await s.get('/api/student/badges').expect(200)).body.data.items.some((b: { earned?: boolean; earnedAt?: string }) => b.earned || b.earnedAt)).toBe(true);
    const mastery = (await s.get('/api/student/mastery').expect(200)).body.data;
    expect(mastery.items.length).toBeGreaterThan(10);
    expect(mastery.weakTopics.length).toBeGreaterThan(0);
    expect((await s.get('/api/student/reviews/due').expect(200)).body.data.total).toBeGreaterThan(0);
    expect((await s.get('/api/student/flashcards').expect(200)).body.data.items.length).toBeGreaterThan(0);
    expect((await s.get('/api/student/study-plan').expect(200)).body.data).toBeTruthy();
    const progress = (await s.get('/api/student/progress').expect(200)).body.data.progress;
    expect(progress.subjects.length).toBeGreaterThanOrEqual(8);
    // Study time and accuracy come from the submitted attempts.
    const mine = await QuizAttempt.find({ studentId: student._id, status: 'submitted' }).lean();
    const correct = mine.reduce((t, a) => t + a.correctCount, 0);
    const answeredCount = mine.reduce((t, a) => t + a.correctCount + a.incorrectCount, 0);
    expect(progress.answers.correct).toBe(correct);
    expect(progress.accuracy).toBeCloseTo((correct / answeredCount) * 100, 5);
    const expectedSeconds = mine.reduce((t, a) => t + Math.round((Math.min(a.submittedAt!.getTime(), a.deadlineAt.getTime()) - a.startedAt.getTime()) / 1000), 0);
    expect(progress.studySeconds).toBe(expectedSeconds);
    expect(progress.studySeconds).toBeGreaterThan(0);
    expect((await s.get('/api/notifications').expect(200)).body.data.items.length).toBeGreaterThan(0);

    // An open examination starts with the server-side duration.
    const exam = items.find((i) => i.title === 'C Programming Basics: Functions and Arrays') as unknown as { id: string };
    const started = (await s.post(`/api/student/quizzes/${exam.id}/start`, { sessionKey: 'k'.repeat(32), acceptInstructions: true }).expect(201)).body.data;
    expect(started.remainingMs).toBeGreaterThan(14 * 60_000);
    expect(started.remainingMs).toBeLessThanOrEqual(15 * 60_000);

    // Students differ: a spread of averages across the class.
    const avgs = await QuizAttempt.aggregate([{ $match: { institutionId: inst._id, status: 'submitted' } }, { $group: { _id: '$studentId', avg: { $avg: '$percentage' } } }]);
    const values = avgs.map((a) => a.avg as number);
    expect(Math.max(...values) - Math.min(...values)).toBeGreaterThan(30);

    // Teacher side: classes, analytics and misconceptions are populated; other institutions see nothing.
    const t = await loginAs('teacher2007', 'teacher');
    const classes = (await t.get('/api/teacher/lookups').expect(200)).body.data.classes;
    expect(classes.find((c: { name: string }) => c.name === 'GRADE 11').studentCount).toBe(17);
    expect(String((await Class.findOne({ name: 'GRADE 11', institutionId: inst._id }).lean())!.teacherIds[0])).toBe(String(teacher._id));
    const mis = (await t.get('/api/teacher/analytics/misconceptions').expect(200)).body.data;
    expect(JSON.stringify(mis)).toMatch(/confuses|forgets|thinks|invents/);
    const other = await loginAs('alpha.teacher', 'teacher');
    expect((await other.get('/api/teacher/quizzes').expect(200)).body.data.items.some((q: { title: string }) => q.title === 'OOP Assessment (C++)')).toBe(false);
  }, 240_000);
});
