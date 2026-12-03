import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QuizAttempt, QuizVersion, StudentAnswer } from '../src/models';
import { GRACE_MS, sweepOverdueAttempts } from '../src/services/exam';
import { client, loginAs, seedWorld, type TestClient } from './helpers';
import { publishedAssignment, useMock } from './quiz-helpers';

/** A page's in-memory exam session key (one per page load in the browser). */
const newKey = () => crypto.randomUUID().replace(/-/g, '');
const H = 'X-Exam-Session';
const LEAK = /correctOptionId|explanation|misconceptionTag/;

/** Only `Date` is faked: Mongo, sockets and timers keep running on real time, and nothing waits. */
function freezeTime(at = Date.now()) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at);
  return { advance: (ms: number) => vi.setSystemTime(Date.now() + ms) };
}
afterEach(() => {
  vi.useRealTimers();
});

async function setup(quizOverrides: Record<string, unknown> = {}, window?: { startAt: Date; dueAt: Date }) {
  const w = await seedWorld();
  useMock();
  const teacher = await loginAs('alpha.teacher', 'teacher');
  const ids = await publishedAssignment(teacher, w.a.klass._id.toString(), quizOverrides, window);
  const student = await loginAs('alpha.s1', 'student');
  const version = (await QuizVersion.findOne({ quizId: ids.quizId }).lean())!;
  return { w, teacher, student, ...ids, version };
}

async function enter(student: TestClient, assignmentId: string, key = newKey()) {
  const res = await student.post(`/api/student/quizzes/${assignmentId}/start`, { sessionKey: key, acceptInstructions: true });
  return { res, key, attemptId: res.body.data?.attemptId as string };
}

const answer = (s: TestClient, attemptId: string, key: string, body: object) => s.put(`/api/student/attempts/${attemptId}/answers`, body).set(H, key);
const violate = (s: TestClient, attemptId: string, key: string, type: string, extra: object = {}) => s.post(`/api/student/attempts/${attemptId}/violations`, { type, ...extra }).set(H, key);

