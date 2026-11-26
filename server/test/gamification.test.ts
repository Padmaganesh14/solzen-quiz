import { describe, expect, it } from 'vitest';
import type { Types } from 'mongoose';
import { AuditLog, DailyProblem, DailyProblemResponse, GamificationActivity, Institution, QuizAttempt, StudentBadge, StudentMission, StudentStats, XpEvent } from '../src/models';
import { GAMIFICATION } from '../src/config/gamification';
import { dayKey, onAttemptGraded, weekStart } from '../src/services/gamification';
import { gradedAttempt, makeVersion, parkMissions, utc } from './gamification-helpers';
import { loginAs, seedWorld } from './helpers';
import { publishedAssignment, useMock } from './quiz-helpers';

const ledgerSum = async (studentId: Types.ObjectId) => {
  const [r] = await XpEvent.aggregate([{ $match: { studentId } }, { $group: { _id: null, total: { $sum: '$amount' } } }]);
  return r?.total ?? 0;
};

async function expectLedgerConsistent(studentId: Types.ObjectId) {
  const stats = await StudentStats.findOne({ studentId }).lean();
  expect(stats?.xpTotal ?? 0).toBe(await ledgerSum(studentId));
}

/** Answers every question correctly through the real API and submits. */
async function takeQuiz(student: Awaited<ReturnType<typeof loginAs>>, assignmentId: string) {
  const start = await student.post(`/api/student/quizzes/${assignmentId}/start`).expect((r) => expect([200, 201]).toContain(r.status));
  const attemptId = start.body.data.attemptId as string;
  const attempt = await QuizAttempt.findById(attemptId).lean();
  const { QuizVersion } = await import('../src/models');
  const v = await QuizVersion.findById(attempt!.quizVersionId).lean();
  for (const q of v!.questions) await student.put(`/api/student/attempts/${attemptId}/answers`, { questionId: q.qid, selectedOptionId: q.correctOptionId }).expect(200);
  return { attemptId, version: v! };
}

