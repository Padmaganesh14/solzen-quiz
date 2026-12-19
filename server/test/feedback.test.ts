import crypto from 'node:crypto';
import { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { AIUsageLog, Class, Enrollment, FeedbackContent, Notification, QuizAssignment, QuizVersion, StudentAnswer, User } from '../src/models';
import { reportFeedback } from '../src/services/feedback/review';
import { buildFeedbackForVersion, drainFeedbackJobs, ensureFeedbackForOpenAssignments, loadFeedback, retryFeedback, servable, setProviderBackoff, type VersionQuestion } from '../src/services/feedback/service';
import { loginAs, seedWorld, type TestClient } from './helpers';
import { publishedAssignment, useMock } from './quiz-helpers';

const H = 'X-Exam-Session';
const newKey = () => crypto.randomUUID().replace(/-/g, '');
const LEAK = /correctOptionId|explanation|misconceptionTag|wrongIdea|whyRight|wrongOptions/;
const TAMIL = /[஀-௿]/;

beforeEach(() => setProviderBackoff([0]));

type Version = NonNullable<Awaited<ReturnType<typeof loadVersion>>>;
const loadVersion = (quizId: string) => QuizVersion.findOne({ quizId }).lean();

async function setup(quizOverrides: Record<string, unknown> = {}, configure?: (mock: ReturnType<typeof useMock>) => void) {
  const w = await seedWorld();
  const mock = useMock();
  configure?.(mock);
  const teacher = await loginAs('alpha.teacher', 'teacher');
  const ids = await publishedAssignment(teacher, w.a.klass._id.toString(), quizOverrides);
  await drainFeedbackJobs();
  const version = (await loadVersion(ids.quizId))!;
  const student = await loginAs('alpha.s1', 'student');
  return { w, mock, teacher, student, version, ...ids };
}

async function enter(student: TestClient, assignmentId: string) {
  const key = newKey();
  const res = await student.post(`/api/student/quizzes/${assignmentId}/start`, { sessionKey: key, acceptInstructions: true }).expect(201);
  return { key, attemptId: res.body.data.attemptId as string };
}

const wrongOf = (q: Version['questions'][number]) => q.options.find((o) => o.id !== q.correctOptionId)!.id;

/** Answers every question as given and submits. Returns the attempt id. */
async function answerAndSubmit(student: TestClient, assignmentId: string, version: Version, plan: Array<{ right: boolean; confidence?: string | null } | null>) {
  const { key, attemptId } = await enter(student, assignmentId);
  for (const [i, p] of plan.entries()) {
    if (!p) continue;
    const q = version.questions[i];
    await student.put(`/api/student/attempts/${attemptId}/answers`, { questionId: q.qid, selectedOptionId: p.right ? q.correctOptionId : wrongOf(q), ...(p.confidence !== undefined ? { confidence: p.confidence } : {}), seq: i + 1 }).set(H, key).expect(200);
  }
  await student.post(`/api/student/attempts/${attemptId}/submit`).set(H, key).expect(200);
  return attemptId;
}

describe('feedback is generated once, when a quiz is assigned', () => {
  it('builds every question in English and Tamil for the class band, then reuses it', async () => {
    const { w, mock, teacher, version, quizId, assignmentId } = await setup();
    const n = version.questions.length;
    expect(await QuizAssignment.findById(assignmentId).then((a) => a!.classBand)).toBe('9-10'); // "alpha Grade 9"
    expect(mock.feedbackCalls).toBe(n * 2);
    const rows = await FeedbackContent.find().lean();
    expect(rows).toHaveLength(n * 2);
    expect(rows.every((r) => r.status === 'ready' && r.band === '9-10' && r.content)).toBe(true);
    expect(rows.filter((r) => r.language === 'ta')).toHaveLength(n);

    // Another class in the same band: no new AI calls, every key served from the store.
    const sameBand = await Class.create({ institutionId: w.a.inst._id, name: 'alpha Grade 9 B', teacherIds: [w.a.teacher._id] });
    await Enrollment.create({ institutionId: w.a.inst._id, classId: sameBand._id, studentId: w.a.outsider._id });
    const now = Date.now();
    await teacher.post(`/api/teacher/quizzes/${quizId}/assign`, { classId: sameBand._id.toString(), startAt: new Date(now - 60_000), dueAt: new Date(now + 3600_000) }).expect(201);
    await drainFeedbackJobs();
    expect(mock.feedbackCalls).toBe(n * 2);
    expect(await AIUsageLog.countDocuments({ feature: 'feedback_generation', cacheHit: true })).toBe(n * 2);

    // A class 6-8 group needs its own explanations.
    const junior = await Class.create({ institutionId: w.a.inst._id, name: 'alpha juniors', gradeLevel: '7', teacherIds: [w.a.teacher._id] });
    const newcomer = await User.create({ role: 'student', institutionId: w.a.inst._id, fullName: 'alpha newcomer', username: 'alpha.new' });
    await Enrollment.create({ institutionId: w.a.inst._id, classId: junior._id, studentId: newcomer._id });
    const res = await teacher.post(`/api/teacher/quizzes/${quizId}/assign`, { classId: junior._id.toString(), startAt: new Date(now - 60_000), dueAt: new Date(now + 3600_000) }).expect(201);
    expect(res.body.data.classBand).toBe('6-8');
    await drainFeedbackJobs();
    expect(mock.feedbackCalls).toBe(n * 4);
    expect(await FeedbackContent.countDocuments({ band: '6-8', status: 'ready' })).toBe(n * 2);
  });

  it('sends only question content to the AI, never student data', async () => {
    const { w, mock } = await setup();
    const sent = JSON.stringify(mock.feedbackRequests);
    for (const s of [...w.a.students, w.a.outsider]) {
      expect(sent).not.toContain(s.fullName);
      expect(sent).not.toContain(s.username);
      expect(sent).not.toContain(s._id.toString());
    }
    expect(sent).not.toContain(w.a.inst._id.toString());
  });

  it('makes one AI call per key when builds run concurrently', async () => {
    const { mock, version } = await setup({}, (m) => (m.feedbackDelayMs = 30));
    const before = mock.feedbackCalls;
    await FeedbackContent.deleteMany({});
    await Promise.all([1, 2, 3].map(() => buildFeedbackForVersion(version._id, '11-12', { institutionId: version.institutionId })));
    expect(mock.feedbackCalls - before).toBe(version.questions.length * 2);
  });
});

describe('confidence and language are saved with each answer', () => {
  it('stores Sure / Not sure / Guessed, the language read in and time on question', async () => {
    const { student, version, assignmentId } = await setup();
    const { key, attemptId } = await enter(student, assignmentId);
    const [q0, q1] = version.questions;
    const save = (body: object) => student.put(`/api/student/attempts/${attemptId}/answers`, body).set(H, key);

    const r = await save({ questionId: q0.qid, selectedOptionId: 'A', confidence: 'guessed', language: 'ta', timeMs: 4200, seq: 1 }).expect(200);
    expect(r.body.data.question).toMatchObject({ confidence: 'guessed', language: 'ta' });
    expect(await StudentAnswer.findOne({ qid: q0.qid }).lean()).toMatchObject({ confidence: 'guessed', language: 'ta', timeMs: 4200 });
    // A resumed attempt continues the time already spent.
    expect((await student.get(`/api/student/attempts/${attemptId}`).expect(200)).body.data.questions[0].timeMs).toBe(4200);

    // An older client that sends no confidence keeps the stored one.
    await save({ questionId: q0.qid, selectedOptionId: 'A', seq: 2 }).expect(200);
    expect((await StudentAnswer.findOne({ qid: q0.qid }).lean())!.confidence).toBe('guessed');
    // Clearing the answer clears the confidence.
    await save({ questionId: q0.qid, selectedOptionId: null, seq: 3 }).expect(200);
    expect((await StudentAnswer.findOne({ qid: q0.qid }).lean())!.confidence).toBeNull();

    // Confidence needs an answer, and must be one of the three choices.
    await save({ questionId: q1.qid, selectedOptionId: null, confidence: 'sure', seq: 4 }).expect(400);
    await save({ questionId: q1.qid, selectedOptionId: 'A', confidence: 'certain', seq: 5 }).expect(400);

    // Resuming shows the saved choices.
    await save({ questionId: q1.qid, selectedOptionId: 'B', confidence: 'sure', seq: 6 }).expect(200);
    const view = (await student.get(`/api/student/attempts/${attemptId}`).expect(200)).body.data;
    expect(view.questions[1]).toMatchObject({ selectedOptionId: 'B', confidence: 'sure', language: 'en' });
    expect(JSON.stringify(view)).not.toMatch(LEAK);
  });
});

describe('the four feedback cases', () => {
  it('gives each case its own feedback after submit, without calling the AI', async () => {
    const { student, mock, version, assignmentId } = await setup();
    const callsBefore = mock.feedbackCalls;
    const attemptId = await answerAndSubmit(student, assignmentId, version, [
      { right: true, confidence: 'sure' },
      { right: true, confidence: 'guessed' },
      { right: false, confidence: 'sure' },
      { right: false, confidence: 'not_sure' },
    ]);
    const result = (await student.get(`/api/student/attempts/${attemptId}/result`).expect(200)).body.data;
    expect(mock.feedbackCalls).toBe(callsBefore); // a submit never calls the AI
    expect(result.feedbackLanguage).toBe('en');
    const [a, b, c, d] = result.questions.map((q: { feedback: { personal: Record<string, unknown> } }) => q.feedback.personal);

    // Right and Sure: one tip, nothing else.
    expect(a).toMatchObject({ case: 'right_sure', confidence: 'sure', source: 'ai', verdict: `Correct. The answer is ${version.questions[0].correctOptionId}.` });
    expect(a.tip).toBeTruthy();
    expect(a.whyRight).toBeUndefined();
    expect(a.explanation).toBeUndefined();
    // Right but Guessed: why it is right in 2-3 steps, plus a tip.
    expect(b).toMatchObject({ case: 'right_unsure', confidence: 'guessed' });
    expect(b.whyRight).toHaveLength(2);
    expect(b.tip).toBeTruthy();
    // Wrong and Sure: built on the wrong idea, a worked example, a check question, what to revise.
    expect(c).toMatchObject({ case: 'wrong_sure', verdict: `Not quite. The answer is ${version.questions[2].correctOptionId}.` });
    expect(c.explanation).toMatchObject({ thinking: expect.any(String), idea: expect.any(String), workedStep: expect.any(String) });
    expect(c.check).toMatchObject({ question: expect.any(String), language: 'en' });
    expect((c.check as { options: unknown[] }).options).toHaveLength(4);
    expect(c.revise).toBeTruthy();
    // Wrong and Not sure: simpler explanation from the basics and the building block to revise.
    expect(d).toMatchObject({ case: 'wrong_unsure' });
    expect(d.explanation).toMatchObject({ buildingBlock: expect.any(String) });
    expect((d.explanation as Record<string, unknown>).thinking).toBeUndefined();
    // The check question's answer is not revealed until it is answered.
    expect((c.check as Record<string, unknown>).answered).toBeUndefined();
    expect(JSON.stringify(c.check)).not.toMatch(/correctOptionId/);

    const stored = await StudentAnswer.find({ attemptId }).sort({ qid: 1 }).lean();
    const cases = new Map(stored.map((s) => [s.qid, s.feedbackCase]));
    expect(version.questions.map((q) => cases.get(q.qid))).toEqual(['right_sure', 'right_unsure', 'wrong_sure', 'wrong_unsure']);
  });

  it('serves Tamil feedback written in Tamil, and treats a missing confidence as not sure', async () => {
    const { student, version, assignmentId } = await setup();
    const attemptId = await answerAndSubmit(student, assignmentId, version, [{ right: false }, { right: true }, null, null]);
    const ta = (await student.get(`/api/student/attempts/${attemptId}/result?lang=ta`).expect(200)).body.data;
    const [a, b, c] = ta.questions.map((q: { feedback: { personal: Record<string, unknown> | null } }) => q.feedback.personal);
    expect(a).toMatchObject({ case: 'wrong_unsure', confidence: null, language: 'ta', source: 'ai' });
    expect(a.verdict).toMatch(TAMIL);
    expect(JSON.stringify(a.explanation)).toMatch(TAMIL);
    expect(b).toMatchObject({ case: 'right_unsure', language: 'ta' });
    expect(c).toBeNull(); // unanswered
    await student.get(`/api/student/attempts/${attemptId}/result?lang=fr`).expect(400);
  });

  it('never gives the same tip type twice in a row', async () => {
    const { student, version, assignmentId } = await setup();
    const attemptId = await answerAndSubmit(student, assignmentId, version, version.questions.map(() => ({ right: true, confidence: 'sure' })));
    const first = (await student.get(`/api/student/attempts/${attemptId}/result`).expect(200)).body.data.questions.map((q: { feedback: { personal: { tip: { type: string } } } }) => q.feedback.personal.tip.type);
    for (let i = 1; i < first.length; i++) expect(first[i]).not.toBe(first[i - 1]);
    // Stable on a second view, and the same types in Tamil.
    const again = (await student.get(`/api/student/attempts/${attemptId}/result?lang=ta`).expect(200)).body.data.questions.map((q: { feedback: { personal: { tip: { type: string } } } }) => q.feedback.personal.tip.type);
    expect(again).toEqual(first);
  });

  it('follows the quiz answer policy: no personal feedback when answers are hidden', async () => {
    const { student, version, assignmentId } = await setup({ showCorrectAnswers: false });
    const attemptId = await answerAndSubmit(student, assignmentId, version, [{ right: false, confidence: 'sure' }, null, null, null]);
    const result = (await student.get(`/api/student/attempts/${attemptId}/result`).expect(200)).body.data;
    expect(result.questions[0].feedback.personal).toBeUndefined();
    expect(JSON.stringify(result.questions)).not.toMatch(/thinking|whyRight/);
    await student.post(`/api/student/attempts/${attemptId}/check`, { questionId: version.questions[0].qid, selectedOptionId: 'A' }).expect(403);
  });
});

describe('Read in Tamil', () => {
  it('returns translated questions during the attempt without any answer information', async () => {
    const { w, student, version, assignmentId } = await setup();
    const { attemptId } = await enter(student, assignmentId);
    const res = await student.get(`/api/student/attempts/${attemptId}/translations?lang=ta`).expect(200);
    const data = res.body.data;
    expect(data.missing).toBe(0);
    for (const q of version.questions) {
      expect(data.items[q.qid].question).toMatch(TAMIL);
      expect(data.items[q.qid].options.map((o: { id: string }) => o.id)).toEqual(q.options.map((o) => o.id));
    }
    expect(JSON.stringify(res.body)).not.toMatch(LEAK);
    // Another student, even in the same class, cannot read this attempt.
    await (await loginAs('alpha.s2', 'student')).get(`/api/student/attempts/${attemptId}/translations`).expect(404);
    await (await loginAs('beta.s1', 'student')).get(`/api/student/attempts/${attemptId}/translations`).expect(404);
    void w;
  });

  it('leaves out questions whose Tamil content is not ready', async () => {
    const { student, version, assignmentId } = await setup();
    await FeedbackContent.updateMany({ language: 'ta' }, { status: 'failed' }).then(() => FeedbackContent.updateOne({ language: 'ta', status: 'failed' }, { status: 'ready' }));
    const { attemptId } = await enter(student, assignmentId);
    const data = (await student.get(`/api/student/attempts/${attemptId}/translations?lang=ta`).expect(200)).body.data;
    expect(Object.keys(data.items)).toHaveLength(1);
    expect(data.missing).toBe(version.questions.length - 1);
  });
});

describe('when only one language is ready', () => {
  const personalOf = async (student: TestClient, attemptId: string, lang: string) => (await student.get(`/api/student/attempts/${attemptId}/result?lang=${lang}`).expect(200)).body.data.questions.map((q: { feedback: { personal: any } }) => q.feedback.personal);

  it('falls back from Tamil to the personalised feedback in English', async () => {
    const { student, version, assignmentId } = await setup();
    await FeedbackContent.updateMany({ language: 'ta' }, { status: 'failed', content: null });
    const attemptId = await answerAndSubmit(student, assignmentId, version, [{ right: false, confidence: 'sure' }, null, null, null]);
    const [a] = await personalOf(student, attemptId, 'ta');
    expect(a).toMatchObject({ source: 'ai', language: 'en', verdict: expect.stringMatching(/^Not quite/) });
    expect(a.explanation.thinking).toBeTruthy();
  });

  it('still rotates tips when only the Tamil content is ready', async () => {
    const { student, version, assignmentId } = await setup();
    await FeedbackContent.updateMany({ language: 'en' }, { status: 'failed', content: null });
    const attemptId = await answerAndSubmit(student, assignmentId, version, version.questions.map(() => ({ right: true, confidence: 'sure' })));
    const types = (await personalOf(student, attemptId, 'ta')).map((p: any) => p.tip.type);
    for (let i = 1; i < types.length; i++) expect(types[i]).not.toBe(types[i - 1]);
  });

  it('lines up reused Tamil options written with other spacing', async () => {
    const { student, version, assignmentId } = await setup();
    const row = (await FeedbackContent.findOne({ language: 'ta' }).lean())!;
    const c = row.content as { translation: { question: string; options: Array<{ sourceText: string; text: string }> } };
    await FeedbackContent.updateOne({ _id: row._id }, { $set: { 'content.translation.options': c.translation.options.map((o) => ({ ...o, sourceText: `  ${o.sourceText} ` })) } });
    const { attemptId } = await enter(student, assignmentId);
    const data = (await student.get(`/api/student/attempts/${attemptId}/translations`).expect(200)).body.data;
    expect(data.missing).toBe(0);
    expect(Object.keys(data.items)).toHaveLength(version.questions.length);
  });
});

describe('restarts and locks', () => {
  it('resumes open assignments without counting cache hits or skipping the retry back-off', async () => {
    const { mock, version } = await setup();
    const failed = (await FeedbackContent.findOne({ language: 'en' }).lean())!;
    await FeedbackContent.updateOne({ _id: failed._id }, { status: 'failed', content: null, nextRetryAt: new Date(Date.now() + 3600_000) });
    await FeedbackContent.deleteOne({ language: 'ta', fingerprint: failed.fingerprint }); // interrupted before it started
    const before = mock.feedbackCalls;
    expect(await ensureFeedbackForOpenAssignments()).toBe(1);
    await drainFeedbackJobs();
    expect(mock.feedbackCalls - before).toBe(1); // only the missing one
    expect((await FeedbackContent.findById(failed._id).lean())!.status).toBe('failed');
    expect(await AIUsageLog.countDocuments({ feature: 'feedback_generation', cacheHit: true })).toBe(0);
    expect(await FeedbackContent.countDocuments({ status: 'ready' })).toBe(version.questions.length * 2 - 1);
  });

  it('stops calling the AI once another builder has taken over the row', async () => {
    const { mock, version } = await setup({}, (m) => {
      const original = m.feedback.bind(m);
      m.feedback = async (p) => {
        await FeedbackContent.updateOne({ 'question.text': p.question, language: p.language }, { lockOwner: 'someone-else' });
        m.feedbackFailNext = 1; // a retryable failure: without the ownership check it would be retried
        return original(p);
      };
    });
    expect(mock.feedbackCalls).toBe(version.questions.length * 2);
    expect(await FeedbackContent.countDocuments({ status: 'generating', lockOwner: 'someone-else' })).toBe(version.questions.length * 2);
  });
});

describe('Check yourself', () => {
  it('is graded on the server, answered once, and only after a wrong answer', async () => {
    const { student, version, assignmentId } = await setup();
    const { key, attemptId } = await enter(student, assignmentId);
    const [q0, q1] = version.questions;
    await student.post(`/api/student/attempts/${attemptId}/check`, { questionId: q0.qid, selectedOptionId: 'A' }).expect(409); // not submitted yet
    await student.put(`/api/student/attempts/${attemptId}/answers`, { questionId: q0.qid, selectedOptionId: wrongOf(q0), confidence: 'sure', seq: 1 }).set(H, key).expect(200);
    await student.put(`/api/student/attempts/${attemptId}/answers`, { questionId: q1.qid, selectedOptionId: q1.correctOptionId, confidence: 'sure', seq: 2 }).set(H, key).expect(200);
    await student.post(`/api/student/attempts/${attemptId}/submit`).set(H, key).expect(200);

    const first = (await student.post(`/api/student/attempts/${attemptId}/check`, { questionId: q0.qid, selectedOptionId: 'B' }).expect(200)).body.data;
    expect(first).toMatchObject({ selectedOptionId: 'B', isCorrect: false, correctOptionId: 'A', alreadyAnswered: false, language: 'en' }); // the mock's check answer is A
    expect(first.explanation).toBeTruthy();
    const second = (await student.post(`/api/student/attempts/${attemptId}/check`, { questionId: q0.qid, selectedOptionId: 'A' }).expect(200)).body.data;
    expect(second).toMatchObject({ selectedOptionId: 'B', isCorrect: false, alreadyAnswered: true });
    expect((await StudentAnswer.findOne({ attemptId, qid: q0.qid }).lean())!.check).toMatchObject({ selectedOptionId: 'B', isCorrect: false, language: 'en' });

    await student.post(`/api/student/attempts/${attemptId}/check`, { questionId: q1.qid, selectedOptionId: 'A' }).expect(400); // right answer: no check question
    await student.post(`/api/student/attempts/${attemptId}/check`, { questionId: version.questions[2].qid, selectedOptionId: 'A' }).expect(400); // unanswered

    // The result page shows the answered check, in the language it was answered in.
    const ta = (await student.get(`/api/student/attempts/${attemptId}/result?lang=ta`).expect(200)).body.data;
    expect(ta.questions[0].feedback.personal.check).toMatchObject({ language: 'en', answered: { selectedOptionId: 'B', isCorrect: false, correctOptionId: 'A' } });
  });
});

describe('when the AI fails or its output fails the checks', () => {
  it('serves interim feedback, retries 3 times, and keeps retrying later', async () => {
    const { student, mock, version, assignmentId } = await setup({}, (m) => (m.feedbackFailNext = 10_000));
    const n = version.questions.length;
    expect(mock.feedbackCalls).toBe(n * 2 * 4); // the first call and 3 retries
    expect(await FeedbackContent.countDocuments({ status: 'failed', nextRetryAt: { $ne: null } })).toBe(n * 2);

    const attemptId = await answerAndSubmit(student, assignmentId, version, [{ right: false, confidence: 'sure' }, { right: true, confidence: 'sure' }, null, null]);
    let result = (await student.get(`/api/student/attempts/${attemptId}/result?lang=ta`).expect(200)).body.data;
    expect(result.questions[0].feedback.personal).toMatchObject({ source: 'interim', language: 'en', case: 'wrong_sure' });
    // The one-line wrong idea behind the option this student chose, not the general explanation.
    const q0 = version.questions[0];
    const chosen = result.questions[0].selectedOptionId;
    const idea = (q0.options as Array<{ id: string; misconceptionTag?: string | null }>).find((o) => o.id === chosen)!.misconceptionTag;
    expect(idea).toBeTruthy();
    expect(result.questions[0].feedback.personal.wrongIdea).toBe(idea);
    expect(result.questions[0].feedback.personal.interim).toBeUndefined();
    // A right answer has no wrong idea, so it keeps the approved explanation.
    expect(result.questions[1].feedback.personal).toMatchObject({ source: 'interim', interim: version.questions[1].explanation });

    // The provider recovers; the sweeper retries once the back-off has passed.
    mock.feedbackFailNext = 0;
    expect(await retryFeedback(50, new Date(Date.now() + 60 * 60_000))).toBe(n * 2);
    expect(await FeedbackContent.countDocuments({ status: 'ready' })).toBe(n * 2);
    result = (await student.get(`/api/student/attempts/${attemptId}/result`).expect(200)).body.data;
    expect(result.questions[0].feedback.personal).toMatchObject({ source: 'ai', case: 'wrong_sure' });
  });

  it('regenerates once when the class-band checks fail, then holds it for teacher review', async () => {
    let target = '';
    const { student, mock, version, assignmentId } = await setup({}, (m) => {
      m.feedbackInvalidWhen = (p, nth) => {
        target ||= p.question;
        // The first question's English content is always invalid; the second's only on its first try.
        return (p.question === target && p.language === 'en') || (p.question !== target && p.language === 'en' && nth === 1 && p.question.includes(' 2 '));
      };
    });
    const firstEn = await FeedbackContent.findOne({ 'question.text': target, language: 'en' }).lean();
    expect(firstEn).toMatchObject({ status: 'needs_review', content: null, calls: 2 });
    expect(firstEn!.issues.join()).toMatch(/words \(must be 80-150\)/);
    expect(firstEn!.draft).toBeTruthy();
    expect(mock.feedbackRequests.filter((r) => r.question === target && r.language === 'en')[1].retryIssues?.length).toBeGreaterThan(0);
    expect(await FeedbackContent.countDocuments({ status: 'ready' })).toBe(version.questions.length * 2 - 1);

    // Held content is never shown: the student gets interim feedback instead.
    const idx = version.questions.findIndex((q) => q.question === target);
    const attemptId = await answerAndSubmit(student, assignmentId, version, version.questions.map(() => ({ right: false, confidence: 'not_sure' })));
    const result = (await student.get(`/api/student/attempts/${attemptId}/result`).expect(200)).body.data;
    expect(result.questions[idx].feedback.personal.source).toBe('interim');
  });

  it('holds back content when the AI solves the question differently from the answer key', async () => {
    let target = '';
    const { version } = await setup({}, (m) => {
      m.feedbackDisputeWhen = (p) => (target ||= p.question) === p.question && p.language === 'en';
    });
    const row = await FeedbackContent.findOne({ 'question.text': target, language: 'en' }).lean();
    expect(row!.status).toBe('disputed');
    expect(row!.issues[0]).toMatch(/differs from the answer key/);
    expect(version.questions.some((q) => q.question === target)).toBe(true);
  });

  it('never overwrites feedback written by a teacher', async () => {
    const { mock, version, student, assignmentId } = await setup();
    const q0 = version.questions[0];
    const row = await FeedbackContent.findOne({ 'question.text': q0.question, language: 'en' }).lean();
    const teacherContent = { ...(row!.content as object), revise: 'Teacher note: revise place value.' };
    await FeedbackContent.updateOne({ _id: row!._id }, { source: 'teacher', status: 'failed', content: teacherContent });
    const before = mock.feedbackCalls;
    await buildFeedbackForVersion(version._id, '9-10', { institutionId: version.institutionId });
    await retryFeedback(50, new Date(Date.now() + 24 * 3600_000));
    expect(mock.feedbackCalls).toBe(before);
    expect((await FeedbackContent.findById(row!._id).lean())!.content).toMatchObject({ revise: 'Teacher note: revise place value.' });

    const attemptId = await answerAndSubmit(student, assignmentId, version, [{ right: false, confidence: 'not_sure' }, null, null, null]);
    const result = (await student.get(`/api/student/attempts/${attemptId}/result`).expect(200)).body.data;
    expect(result.questions[0].feedback.personal).toMatchObject({ source: 'ai', revise: 'Teacher note: revise place value.' });
  });
});

describe('teacher review, school versions and reports', () => {
  const url = (quizId: string, key = '') => `/api/teacher/quizzes/${quizId}/explanations${key && `/${key}`}`;

  it('keeps a teacher’s edit inside their school and never changes the shared explanation', async () => {
    const { w, teacher, student, version, quizId, assignmentId } = await setup();
    const items = (await teacher.get(url(quizId)).expect(200)).body.data.items;
    expect(items).toHaveLength(version.questions.length * 2);
    const item = items.find((i: { number: number; language: string }) => i.number === 1 && i.language === 'en');
    expect(item.state).toBe('ready');
    const shared = await FeedbackContent.findOne({ cacheKey: item.key }).lean();
    const sharedRevise = (shared!.content as { revise: string }).revise;

    const edit = { ...item.content, revise: 'Our school: revise place value.' };
    await teacher.put(url(quizId, item.key), { ...edit, revise: ' ' }).expect(400);
    await teacher.put(url(quizId, item.key), { ...edit, wrongOptions: edit.wrongOptions.slice(1) }).expect(400);
    expect((await teacher.put(url(quizId, item.key), edit).expect(200)).body.data.item.state).toBe('edited');

    const attemptId = await answerAndSubmit(student, assignmentId, version, [{ right: false, confidence: 'not_sure' }, null, null, null]);
    const revise = async () => (await student.get(`/api/student/attempts/${attemptId}/result`).expect(200)).body.data.questions[0].feedback.personal.revise;
    expect(await revise()).toBe('Our school: revise place value.');

    // The shared row is exactly what it was, and another school still reads it.
    expect(await FeedbackContent.findOne({ cacheKey: item.key }).lean()).toEqual(shared);
    const q = version.questions[0] as unknown as VersionQuestion;
    expect(servable((await loadFeedback(w.b.inst._id, [q], '9-10', 'en')).get(q.qid))!.revise).toBe(sharedRevise);

    // Other teachers can't reach it through this quiz.
    await (await loginAs('beta.teacher', 'teacher')).put(url(quizId, item.key), edit).expect(404);
    await (await loginAs('alpha.teacher2', 'teacher')).get(url(quizId)).expect(404);

    await teacher.del(url(quizId, item.key)).expect(200);
    expect(await revise()).toBe(sharedRevise);
  });

  it('lets a teacher complete an explanation that failed the checks', async () => {
    let target = '';
    const { teacher, student, version, quizId, assignmentId } = await setup({}, (m) => {
      m.feedbackInvalidWhen = (p) => (target ||= p.question) === p.question && p.language === 'en';
    });
    const item = (await teacher.get(url(quizId)).expect(200)).body.data.items[0]; // waiting items come first
    expect(item).toMatchObject({ state: 'needs_review', question: target, language: 'en' });
    expect(item.issues.length).toBeGreaterThan(0);
    await teacher.put(url(quizId, item.key), { ...item.content, basics: { idea: 'Teacher idea.', workedStep: 'Teacher step.', buildingBlock: 'Place value' } }).expect(200);

    const attemptId = await answerAndSubmit(student, assignmentId, version, version.questions.map(() => ({ right: false, confidence: 'guessed' })));
    const result = (await student.get(`/api/student/attempts/${attemptId}/result`).expect(200)).body.data;
    expect(result.questions[item.number - 1].feedback.personal).toMatchObject({ source: 'ai', explanation: { idea: 'Teacher idea.' } });
    expect((await FeedbackContent.findOne({ cacheKey: item.key }).lean())!.status).toBe('needs_review');
  });

  it('hides an explanation after 3 reports in a school until a teacher keeps or corrects it', async () => {
    const { w, teacher, student, version, quizId, assignmentId } = await setup();
    const q = version.questions[0] as unknown as VersionQuestion;
    const attemptId = await answerAndSubmit(student, assignmentId, version, [{ right: false, confidence: 'sure' }, null, null, null]);
    const personal = async () => (await student.get(`/api/student/attempts/${attemptId}/result`).expect(200)).body.data.questions[0].feedback.personal;
    const report = () => student.post(`/api/student/attempts/${attemptId}/report`, { questionId: q.qid, language: 'en' });

    await reportFeedback(w.a.inst._id, new Types.ObjectId(), q, '9-10', 'en');
    await reportFeedback(w.a.inst._id, new Types.ObjectId(), q, '9-10', 'en');
    await reportFeedback(w.b.inst._id, new Types.ObjectId(), q, '9-10', 'en'); // another school's report doesn't count here
    expect((await personal()).source).toBe('ai');
    await report().expect(200);
    expect((await personal()).source).toBe('interim');
    await report().expect(409);
    expect(await Notification.countDocuments({ userId: w.a.teacher._id, type: 'feedback_reported' })).toBe(1);
    expect(servable((await loadFeedback(w.b.inst._id, [q], '9-10', 'en')).get(q.qid))).toBeTruthy();

    const item = (await teacher.get(url(quizId)).expect(200)).body.data.items[0];
    expect(item).toMatchObject({ state: 'hidden', reports: 3, number: 1 });
    expect((await teacher.post(`${url(quizId, item.key)}/keep`, {}).expect(200)).body.data.item).toMatchObject({ state: 'ready', reports: 0 });
    expect((await personal()).source).toBe('ai');

    // One student counts once, and sees that they have reported it.
    await report().expect(200);
    await report().expect(200);
    expect(await personal()).toMatchObject({ source: 'ai', reported: true });
  });
});