describe('examination start', () => {
  it('shows instructions from the quiz configuration without the answer key', async () => {
    const { student, assignmentId } = await setup({ marksPerQuestion: 2, negativeMarking: 0.5, durationMinutes: 20, maxAttempts: 2, passingPercentage: 50, navigationPolicy: 'sequential', requireFullscreen: true, violationPolicy: 'TERMINATE_ATTEMPT', violationLimit: 2, recoveryPolicy: 'TERMINATE_ON_REFRESH', immediateFeedback: false, showCorrectAnswers: false });
    const info = (await student.get(`/api/student/quizzes/${assignmentId}`).expect(200)).body;
    expect(info.data.quiz).toMatchObject({ questionCount: 4, totalMarks: 8, marksPerQuestion: 2, negativeMarking: 0.5, durationMinutes: 20, maxAttempts: 2, attemptsUsed: 0, passingPercentage: 50, passingMarks: 4, navigationPolicy: 'sequential', requireFullscreen: true, violationPolicy: 'TERMINATE_ATTEMPT', violationLimit: 2, recoveryPolicy: 'TERMINATE_ON_REFRESH', feedbackMode: 'SCORE_ONLY', canStart: true });
    expect(JSON.stringify(info)).not.toMatch(LEAK);
    // Nothing has started: no attempt and so no timer until the student enters.
    expect(await QuizAttempt.countDocuments()).toBe(0);
  });

  it('creates one attempt with a server start time, deadline and session for an eligible student', async () => {
    const t = freezeTime();
    const { student, assignmentId, version } = await setup({ durationMinutes: 10 });
    const startedAt = Date.now();
    const { res, key, attemptId } = await enter(student, assignmentId);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ resumed: false, status: 'in_progress', sessionKey: key, remainingMs: 10 * 60_000 });
    expect(JSON.stringify(res.body)).not.toMatch(LEAK);
    const a = (await QuizAttempt.findById(attemptId).select('+sessionKeyHash').lean())!;
    expect(a.startedAt.getTime()).toBe(startedAt);
    expect(a.deadlineAt.getTime()).toBe(startedAt + 10 * 60_000);
    expect(a.instructionsAcceptedAt).toBeTruthy();
    expect(a.sessionKeyHash).toBeTruthy();
    expect(a.sessionKeyHash).not.toBe(key); // only a hash is stored

    // Countdown comes from the server deadline: two minutes later, eight remain.
    t.advance(2 * 60_000);
    const view = (await student.get(`/api/student/attempts/${attemptId}`).expect(200)).body.data;
    expect(view.remainingMs).toBe(8 * 60_000);
    expect(new Date(view.deadlineAt).getTime()).toBe(startedAt + 10 * 60_000);
    expect(view.questions).toHaveLength(version.questions.length);
    expect(JSON.stringify(view)).not.toMatch(LEAK);
  });

  it('caps the deadline at the assignment due date', async () => {
    freezeTime();
    const now = Date.now();
    const { student, assignmentId } = await setup({ durationMinutes: 60 }, { startAt: new Date(now - 60_000), dueAt: new Date(now + 3 * 60_000) });
    const { res } = await enter(student, assignmentId);
    expect(res.body.data.remainingMs).toBe(3 * 60_000);
  });

  it('rejects unauthorized, ineligible and cross-institution students', async () => {
    const { w, student, assignmentId } = await setup({ maxAttempts: 1 });
    // Not a recipient (other class), another institution, wrong role, not signed in.
    const outsider = await loginAs('alpha.s3', 'student');
    await outsider.post(`/api/student/quizzes/${assignmentId}/start`, { sessionKey: newKey() }).expect(404);
    const foreign = await loginAs('beta.s1', 'student');
    await foreign.post(`/api/student/quizzes/${assignmentId}/start`, { sessionKey: newKey() }).expect(404);
    const teacher = await loginAs('alpha.teacher', 'teacher');
    await teacher.post(`/api/student/quizzes/${assignmentId}/start`, {}).expect(403);
    const anon = await client();
    await anon.post(`/api/student/quizzes/${assignmentId}/start`, {}).expect(401);

    // The owner's attempt is invisible to everyone else, including through every write endpoint.
    const { attemptId, key } = await enter(student, assignmentId);
    const peer = await loginAs('alpha.s2', 'student');
    for (const s of [peer, foreign]) {
      await s.get(`/api/student/attempts/${attemptId}`).expect(404);
      await answer(s, attemptId, key, { questionId: 'x', selectedOptionId: 'A' }).expect(404);
      await violate(s, attemptId, key, 'TAB_SWITCH').expect(404);
      await s.post(`/api/student/attempts/${attemptId}/resume`, { sessionKey: newKey() }).expect(404);
      await s.post(`/api/student/attempts/${attemptId}/submit`).set(H, key).expect(404);
    }
    // Attempt limit: after submitting the only attempt, entering again is refused.
    await student.post(`/api/student/attempts/${attemptId}/submit`).set(H, key).expect(200);
    await student.post(`/api/student/quizzes/${assignmentId}/start`, { sessionKey: newKey() }).expect(403);
    expect(await QuizAttempt.countDocuments({ studentId: w.a.students[0]._id })).toBe(1);
  });

  it('refuses to start outside the availability window', async () => {
    const now = Date.now();
    const { student, assignmentId } = await setup({}, { startAt: new Date(now + 3600_000), dueAt: new Date(now + 7200_000) });
    const res = await student.post(`/api/student/quizzes/${assignmentId}/start`, { sessionKey: newKey() }).expect(403);
    expect(res.body.error.message).toMatch(/not opened/);
  });

  it('never creates a duplicate attempt from repeated clicks', async () => {
    const { student, assignmentId } = await setup({ maxAttempts: 3 });
    const key = newKey();
    const results = await Promise.all(Array.from({ length: 6 }, () => student.post(`/api/student/quizzes/${assignmentId}/start`, { sessionKey: key })));
    expect(new Set(results.map((r) => r.body.data.attemptId)).size).toBe(1);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    // Same page key: the session is not rotated and nothing is counted as a refresh.
    expect(results.every((r) => r.body.data.sessionKey === key && r.body.data.resumed === false)).toBe(true);
    const a = (await QuizAttempt.findOne().lean())!;
    expect(await QuizAttempt.countDocuments()).toBe(1);
    expect(a.violations).toHaveLength(0);
    expect(a.resumeCount).toBe(0);
  });
});