describe('XP awards on graded attempts', () => {
  it('awards XP once per attempt through the submit API; double submits return the same rewards', async () => {
    useMock();
    const w = await seedWorld();
    const teacher = await loginAs('alpha.teacher', 'teacher');
    const { assignmentId } = await publishedAssignment(teacher, w.a.klass._id.toString());
    await parkMissions(w.a.inst._id, w.a.students[0]._id);
    const student = await loginAs('alpha.s1', 'student');
    const { attemptId, version } = await takeQuiz(student, assignmentId);

    const first = await student.post(`/api/student/attempts/${attemptId}/submit`).expect(200);
    const rewards = first.body.data.rewards;
    const n = version.questions.length;
    const perCorrect = GAMIFICATION.xp.perCorrect * GAMIFICATION.xp.difficultyMultiplier[version.questions[0].difficulty];
    expect(rewards.xpGained).toBe(Math.round(n * perCorrect) + GAMIFICATION.xp.completion + GAMIFICATION.xp.perfect);
    expect(rewards.newBadges.map((b: { key: string }) => b.key)).toEqual(expect.arrayContaining(['first_quiz', 'first_perfect']));
    expect(rewards.streak).toMatchObject({ current: 1, extended: true });

    const again = await student.post(`/api/student/attempts/${attemptId}/submit`).expect(200);
    // Badge notifications appear in the existing notifications list, linking to Achievements.
    const notes = (await student.get('/api/notifications').expect(200)).body.data;
    const badgeNote = notes.items.find((n: { type: string; title: string }) => n.type === 'badge_earned' && n.title.includes('First steps'));
    expect(badgeNote).toMatchObject({ link: '/student/achievements' });
    expect(notes.unread).toBeGreaterThanOrEqual(2);
    expect(again.body.data.alreadySubmitted).toBe(true);
    expect(again.body.data.rewards).toEqual(rewards);
    expect(await XpEvent.countDocuments({ studentId: w.a.students[0]._id, sourceType: 'attempt' })).toBe(3);
    expect(await StudentBadge.countDocuments({ studentId: w.a.students[0]._id, badgeKey: 'first_quiz' })).toBe(1);
    await expectLedgerConsistent(w.a.students[0]._id);

    // XP never touches grades.
    const after = await QuizAttempt.findById(attemptId).lean();
    expect(after!.percentage).toBe(100);
    expect(after!.score).toBe(after!.maxScore);
  });

  it('is idempotent under concurrent re-runs of the hook', async () => {
    const w = await seedWorld();
    const sid = w.a.students[0]._id;
    await parkMissions(w.a.inst._id, sid);
    const { attempt } = await gradedAttempt(w.a, sid);
    const results = await Promise.all(Array.from({ length: 6 }, () => onAttemptGraded(attempt)));
    expect(new Set(results.map((r) => JSON.stringify(r))).size).toBe(1);
    expect(results[0]!.xpGained).toBe(45 + 20 + 30);
    expect(await XpEvent.countDocuments({ studentId: sid })).toBe(3);
    expect(await GamificationActivity.countDocuments({ studentId: sid })).toBe(1);
    await expectLedgerConsistent(sid);
  });

  it('scales by difficulty and only the first graded attempt per quiz version per day earns XP', async () => {
    const w = await seedWorld();
    const sid = w.a.students[0]._id;
    const { version } = await makeVersion(w.a, ['Easy', 'Medium', 'Hard']);
    const at = new Date();
    await parkMissions(w.a.inst._id, sid, [at]);
    const a1 = await gradedAttempt(w.a, sid, { version, correct: [true, true, false], submittedAt: at });
    const r1 = await onAttemptGraded(a1.attempt);
    expect(r1!.xpGained).toBe(10 + 15 + 20); // easy + medium correct, plus completion; no perfect bonus
    const a2 = await gradedAttempt(w.a, sid, { version, correct: [true, true, true], submittedAt: new Date(at.getTime() + 1000) });
    const r2 = await onAttemptGraded(a2.attempt);
    expect(r2!.xpGained).toBe(0);
    // A different version the same day still earns.
    const a3 = await gradedAttempt(w.a, sid, { difficulties: ['Hard'], submittedAt: new Date(at.getTime() + 2000) });
    expect((await onAttemptGraded(a3.attempt))!.xpGained).toBe(20 + 20 + 30);
    await expectLedgerConsistent(sid);
  });

  it('caps quiz XP at the daily limit and resumes the next day', async () => {
    const w = await seedWorld();
    const sid = w.a.students[0]._id;
    const day1 = utc('2026-05-04', '06:00');
    await parkMissions(w.a.inst._id, sid, [day1]);
    const ten = Array.from({ length: 10 }, () => 'Hard' as const); // 200 + 20 + 30 = 250 per quiz
    const gains: number[] = [];
    for (let i = 0; i < 3; i++) {
      const { attempt } = await gradedAttempt(w.a, sid, { difficulties: ten, submittedAt: new Date(day1.getTime() + i * 60_000) });
      const r = await onAttemptGraded(attempt);
      gains.push(r!.xpGained);
      if (i === 2) expect(r!.capped).toBe(true);
    }
    expect(gains).toEqual([250, 250, 0]);
    const next = await gradedAttempt(w.a, sid, { difficulties: ten, submittedAt: utc('2026-05-05', '06:00') });
    expect((await onAttemptGraded(next.attempt))!.xpGained).toBe(250);
    const stats = await StudentStats.findOne({ studentId: sid }).lean();
    expect(stats!.personalBests!.mostXpInADay).toBe(500);
    const { Notification } = await import('../src/models');
    const levelUps = await Notification.find({ userId: sid, type: 'level_up' }).lean();
    expect(levelUps.length).toBeGreaterThan(0);
    expect(levelUps.map((n) => n.title)).toContain(`You reached level ${stats!.level}`);
    await expectLedgerConsistent(sid);
  });

  it('awards XP when a timed attempt is auto-submitted on expiry', async () => {
    useMock();
    const w = await seedWorld();
    const teacher = await loginAs('alpha.teacher', 'teacher');
    const { assignmentId } = await publishedAssignment(teacher, w.a.klass._id.toString(), { durationMinutes: 5 });
    const student = await loginAs('alpha.s1', 'student');
    const { attemptId } = await takeQuiz(student, assignmentId);
    await QuizAttempt.updateOne({ _id: attemptId }, { deadlineAt: new Date(Date.now() - 120_000) });
    await student.get(`/api/student/attempts/${attemptId}`).expect(200); // triggers the auto-submit
    const attempt = await QuizAttempt.findById(attemptId).lean();
    expect(attempt!.autoSubmitted).toBe(true);
    expect(await GamificationActivity.exists({ sourceId: attempt!._id })).toBeTruthy();
    expect(await ledgerSum(w.a.students[0]._id)).toBeGreaterThan(0);
  });

  it('awards nothing when the institution turns gamification off', async () => {
    const w = await seedWorld();
    const inst = await loginAs('alpha.office', 'institution');
    await inst.patch('/api/institution/settings/gamification', { gamificationEnabled: false }).expect(200);
    const { attempt } = await gradedAttempt(w.a, w.a.students[0]._id);
    expect(await onAttemptGraded(attempt)).toBeNull();
    expect(await XpEvent.countDocuments({})).toBe(0);
    // Re-enabling never back-fills the skipped attempt.
    await inst.patch('/api/institution/settings/gamification', { gamificationEnabled: true }).expect(200);
    expect(await onAttemptGraded(attempt)).toBeNull();
    const student = await loginAs('alpha.s1', 'student');
    await student.get('/api/student/gamification').expect(200);
    expect(await XpEvent.countDocuments({})).toBe(0);
    expect(await AuditLog.countDocuments({ action: 'institution.gamification_updated' })).toBe(2);
  });

  it('reports a disabled state to the student UI', async () => {
    const w = await seedWorld();
    await Institution.updateOne({ _id: w.a.inst._id }, { 'settings.gamificationEnabled': false });
    const student = await loginAs('alpha.s1', 'student');
    const res = await student.get('/api/student/gamification').expect(200);
    expect(res.body.data.enabled).toBe(false);
    expect((await student.get('/api/student/daily-problem').expect(200)).body.data).toMatchObject({ enabled: false, item: null });
  });
});