describe('answer autosave', () => {
  it('saves against the session, ignores stale retries and keeps review marks', async () => {
    const { student, assignmentId, version } = await setup();
    const { attemptId, key } = await enter(student, assignmentId);
    const [q1, q2] = version.questions;
    const [first, second] = q1.options.map((o) => o.id);

    const saved = await answer(student, attemptId, key, { questionId: q1.qid, selectedOptionId: second, seq: 2 }).expect(200);
    expect(saved.body.data.stale).toBe(false);
    expect(JSON.stringify(saved.body)).not.toMatch(LEAK);
    // A delayed retry of an older save must not overwrite the newer answer.
    const stale = await answer(student, attemptId, key, { questionId: q1.qid, selectedOptionId: first, seq: 1 }).expect(200);
    expect(stale.body.data.stale).toBe(true);
    expect(stale.body.data.question.selectedOptionId).toBe(second);
    // Retrying the same save is harmless.
    await answer(student, attemptId, key, { questionId: q1.qid, selectedOptionId: second, seq: 2 }).expect(200);
    expect((await StudentAnswer.findOne({ attemptId, qid: q1.qid }).lean())!.selectedOptionId).toBe(second);

    await student.put(`/api/student/attempts/${attemptId}/review`, { questionId: q2.qid, marked: true }).set(H, key).expect(200);
    // Client-side marks or correctness are never accepted.
    await answer(student, attemptId, key, { questionId: q2.qid, selectedOptionId: q2.correctOptionId, isCorrect: false, marksAwarded: 99, seq: 3 }).expect(200);

    const view = (await student.get(`/api/student/attempts/${attemptId}`).expect(200)).body.data;
    expect(view.questions[0].selectedOptionId).toBe(second);
    expect(view.questions[1]).toMatchObject({ markedForReview: true, selectedOptionId: q2.correctOptionId });
    const row = (await StudentAnswer.findOne({ attemptId, qid: q2.qid }).lean())!;
    expect(row.marksAwarded).toBe(0);
    expect(row.isCorrect).toBeNull();
  });

  it('rejects writes from a page without the current session key', async () => {
    const { student, assignmentId, version } = await setup();
    const { attemptId } = await enter(student, assignmentId);
    const q = version.questions[0];
    const missing = await student.put(`/api/student/attempts/${attemptId}/answers`, { questionId: q.qid, selectedOptionId: 'A' }).expect(409);
    expect(missing.body.error.code).toBe('EXAM_SESSION_REPLACED');
    await answer(student, attemptId, newKey(), { questionId: q.qid, selectedOptionId: 'A' }).expect(409);
    await student.post(`/api/student/attempts/${attemptId}/submit`).set(H, newKey()).expect(409);
    expect(await StudentAnswer.countDocuments({ attemptId })).toBe(0);
  });

  it('enforces sequential navigation on the server', async () => {
    const { student, assignmentId, version } = await setup({ navigationPolicy: 'sequential' });
    const { attemptId, key } = await enter(student, assignmentId);
    const [q1, q2] = version.questions;
    const nav = (index: number) => student.post(`/api/student/attempts/${attemptId}/navigate`, { index }).set(H, key);
    await answer(student, attemptId, key, { questionId: q2.qid, selectedOptionId: 'A' }).expect(409); // not reached yet
    await nav(2).expect(409); // no skipping
    await answer(student, attemptId, key, { questionId: q1.qid, selectedOptionId: 'A' }).expect(200);
    await nav(1).expect(200);
    await nav(1).expect(200); // retry is idempotent
    await nav(0).expect(409); // no going back
    const frozen = await answer(student, attemptId, key, { questionId: q1.qid, selectedOptionId: 'B' }).expect(409);
    expect(frozen.body.error.code).toBe('QUESTION_CLOSED');
    expect((await student.get(`/api/student/attempts/${attemptId}`).expect(200)).body.data.currentIndex).toBe(1);
  });
});