describe('streaks and badges in the institution time zone', () => {
  it('splits days by the institution’s time zone, not UTC', async () => {
    const w = await seedWorld();
    const sid = w.a.students[0]._id;
    // 18:00Z and 19:00Z are 23:30 and 00:30 in Kolkata: two local days.
    for (const t of ['2026-06-01T18:00:00Z', '2026-06-01T19:00:00Z']) {
      const { attempt } = await gradedAttempt(w.a, sid, { submittedAt: new Date(t) });
      await onAttemptGraded(attempt);
    }
    const kolkata = await StudentStats.findOne({ studentId: sid }).lean();
    expect(kolkata!.currentStreak).toBe(2);
    expect(kolkata!.lastActiveDay).toBe('2026-06-02');

    const other = w.a.students[1]._id;
    await Institution.updateOne({ _id: w.a.inst._id }, { timezone: 'Europe/London' });
    for (const t of ['2026-06-01T18:00:00Z', '2026-06-01T19:00:00Z']) {
      const { attempt } = await gradedAttempt(w.a, other, { submittedAt: new Date(t) });
      await onAttemptGraded(attempt);
    }
    expect((await StudentStats.findOne({ studentId: other }).lean())!.currentStreak).toBe(1);
  });

  it('unlocks streak badges, uses a freeze and records a comeback', async () => {
    const w = await seedWorld();
    const sid = w.a.students[0]._id;
    const days = ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-05', '2026-06-20'];
    const rewards = [];
    for (const d of days) {
      const { attempt } = await gradedAttempt(w.a, sid, { submittedAt: utc(d) });
      rewards.push(await onAttemptGraded(attempt));
    }
    expect(rewards[2]!.newBadges.map((b) => b.key)).toContain('streak_3');
    expect(rewards[3]!.streak).toMatchObject({ current: 4, freezeUsed: true });
    expect(rewards[4]!.streak.current).toBe(1);
    expect(rewards[4]!.newBadges.map((b) => b.key)).toContain('comeback');
    const badges = await StudentBadge.find({ studentId: sid }).distinct('badgeKey');
    expect(badges).toEqual(expect.arrayContaining(['first_quiz', 'first_perfect', 'streak_3', 'comeback']));
    expect(new Set(badges).size).toBe(badges.length);
  });

  it('counts five quizzes in one topic', async () => {
    const w = await seedWorld();
    const sid = w.a.students[0]._id;
    let last;
    for (let i = 0; i < 5; i++) {
      const { attempt } = await gradedAttempt(w.a, sid, { topic: 'Fractions', correct: [true, false, null], submittedAt: new Date(Date.now() + i * 1000) });
      last = await onAttemptGraded(attempt);
    }
    expect(last!.newBadges.map((b) => b.key)).toContain('topic_5');
  });
});

describe('weekly missions', () => {
  it('creates three missions per week and awards mission XP exactly once', async () => {
    const w = await seedWorld();
    const sid = w.a.students[0]._id;
    const student = await loginAs('alpha.s1', 'student');
    const summary = (await student.get('/api/student/gamification').expect(200)).body.data;
    expect(summary.missions).toHaveLength(3);
    const again = (await student.get('/api/student/gamification').expect(200)).body.data;
    expect(again.missions.map((m: { id: string }) => m.id)).toEqual(summary.missions.map((m: { id: string }) => m.id));

    // Replace the week's missions with a known one to test completion.
    const week = weekStart(dayKey(new Date(), 'Asia/Kolkata'));
    await StudentMission.deleteMany({ studentId: sid });
    await StudentMission.create({ institutionId: w.a.inst._id, studentId: sid, weekStart: week, templateKey: 'complete_quizzes', slot: 0, target: 2, xpReward: 60 });
    await StudentMission.create({ institutionId: w.a.inst._id, studentId: sid, weekStart: week, templateKey: 'daily_problems', slot: 1, target: 4, xpReward: 50 });
    await StudentMission.create({ institutionId: w.a.inst._id, studentId: sid, weekStart: week, templateKey: 'perfect_score', slot: 2, target: 1, xpReward: 50 });

    const a1 = await gradedAttempt(w.a, sid, { correct: [true, false, true] });
    const r1 = await onAttemptGraded(a1.attempt);
    expect(r1!.missionsCompleted).toEqual([]);
    const a2 = await gradedAttempt(w.a, sid);
    const r2 = await onAttemptGraded(a2.attempt);
    expect(r2!.missionsCompleted.map((m) => m.key).sort()).toEqual(['complete_quizzes', 'perfect_score']);
    expect(r2!.newBadges.map((b) => b.key)).toContain('first_mission');
    await onAttemptGraded(a2.attempt);
    expect(await XpEvent.countDocuments({ studentId: sid, reason: 'mission_complete' })).toBe(2);
    await expectLedgerConsistent(sid);
  });
});