describe('refresh and network recovery', () => {
  it('restores the same attempt with saved answers and the original deadline', async () => {
    const t = freezeTime();
    const { student, assignmentId, version } = await setup({ durationMinutes: 10, recoveryPolicy: 'ALLOW_RESUME' });
    const { attemptId, key } = await enter(student, assignmentId);
    const q = version.questions[0];
    await answer(student, attemptId, key, { questionId: q.qid, selectedOptionId: 'B', seq: 1 }).expect(200);
    const deadline = (await QuizAttempt.findById(attemptId).lean())!.deadlineAt.getTime();

    t.advance(3 * 60_000);
    // The reloaded page has a new in-memory key.
    const reloadKey = newKey();
    const resumed = (await student.post(`/api/student/attempts/${attemptId}/resume`, { sessionKey: reloadKey }).expect(200)).body.data;
    expect(resumed).toMatchObject({ attemptId, resumed: true, status: 'in_progress', sessionKey: reloadKey, remainingMs: 7 * 60_000 });
    expect(new Date(resumed.deadlineAt).getTime()).toBe(deadline); // never reset
    const view = (await student.get(`/api/student/attempts/${attemptId}`).expect(200)).body.data;
    expect(view.questions[0].selectedOptionId).toBe('B');
    // The old page loses write access; re-entering from the quiz page never creates a second attempt.
    await answer(student, attemptId, key, { questionId: q.qid, selectedOptionId: 'C' }).expect(409);
    await answer(student, attemptId, reloadKey, { questionId: q.qid, selectedOptionId: 'C', seq: 2 }).expect(200);
    expect((await student.post(`/api/student/quizzes/${assignmentId}/start`, { sessionKey: reloadKey }).expect(200)).body.data.attemptId).toBe(attemptId);
    expect(await QuizAttempt.countDocuments()).toBe(1);
    const a = (await QuizAttempt.findById(attemptId).lean())!;
    expect(a.violations.map((v) => [v.type, v.counted])).toEqual([['REFRESH', false]]);
    expect(a.violationCount).toBe(0);
  });

  it('ends the attempt on reload when recovery is disabled', async () => {
    const { student, assignmentId, version } = await setup({ recoveryPolicy: 'TERMINATE_ON_REFRESH' });
    const { attemptId, key } = await enter(student, assignmentId);
    const q = version.questions[0];
    await answer(student, attemptId, key, { questionId: q.qid, selectedOptionId: q.correctOptionId }).expect(200);
    // Same page re-attaching (e.g. React StrictMode double effect) is not a refresh.
    await student.post(`/api/student/attempts/${attemptId}/resume`, { sessionKey: key }).expect(200);
    const res = (await student.post(`/api/student/attempts/${attemptId}/resume`, { sessionKey: newKey() }).expect(200)).body.data;
    expect(res).toMatchObject({ status: 'submitted', terminated: true, resumed: true });
    expect(res.sessionKey).toBeUndefined();
    const a = (await QuizAttempt.findById(attemptId).lean())!;
    expect(a).toMatchObject({ status: 'submitted', terminated: true, submissionReason: 'recovery_disabled', correctCount: 1 });
    expect(a.terminatedAt).toBeTruthy();
    const locked = await answer(student, attemptId, key, { questionId: q.qid, selectedOptionId: 'A' }).expect(409);
    expect(locked.body.error.code).toBe('ATTEMPT_TERMINATED');
  });
});