describe('Problem of the Day', () => {
  it('is empty when the class has no published questions', async () => {
    await seedWorld();
    const student = await loginAs('alpha.s1', 'student');
    const res = await student.get('/api/student/daily-problem').expect(200);
    expect(res.body.data.item).toEqual(expect.objectContaining({ available: false, id: null }));
  });

  it('picks one problem per class per day, hides the answer until answered and allows one attempt', async () => {
    const w = await seedWorld();
    await makeVersion(w.a, ['Medium', 'Medium', 'Medium', 'Medium']);
    const [s1, s2] = await Promise.all([loginAs('alpha.s1', 'student'), loginAs('alpha.s2', 'student')]);
    const [r1, r2] = await Promise.all([s1.get('/api/student/daily-problem'), s2.get('/api/student/daily-problem')]);
    expect(await DailyProblem.countDocuments({ classId: w.a.klass._id })).toBe(1);
    const p1 = r1.body.data.item;
    expect(p1.id).toBe(r2.body.data.item.id);
    expect(p1.result).toBeUndefined();
    expect(JSON.stringify(p1)).not.toContain('correctOptionId');
    expect(JSON.stringify(p1)).not.toContain('explanation');

    const ans = await s1.post('/api/student/daily-problem', { dailyProblemId: p1.id, selectedOptionId: 'A' }).expect(200);
    expect(ans.body.data.problem.result).toMatchObject({ isCorrect: true, correctOptionId: 'A' });
    expect(ans.body.data.rewards.xpGained).toBe(GAMIFICATION.xp.dailyProblemCorrect);
    const retry = await s1.post('/api/student/daily-problem', { dailyProblemId: p1.id, selectedOptionId: 'B' }).expect(200);
    expect(retry.body.data.alreadyAnswered).toBe(true);
    expect(retry.body.data.problem.result.selectedOptionId).toBe('A');
    expect(retry.body.data.rewards).toEqual(ans.body.data.rewards);

    const wrong = await s2.post('/api/student/daily-problem', { dailyProblemId: p1.id, selectedOptionId: 'C' }).expect(200);
    expect(wrong.body.data.rewards.xpGained).toBe(GAMIFICATION.xp.dailyProblemAttempt);
    expect(await DailyProblemResponse.countDocuments({})).toBe(2);
    await expectLedgerConsistent(w.a.students[0]._id);

    const view = (await s1.get('/api/student/daily-problem').expect(200)).body.data.item;
    expect(view.answered).toBe(true);
    expect(view.result.explanation).toBeTruthy();
  });

  it('shows one problem per student, rotating across their classes by day', async () => {
    const w = await seedWorld();
    const { Class, Enrollment, Subject } = await import('../src/models');
    const { rotatedClass, studentClasses } = await import('../src/services/gamification');
    // Give the second class a subject and questions, and enrol student 1 in both classes.
    const physics = await Subject.create({ institutionId: w.a.inst._id, name: 'Physics' });
    await Class.updateOne({ _id: w.a.otherClass._id }, { subjectIds: [physics._id] });
    await Enrollment.create({ institutionId: w.a.inst._id, classId: w.a.otherClass._id, studentId: w.a.students[0]._id });
    await makeVersion(w.a, ['Medium', 'Medium']);
    await makeVersion({ ...w.a, subject: physics, klass: w.a.otherClass }, ['Easy', 'Easy']);

    const classes = await studentClasses(w.a.inst._id, w.a.students[0]._id);
    expect(classes).toHaveLength(2);
    // Consecutive days alternate between the two classes.
    expect(rotatedClass(classes, '2026-11-26')!._id.equals(rotatedClass(classes, '2026-11-27')!._id)).toBe(false);
    expect(rotatedClass(classes, '2026-11-26')!._id.equals(rotatedClass(classes, '2026-11-28')!._id)).toBe(true);

    const student = await loginAs('alpha.s1', 'student');
    const res = (await student.get('/api/student/daily-problem').expect(200)).body.data;
    const expected = rotatedClass(classes, res.day)!;
    expect(res.item.classId).toBe(expected._id.toString());
    const summary = (await student.get('/api/student/gamification').expect(200)).body.data;
    expect(summary.dailyProblem.id).toBe(res.item.id);

    // The other class's problem (visible to its other students) cannot be answered as a second one.
    const otherId = expected._id.equals(w.a.klass._id) ? w.a.otherClass._id : w.a.klass._id;
    const { dailyProblemFor } = await import('../src/services/gamification');
    const otherClass = (await Class.findById(otherId).lean())!;
    const other = await dailyProblemFor(w.a.inst._id, otherClass, res.day, true);
    await student.post('/api/student/daily-problem', { dailyProblemId: other!._id.toString(), selectedOptionId: 'A' }).expect(404);
    await student.post('/api/student/daily-problem', { dailyProblemId: res.item.id, selectedOptionId: 'A' }).expect(200);
  });

  it('does not repeat a question for the same class within 30 days', async () => {
    const w = await seedWorld();
    const { version } = await makeVersion(w.a, ['Medium', 'Medium']);
    const today = dayKey(new Date(), 'Asia/Kolkata');
    const { addDays } = await import('../src/services/gamification');
    const q = version.questions[0];
    await DailyProblem.create({ institutionId: w.a.inst._id, classId: w.a.klass._id, day: addDays(today, -3), quizVersionId: version._id, qid: q.qid, questionHash: q.questionHash, pickedBy: 'auto', question: q.question, options: q.options, correctOptionId: q.correctOptionId, explanation: q.explanation });
    const student = await loginAs('alpha.s1', 'student');
    const item = (await student.get('/api/student/daily-problem').expect(200)).body.data.item;
    expect(item.question).toBe(version.questions[1].question);
  });

  it('lets the class teacher override today or a future day, but not after students answered or in the past', async () => {
    const w = await seedWorld();
    const { version } = await makeVersion(w.a, ['Easy', 'Hard', 'Medium']);
    const teacher = await loginAs('alpha.teacher', 'teacher');
    const url = `/api/teacher/classes/${w.a.klass._id}/daily-problem`;
    const today = (await teacher.get(url).expect(200)).body.data;
    expect(today.problem).toBeTruthy();
    expect(today.candidates.length).toBe(3);

    const target = version.questions.find((q) => q.qid !== today.problem.qid)!;
    const set = await teacher.put(url, { quizVersionId: version._id.toString(), qid: target.qid }).expect(200);
    expect(set.body.data.problem.qid).toBe(target.qid);
    expect(set.body.data.problem.pickedBy).toBe('teacher');
    expect(await AuditLog.countDocuments({ action: 'daily_problem.override' })).toBe(1);

    const { addDays } = await import('../src/services/gamification');
    const future = addDays(today.today, 3);
    await teacher.put(`${url}?date=${future}`, { quizVersionId: version._id.toString(), qid: 'q1' }).expect(200);
    expect((await teacher.get(`${url}?date=${future}`).expect(200)).body.data.problem.qid).toBe('q1');
    await teacher.put(`${url}?date=${addDays(today.today, -1)}`, { quizVersionId: version._id.toString(), qid: 'q1' }).expect(400);

    const student = await loginAs('alpha.s1', 'student');
    const item = (await student.get('/api/student/daily-problem').expect(200)).body.data.item;
    expect(item.question).toBe(target.question);
    await student.post('/api/student/daily-problem', { dailyProblemId: item.id, selectedOptionId: 'B' }).expect(200);
    await teacher.put(url, { quizVersionId: version._id.toString(), qid: 'q1' }).expect(409);
  });

  it('feeds the Problem-of-the-Day run and the class engagement view', async () => {
    const w = await seedWorld();
    await makeVersion(w.a, ['Medium', 'Medium']);
    const student = await loginAs('alpha.s1', 'student');
    const item = (await student.get('/api/student/daily-problem').expect(200)).body.data.item;
    await student.post('/api/student/daily-problem', { dailyProblemId: item.id, selectedOptionId: 'A' }).expect(200);
    const summary = (await student.get('/api/student/gamification').expect(200)).body.data;
    expect(summary.streak).toMatchObject({ current: 1, activeToday: true });
    expect(summary.dailyProblem.answered).toBe(true);

    const teacher = await loginAs('alpha.teacher', 'teacher');
    const eng = (await teacher.get(`/api/teacher/classes/${w.a.klass._id}/engagement`).expect(200)).body.data;
    const row = eng.rows.find((r: { studentId: string }) => r.studentId === w.a.students[0]._id.toString());
    expect(row).toMatchObject({ activeDays7: 1, currentStreak: 1, weeklyXp: GAMIFICATION.xp.dailyProblemCorrect });
    expect(JSON.stringify(eng)).not.toMatch(/username|email/);
  });
});