describe('automatic and manual submission', () => {
  it('auto-submits at the server deadline and rejects late answers', async () => {
    const t = freezeTime();
    const { student, assignmentId, version } = await setup({ durationMinutes: 5 });
    const { attemptId, key } = await enter(student, assignmentId);
    const q = version.questions[0];
    await answer(student, attemptId, key, { questionId: q.qid, selectedOptionId: q.correctOptionId }).expect(200);
    t.advance(5 * 60_000 + GRACE_MS + 1);
    const late = await answer(student, attemptId, key, { questionId: version.questions[1].qid, selectedOptionId: 'A' }).expect(410);
    expect(late.body.error.code).toBe('EXPIRED');
    const a = (await QuizAttempt.findById(attemptId).lean())!;
    expect(a).toMatchObject({ status: 'submitted', autoSubmitted: true, submissionReason: 'timeout', correctCount: 1, unansweredCount: 3 });
    // A submit racing the expiry is idempotent and reports the existing result.
    const again = (await student.post(`/api/student/attempts/${attemptId}/submit`).set(H, key).expect(200)).body.data;
    expect(again.alreadySubmitted).toBe(true);
  });

  it('grades abandoned attempts in the background sweep', async () => {
    const t = freezeTime();
    const { student, assignmentId } = await setup({ durationMinutes: 5 });
    const { attemptId } = await enter(student, assignmentId);
    expect(await sweepOverdueAttempts()).toBe(0); // still running
    t.advance(6 * 60_000);
    expect(await sweepOverdueAttempts()).toBe(1);
    expect(await sweepOverdueAttempts()).toBe(0); // idempotent
    expect((await QuizAttempt.findById(attemptId).lean())!.submissionReason).toBe('timeout');
  });

  it('accepts a grace-period submission as a timeout without trusting the client', async () => {
    const t = freezeTime();
    const { student, assignmentId } = await setup({ durationMinutes: 5 });
    const { attemptId, key } = await enter(student, assignmentId);
    t.advance(5 * 60_000 + 1_000); // client timer fired; request arrives within the grace period
    const res = (await student.post(`/api/student/attempts/${attemptId}/submit`, { score: 100 }).set(H, key).expect(200)).body.data;
    expect(res.autoSubmitted).toBe(false); // within grace: still a normal submission
    expect((await QuizAttempt.findById(attemptId).lean())!.score).toBe(0);
  });

  it('scores manual submissions on the server, once, with pass/fail and time taken', async () => {
    const t = freezeTime();
    const { student, assignmentId, version } = await setup({ marksPerQuestion: 2, negativeMarking: 1, passingPercentage: 50, durationMinutes: 30 });
    const { attemptId, key } = await enter(student, assignmentId);
    const [q1, q2, q3] = version.questions;
    const wrong = (q: typeof q1) => q.options.find((o) => o.id !== q.correctOptionId)!.id;
    await answer(student, attemptId, key, { questionId: q1.qid, selectedOptionId: q1.correctOptionId }).expect(200);
    await answer(student, attemptId, key, { questionId: q2.qid, selectedOptionId: q2.correctOptionId }).expect(200);
    await answer(student, attemptId, key, { questionId: q3.qid, selectedOptionId: wrong(q3) }).expect(200);
    t.advance(7 * 60_000 + 30_000);
    // Double click / retries: exactly one grading.
    const subs = await Promise.all([1, 2, 3].map(() => student.post(`/api/student/attempts/${attemptId}/submit`, { score: 8, percentage: 100 }).set(H, key)));
    expect(subs.every((r) => r.status === 200)).toBe(true);
    expect(new Set(subs.map((r) => r.body.data.attemptId))).toEqual(new Set([attemptId]));
    expect(await StudentAnswer.countDocuments({ attemptId })).toBe(version.questions.length); // one graded row per question
    const r = (await student.get(`/api/student/attempts/${attemptId}/result`).expect(200)).body.data.attempt;
    // +2 +2 −1, one unanswered → 3 / 8 = 37.5% < 50%
    expect(r).toMatchObject({ score: 3, maxScore: 8, percentage: 37.5, passingPercentage: 50, passed: false, correctCount: 2, incorrectCount: 1, unansweredCount: 1, timeTakenSeconds: 450, submissionReason: 'manual', terminated: false });
    expect(await QuizAttempt.countDocuments({ status: 'submitted' })).toBe(1);
    await answer(student, attemptId, key, { questionId: q1.qid, selectedOptionId: wrong(q1) }).expect(409);
  });
});