describe('gamification tenancy and permissions', () => {
  it('keeps every gamification endpoint inside the caller’s institution and classes', async () => {
    const w = await seedWorld();
    await makeVersion(w.a, ['Medium', 'Medium']);
    await makeVersion(w.b, ['Medium', 'Medium']);
    const alpha = await loginAs('alpha.s1', 'student');
    const beta = await loginAs('beta.s1', 'student');
    const alphaItem = (await alpha.get('/api/student/daily-problem').expect(200)).body.data.item;

    // A student of another institution, or another class, cannot answer the problem.
    await beta.post('/api/student/daily-problem', { dailyProblemId: alphaItem.id, selectedOptionId: 'A' }).expect(404);
    const outsider = await loginAs('alpha.s3', 'student'); // alpha, but in the other class
    await outsider.post('/api/student/daily-problem', { dailyProblemId: alphaItem.id, selectedOptionId: 'A' }).expect(404);
    expect(await DailyProblemResponse.countDocuments({})).toBe(0);

    // XP history and badges are the caller’s own.
    await parkMissions(w.a.inst._id, w.a.students[0]._id);
    const { attempt } = await gradedAttempt(w.a, w.a.students[0]._id);
    await onAttemptGraded(attempt);
    expect((await beta.get('/api/student/xp-history').expect(200)).body.data.total).toBe(0);
    expect((await alpha.get('/api/student/xp-history').expect(200)).body.data.total).toBe(3);
    expect((await beta.get('/api/student/badges').expect(200)).body.data.items.filter((b: { earned: boolean }) => b.earned)).toHaveLength(0);

    // Teachers: another institution's class is 404; a class they do not teach is 403.
    const betaTeacher = await loginAs('beta.teacher', 'teacher');
    const alphaTeacher2 = await loginAs('alpha.teacher2', 'teacher');
    for (const path of ['daily-problem', 'engagement']) {
      await betaTeacher.get(`/api/teacher/classes/${w.a.klass._id}/${path}`).expect(404);
      await alphaTeacher2.get(`/api/teacher/classes/${w.a.klass._id}/${path}`).expect(403);
    }
    const { version: betaVersion } = await makeVersion(w.b, ['Easy']);
    const alphaTeacher = await loginAs('alpha.teacher', 'teacher');
    // Another institution's question cannot be chosen.
    await alphaTeacher.put(`/api/teacher/classes/${w.a.klass._id}/daily-problem`, { quizVersionId: betaVersion._id.toString(), qid: 'q1' }).expect(404);
    await betaTeacher.put(`/api/teacher/classes/${w.a.klass._id}/daily-problem`, { quizVersionId: betaVersion._id.toString(), qid: 'q1' }).expect(404);

    // Institution settings: only its own institution changes; other roles are refused.
    const inst = await loginAs('alpha.office', 'institution');
    await inst.patch('/api/institution/settings/gamification', { timezone: 'Not/AZone' }).expect(400);
    await inst.patch('/api/institution/settings/gamification', { timezone: 'Europe/London', institutionId: w.b.inst._id.toString() }).expect(200);
    expect((await Institution.findById(w.b.inst._id).lean())!.timezone).toBe('Asia/Kolkata');
    expect((await Institution.findById(w.a.inst._id).lean())!.timezone).toBe('Europe/London');
    await alphaTeacher.patch('/api/institution/settings/gamification', { gamificationEnabled: false }).expect(403);
    await alpha.get('/api/teacher/classes/' + w.a.klass._id + '/engagement').expect(403);
  });

  it('ignores client-sent scores or rewards on submit', async () => {
    useMock();
    const w = await seedWorld();
    const teacher = await loginAs('alpha.teacher', 'teacher');
    const { assignmentId } = await publishedAssignment(teacher, w.a.klass._id.toString());
    const student = await loginAs('alpha.s1', 'student');
    const start = await student.post(`/api/student/quizzes/${assignmentId}/start`);
    const res = await student.post(`/api/student/attempts/${start.body.data.attemptId}/submit`, { rewards: { xpGained: 99999 }, xp: 99999, score: 100 }).expect(200);
    // Nothing answered: no correct-answer, completion or perfect XP.
    expect(res.body.data.rewards.xpGained).toBe(0);
    expect(await ledgerSum(w.a.students[0]._id)).toBe(0);
  });
});