describe('browser violations', () => {
  it('records events with server timestamps and only warns under WARNING_ONLY', async () => {
    const t = freezeTime();
    const { student, assignmentId } = await setup({ violationPolicy: 'WARNING_ONLY', violationLimit: 1 });
    const { attemptId, key } = await enter(student, assignmentId);
    const clientAt = new Date(Date.now() - 3600_000); // a lying / skewed client clock
    const first = (await violate(student, attemptId, key, 'TAB_SWITCH', { clientAt }).expect(200)).body.data;
    expect(first).toMatchObject({ recorded: true, violationCount: 1, terminated: false, policy: 'WARNING_ONLY' });
    // blur + visibilitychange of the same incident are de-duplicated.
    expect((await violate(student, attemptId, key, 'VISIBILITY_HIDDEN').expect(200)).body.data.recorded).toBe(false);
    for (const type of ['BACK_NAVIGATION', 'NAVIGATION_AWAY', 'VISIBILITY_HIDDEN']) {
      t.advance(2_000);
      expect((await violate(student, attemptId, key, type).expect(200)).body.data.terminated).toBe(false);
    }
    await violate(student, attemptId, key, 'SCREENSHOT').expect(400);
    const a = (await QuizAttempt.findById(attemptId).lean())!;
    expect(a.status).toBe('in_progress');
    expect(a.violationCount).toBe(4);
    expect(a.violations[0].at.getTime()).not.toBe(clientAt.getTime());
    expect(a.violations[0].clientAt!.getTime()).toBe(clientAt.getTime());

    const teacher = await loginAs('alpha.teacher', 'teacher');
    const report = (await teacher.get(`/api/teacher/analytics/assignments/${assignmentId}`).expect(200)).body.data;
    expect(report.integrity[0]).toMatchObject({ attemptId, violationCount: 4, terminated: false });
    expect(report.students.find((s: { username: string }) => s.username === 'alpha.s1').violations).toBe(4);
  });

  it('terminates and locks the attempt at the limit under TERMINATE_ATTEMPT', async () => {
    const t = freezeTime();
    const { student, assignmentId, version } = await setup({ violationPolicy: 'TERMINATE_ATTEMPT', violationLimit: 2, requireFullscreen: false });
    const { attemptId, key } = await enter(student, assignmentId);
    const q = version.questions[0];
    await answer(student, attemptId, key, { questionId: q.qid, selectedOptionId: q.correctOptionId }).expect(200);
    // Full screen is not required here, so leaving it is logged but not counted.
    expect((await violate(student, attemptId, key, 'FULLSCREEN_EXIT').expect(200)).body.data).toMatchObject({ recorded: true, violationCount: 0 });
    t.advance(2_000);
    const warn = (await violate(student, attemptId, key, 'TAB_SWITCH').expect(200)).body.data;
    expect(warn).toMatchObject({ violationCount: 1, terminated: false });
    expect(warn.message).toMatch(/Warning 1 of 2/);
    t.advance(2_000);
    const end = (await violate(student, attemptId, key, 'BACK_NAVIGATION').expect(200)).body.data;
    expect(end).toMatchObject({ violationCount: 2, terminated: true });
    expect(JSON.stringify(end)).not.toMatch(LEAK);

    const a = (await QuizAttempt.findById(attemptId).lean())!;
    expect(a).toMatchObject({ status: 'submitted', terminated: true, submissionReason: 'violation', correctCount: 1 });
    expect(a.terminationReason).toMatch(/Browser back navigation/);
    // Locked: no further answers, violations or navigation.
    expect((await answer(student, attemptId, key, { questionId: q.qid, selectedOptionId: 'A' }).expect(409)).body.error.code).toBe('ATTEMPT_TERMINATED');
    t.advance(2_000);
    await violate(student, attemptId, key, 'TAB_SWITCH').expect(409);
    const result = (await student.get(`/api/student/attempts/${attemptId}/result`).expect(200)).body.data.attempt;
    expect(result).toMatchObject({ terminated: true, submissionReason: 'violation', violationCount: 2 });
  });

  it('counts leaving full screen when full screen is required', async () => {
    const { student, assignmentId } = await setup({ violationPolicy: 'TERMINATE_ATTEMPT', violationLimit: 1, requireFullscreen: true });
    const { attemptId, key } = await enter(student, assignmentId);
    expect((await violate(student, attemptId, key, 'FULLSCREEN_EXIT').expect(200)).body.data.terminated).toBe(true);
  });
});

describe('answer-key leakage', () => {
  it('SCORE_ONLY results never include correct answers or explanations', async () => {
    const { student, assignmentId, version } = await setup({ immediateFeedback: false, showCorrectAnswers: false });
    const { attemptId, key } = await enter(student, assignmentId);
    for (const q of version.questions) await answer(student, attemptId, key, { questionId: q.qid, selectedOptionId: q.correctOptionId }).expect(200);
    await student.post(`/api/student/attempts/${attemptId}/submit`).set(H, key).expect(200);
    const result = (await student.get(`/api/student/attempts/${attemptId}/result`).expect(200)).body.data;
    expect(result.attempt.feedbackMode).toBe('SCORE_ONLY');
    expect(result.attempt.score).toBe(8);
    expect(JSON.stringify(result.questions)).not.toMatch(/correctOptionId|explanation/);
    expect(result.questions.every((q: { feedback: { isCorrect: boolean } }) => q.feedback.isCorrect)).toBe(true);
  });

  it('END_OF_QUIZ reveals answers only after submission; INSTANT only per checked answer', async () => {
    const end = await setup({ immediateFeedback: false, showCorrectAnswers: true });
    const e = await enter(end.student, end.assignmentId);
    const q = end.version.questions[0];
    const during = await answer(end.student, e.attemptId, e.key, { questionId: q.qid, selectedOptionId: q.correctOptionId, lock: true }).expect(200);
    expect(JSON.stringify(during.body)).not.toMatch(LEAK);
    await end.student.get(`/api/student/attempts/${e.attemptId}/result`).expect(409);
    await end.student.post(`/api/student/attempts/${e.attemptId}/submit`).set(H, e.key).expect(200);
    const after = (await end.student.get(`/api/student/attempts/${e.attemptId}/result`).expect(200)).body.data;
    expect(after.questions[0].feedback.correctOptionId).toBe(q.correctOptionId);
    expect(after.questions[0].feedback.explanation).toBeTruthy();
    expect(JSON.stringify(after)).not.toMatch(/misconceptionTag/);
  });

  it('INSTANT reveals feedback only for checked answers', async () => {
    const { student, assignmentId, version } = await setup({ immediateFeedback: true, showCorrectAnswers: true });
    const { attemptId, key } = await enter(student, assignmentId);
    const [q1, q2] = version.questions;
    const checked = (await answer(student, attemptId, key, { questionId: q1.qid, selectedOptionId: q1.correctOptionId, lock: true }).expect(200)).body.data.question;
    expect(checked.feedback).toMatchObject({ isCorrect: true, correctOptionId: q1.correctOptionId });
    const unchecked = (await answer(student, attemptId, key, { questionId: q2.qid, selectedOptionId: 'A' }).expect(200)).body.data.question;
    expect(unchecked.feedback).toBeUndefined();
  });
});

describe('teacher configuration', () => {
  it('stores examination settings on the quiz and snapshots them on publish', async () => {
    const { teacher, quizId, version } = await setup({ passingPercentage: 60, navigationPolicy: 'sequential', requireFullscreen: true, violationPolicy: 'TERMINATE_ATTEMPT', violationLimit: 4, recoveryPolicy: 'TERMINATE_ON_REFRESH' });
    expect(version).toMatchObject({ passingPercentage: 60, navigationPolicy: 'sequential', requireFullscreen: true, violationPolicy: 'TERMINATE_ATTEMPT', violationLimit: 4, recoveryPolicy: 'TERMINATE_ON_REFRESH' });
    const quiz = (await teacher.get(`/api/teacher/quizzes/${quizId}`).expect(200)).body.data.quiz;
    expect(quiz).toMatchObject({ passingPercentage: 60, navigationPolicy: 'sequential', violationLimit: 4 });
  });

  it('applies unrestricted defaults to versions published before examination mode', async () => {
    const { student, assignmentId, version } = await setup();
    await QuizVersion.collection.updateOne({ _id: version._id }, { $unset: { passingPercentage: '', navigationPolicy: '', requireFullscreen: '', violationPolicy: '', violationLimit: '', recoveryPolicy: '' } });
    const info = (await student.get(`/api/student/quizzes/${assignmentId}`).expect(200)).body.data.quiz;
    expect(info).toMatchObject({ passingPercentage: null, passingMarks: null, navigationPolicy: 'free', requireFullscreen: false, violationPolicy: 'WARNING_ONLY', recoveryPolicy: 'ALLOW_RESUME' });
  });
});
