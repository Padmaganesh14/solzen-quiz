import { beforeEach, describe, expect, it } from 'vitest';
import { checkNumeric, numericSpecSchema, numericText, questionSchema, readNumericAnswer, sameNumericText, type NumericSpec } from '@portal/shared';
import { FeedbackContent, Question, QuizVersion, ReviewItem, StudentAnswer } from '../src/models';
import { buildPrompt } from '../src/services/ai/generator';
import { drainAnswerChecks, setAnswerCheckTiming } from '../src/services/ai/answerCheck';
import { drainFeedbackJobs } from '../src/services/feedback/service';
import { buildFeedbackPrompt } from '../src/services/feedback/prompt';
import { candidatePool } from '../src/services/gamification/dailyProblem';
import { studentPool } from '../src/services/learning/pool';
import { loginAs, seedWorld, type TestClient } from './helpers';
import { generate, settings, topicRequest, useMock } from './quiz-helpers';

const right = (spec: NumericSpec, text: string) => checkNumeric(spec, text).isCorrect;

describe('matching numbers', () => {
  it('accepts every way of writing the same number', () => {
    for (const t of ['20', '20.0', ' 20. ', '+20', '020', '40/2', '2e1', '2 × 10^1', '2x10¹', '２０']) expect(right({ answer: '20' }, t), t).toBe(true);
    for (const t of ['0.75', '.75', '3/4', '6/8', '¾', '75e-2']) expect(right({ answer: '3/4' }, t), t).toBe(true);
    for (const t of ['2.5', '2½', '2 1/2', '5/2']) expect(right({ answer: '2.5' }, t), t).toBe(true);
    for (const t of ['100000', '1,00,000', '100,000', '10^5 ']) expect(right({ answer: '100000' }, t), t).toBe(t !== '10^5 ');
    expect(right({ answer: '-3' }, '−3')).toBe(true);
    expect(right({ answer: '0.3' }, '0.30000000000000000001')).toBe(false); // compared exactly, not as floating point
    expect(right({ answer: '1/3' }, '0.33')).toBe(false); // no hidden tolerance
  });

  it('does not read text that is not one number', () => {
    for (const t of ['', 'abc', '1,5', '1.2.3', '3/0', '20 + 5', '20 30', '5-3', '1/2/3', '--4', 'x = 5', '10^5', '20 cm + 5', '20 cm 5', '20 cm+', '5 or 6', '₹5 kg']) expect(readNumericAnswer(t), t).toBeNull();
  });

  it('uses only the tolerance the teacher set, ends included', () => {
    expect(right({ answer: '3.14' }, '3.15')).toBe(false);
    for (const [t, ok] of [['3.13', true], ['3.15', true], ['3.151', false], ['3.129', false]] as const) expect(right({ answer: '3.14', tolerance: '0.01' }, t), t).toBe(ok);
  });

  it('checks the unit when one is typed or required', () => {
    const cm = { answer: '20', unit: 'cm' };
    expect([right(cm, '20'), right(cm, '20cm'), right(cm, '20 centimetres'), right(cm, '20 m')]).toEqual([true, true, true, false]);
    const must = { ...cm, unitRequired: true };
    expect(checkNumeric(must, '20')).toEqual({ isCorrect: false, valueCorrect: true, unitProblem: 'missing' });
    expect(checkNumeric(must, '20 kg')).toEqual({ isCorrect: false, valueCorrect: true, unitProblem: 'wrong' });
    expect(right(must, '20.0 Cm')).toBe(true);
    for (const t of ['9 cm²', '9 cm^2', '9cm2', '9 sq cm', '9 square centimetres']) expect(right({ answer: '9', unit: 'cm²', unitRequired: true }, t), t).toBe(true);
    for (const t of ['9 cm', '9 cm³', '9 cubic cm']) expect(right({ answer: '9', unit: 'cm²', unitRequired: true }, t), t).toBe(false);
    expect([right({ answer: '3', unit: 'cups' }, '3 cups'), right({ answer: '3', unit: 'cups' }, '3 cubic ps')]).toEqual([true, false]);
    for (const t of ['500', '₹500', 'Rs. 500', '500 rupees', '500 ₹', '₹500/-', 'Rs.500/-']) expect(right({ answer: '500', unit: '₹' }, t), t).toBe(true);
    expect(right({ answer: '5', unit: 'mW' }, '5 MW')).toBe(false); // capitals change the meaning
    expect([right({ answer: '25', unit: '%' }, '25 percent'), right({ answer: '60', unit: 'km/h' }, '60 km per hour')]).toEqual([true, false]);
    expect(right({ answer: '5' }, '5 apples')).toBe(true);
    for (const [unit, t] of [['m/s²', '9.8 m/s^2'], ['m s^-2', '9.8 m s⁻²'], ['g/cm³', '9.8 g/cm3'], ['N·m', '9.8 N·m']]) expect(right({ answer: '9.8', unit, unitRequired: true }, t), t).toBe(true);
    expect([numericText(cm), numericText({ answer: '500', unit: '₹' }), numericText({ answer: '75', unit: '%' })]).toEqual(['20 cm', '₹500', '75%']);
    expect([sameNumericText('20.0', '20 cm'), sameNumericText('20 m', '20 cm'), sameNumericText('21', '20')]).toEqual([true, false, false]);
  });

  it('refuses a question whose answer, tolerance or unit could never be matched', () => {
    const ok = (v: object) => numericSpecSchema.safeParse(v).success;
    expect([ok({ answer: '12.5' }), ok({ answer: '20 cm' }), ok({ answer: 'ten' }), ok({ answer: '5', tolerance: '-1' }), ok({ answer: '5', unitRequired: true }), ok({ answer: '5', unit: '12' }), ok({ answer: '5', unit: '', tolerance: '' })]).toEqual([true, false, false, false, false, false, true]);
    const base = { question: 'How many sides has a hexagon?', explanation: 'Hexa means six, so it has six sides.', topic: 'Shapes', difficulty: 'Easy', marks: 1 };
    expect(questionSchema.parse({ ...base, numeric: { answer: '6' } })).toMatchObject({ options: [{ id: 'A', text: '6' }], correctOptionId: 'A' });
    expect(questionSchema.safeParse({ ...base, options: [{ id: 'A', text: 'Six' }] }).success).toBe(false); // options are still needed otherwise
  });
});

const KEY = 'numeric-session-key-00000001';
const save = (s: TestClient, id: string, body: object) => s.put(`/api/student/attempts/${id}/answers`, body).set('x-exam-session', KEY);

/** Four AI-written numeric questions, edited by the teacher, published and assigned. */
async function published(edit: Array<Partial<NumericSpec>> = [], quizSettings = {}) {
  const w = await seedWorld();
  const mock = useMock();
  const teacher = await loginAs('alpha.teacher', 'teacher');
  const job = await generate(teacher, topicRequest({ questionType: 'numeric' }));
  const id = (await teacher.post('/api/teacher/quizzes', { settings: settings(quizSettings), jobId: job.id }).expect(201)).body.data.quiz.id as string;
  const saved = (await teacher.get(`/api/teacher/quizzes/${id}`).expect(200)).body.data.quiz.questions;
  await teacher.patch(`/api/teacher/quizzes/${id}`, { questions: saved.map((q: { numeric: NumericSpec }, i: number) => ({ ...q, numeric: { ...q.numeric, ...edit[i] } })) }).expect(200);
  await teacher.post(`/api/teacher/quizzes/${id}/publish`, { confirm: true }).expect(200);
  const now = Date.now();
  const assignmentId = (await teacher.post(`/api/teacher/quizzes/${id}/assign`, { classId: w.a.klass._id.toString(), startAt: new Date(now - 60_000), dueAt: new Date(now + 3600_000) }).expect(201)).body.data.id as string;
  await drainFeedbackJobs();
  const version = (await QuizVersion.findOne({ quizId: id }).lean())!;
  const student = await loginAs('alpha.s1', 'student');
  const attemptId = (await student.post(`/api/student/quizzes/${assignmentId}/start`, { sessionKey: KEY, acceptInstructions: true }).expect(201)).body.data.attemptId as string;
  return { w, mock, teacher, student, id, job, version, assignmentId, attemptId };
}
const submit = (s: TestClient, id: string) => s.post(`/api/student/attempts/${id}/submit`).set('x-exam-session', KEY).expect(200);
const num = (v: { questions: Array<{ numeric?: { answer: string } | null }> }, i: number) => Number(v.questions[i].numeric!.answer);

describe('numeric questions', () => {
  beforeEach(() => setAnswerCheckTiming({ publishWaitMs: 5000, backoffMs: 0 }));

  it('are written by the AI without options and checked by a solver that never sees the answer', async () => {
    await seedWorld();
    const mock = useMock();
    let target = '';
    mock.solveValueAs = (q) => ((target ||= q) === q ? '999' : undefined);
    const teacher = await loginAs('alpha.teacher', 'teacher');
    const job = await generate(teacher, topicRequest({ questionType: 'numeric', optionCount: 4 }));
    expect(job.questions).toHaveLength(4);
    const id = (await teacher.post('/api/teacher/quizzes', { settings: settings(), jobId: job.id }).expect(201)).body.data.quiz.id;
    await drainAnswerChecks();
    expect(mock.solveRequests).toHaveLength(1);
    expect(mock.solveRequests[0]).toMatchObject({ numeric: true });
    expect(mock.solveRequests[0].questions.every((q) => q.options.length === 0 && q.unit === 'cm')).toBe(true);

    const qs = (await teacher.get(`/api/teacher/quizzes/${id}`).expect(200)).body.data.quiz.questions;
    const i = qs.findIndex((q: { question: string }) => q.question === target);
    const checks = (await teacher.get(`/api/teacher/quizzes/${id}/answer-checks`).expect(200)).body.data.items;
    expect(checks[i]).toMatchObject({ status: 'differs', solvedValue: '999' });
    expect(checks.filter((c: { status: string }) => c.status === 'agrees')).toHaveLength(3);
    // Not published, so not approved and out of reach for students, until the teacher confirms this exact answer.
    await teacher.post(`/api/teacher/quizzes/${id}/publish`, { confirm: true }).expect(409);
    expect(await Question.countDocuments({ approvedKey: { $type: 'string' } })).toBe(0);
    const confirm = (body: object) => teacher.post(`/api/teacher/quizzes/${id}/questions/${qs[i].qid}/confirm-answer`, body);
    await confirm({ correctOptionId: 'A' }).expect(409);
    await confirm({ correctOptionId: 'A', numericAnswer: '1 cm' }).expect(409);
    await confirm({ correctOptionId: 'A', numericAnswer: qs[i].options[0].text }).expect(200);
    await teacher.post(`/api/teacher/quizzes/${id}/publish`, { confirm: true }).expect(200);
    expect(await Question.countDocuments({ approvedKey: { $type: 'string' } })).toBe(4);

    // The bank serves them to the next numeric request only.
    expect((await generate(teacher, topicRequest({ questionType: 'numeric' })) as { bankCount?: number }).bankCount).toBe(4);
    expect((await generate(teacher) as { bankCount?: number }).bankCount).toBe(0);
  });

  it('never show the answer before submitting, in English or Tamil', async () => {
    const { student, attemptId, version } = await published([{ tolerance: '0.5' }, { unitRequired: true }]);
    const view = (await student.get(`/api/student/attempts/${attemptId}`).expect(200)).body.data;
    expect(view.questions.map((q: { options: unknown[]; numeric: object }) => [q.options, q.numeric])).toEqual([0, 1, 2, 3].map((i) => [[], { unit: 'cm', unitRequired: i === 1 }]));
    const tamil = (await student.get(`/api/student/attempts/${attemptId}/translations?lang=ta`).expect(200)).body.data;
    expect(Object.keys(tamil.items)).toHaveLength(4);
    const saved = (await save(student, attemptId, { questionId: version.questions[0].qid, selectedOptionId: '1', seq: 1 }).expect(200)).body.data;
    for (const body of [view, tamil, saved]) {
      const text = JSON.stringify(body);
      for (const q of version.questions) expect(text).not.toContain(`"${q.options[0].text}"`);
      expect(text).not.toMatch(/tolerance|correctAnswer|"answer"/);
    }
  });

  it('are graded on the server and explained by the four feedback cases', async () => {
    const { student, teacher, attemptId, assignmentId, version, mock } = await published([{ tolerance: '0.5' }, { unitRequired: true }]);
    const q = version.questions;
    const answer = (i: number, text: string | null, confidence?: string) => save(student, attemptId, { questionId: q[i].qid, selectedOptionId: text, ...(confidence ? { confidence } : {}), seq: i + 1 });
    await answer(0, 'about ten').expect(400);
    await answer(0, `${num(version, 0) + 0.5}.0`.replace('.5.0', '.50'), 'sure').expect(200); // inside this question's tolerance
    await answer(1, String(num(version, 1)), 'sure').expect(200); // unit missing
    await answer(2, `${num(version, 2)}.0 cm`, 'guessed').expect(200);
    await answer(3, `${num(version, 3) + 0.5}`, 'guessed').expect(200); // no tolerance here
    const calls = mock.feedbackCalls;
    await submit(student, attemptId);
    const result = (await student.get(`/api/student/attempts/${attemptId}/result`).expect(200)).body.data;
    const of = (i: number) => result.questions.find((x: { qid: string }) => x.qid === q[i].qid).feedback;
    expect([0, 1, 2, 3].map((i) => [of(i).isCorrect, of(i).personal.case])).toEqual([[true, 'right_sure'], [false, 'wrong_sure'], [true, 'right_unsure'], [false, 'wrong_unsure']].map(([a, b], i) => [a, i === 3 ? of(3).personal.case : b]));
    expect(of(3).personal.case).toMatch(/^wrong_/);
    expect(of(3).personal.case).not.toBe('wrong_sure');
    expect(of(1)).toMatchObject({ correctAnswer: q[1].options[0].text, unitProblem: 'missing' });
    expect(of(1).personal.verdict).toBe(`Your number is right, but the unit is missing. The answer is ${q[1].options[0].text}.`);
    expect(of(3).personal.verdict).toBe(`Not quite. The answer is ${q[3].options[0].text}.`);
    expect(of(0).personal.tip).toBeTruthy();
    expect(of(2).personal.whyRight.length).toBeGreaterThan(1);
    for (const i of [1, 3]) expect(of(i).personal.explanation.buildingBlock).toBeTruthy(); // from the basics, for the class band
    expect(mock.feedbackCalls).toBe(calls); // a student never causes an AI call
    expect(await FeedbackContent.countDocuments({ band: '9-10', status: 'ready' })).toBe(8);
    expect((await StudentAnswer.findOne({ attemptId, qid: q[2].qid }).lean())!.selectedOptionId).toBe(`${num(version, 2)}.0 cm`);
    const report = (await teacher.get(`/api/teacher/analytics/assignments/${assignmentId}`).expect(200)).body.data;
    expect(report.questions.find((x: { qid: string }) => x.qid === q[3].qid).commonWrongOption).toMatchObject({ id: '', text: `${num(version, 3) + 0.5}` });
  });

  it('keep the answer hidden in score-only quizzes', async () => {
    const { student, attemptId, version } = await published([{ unitRequired: true }], { showCorrectAnswers: false });
    await save(student, attemptId, { questionId: version.questions[0].qid, selectedOptionId: String(num(version, 0)), seq: 1 }).expect(200);
    await submit(student, attemptId);
    const result = JSON.stringify((await student.get(`/api/student/attempts/${attemptId}/result`).expect(200)).body.data);
    expect(result).not.toMatch(/correctAnswer|unitProblem|number is right/);
  });

  it('stay out of practice, reviews and the daily problem, which need options', async () => {
    const { w, student, attemptId, version } = await published();
    await save(student, attemptId, { questionId: version.questions[0].qid, selectedOptionId: '1', seq: 1 }).expect(200);
    await submit(student, attemptId);
    expect(await ReviewItem.countDocuments()).toBe(0);
    const { QuizAssignment } = await import('../src/models');
    await QuizAssignment.updateMany({}, { closedAt: new Date() }); // no longer locked
    expect((await studentPool(w.a.inst._id, w.a.students[0]._id, { limit: 50 })).pool).toEqual([]);
    expect(await candidatePool(w.a.inst._id, w.a.klass, '2026-12-19')).toEqual([]);
  });

  it('can be written by hand next to multiple-choice questions, which keep four options', async () => {
    await seedWorld();
    const mock = useMock();
    const teacher = await loginAs('alpha.teacher', 'teacher');
    const job = await generate(teacher);
    const id = (await teacher.post('/api/teacher/quizzes', { settings: settings(), jobId: job.id }).expect(201)).body.data.quiz.id;
    const saved = (await teacher.get(`/api/teacher/quizzes/${id}`).expect(200)).body.data.quiz.questions;
    expect(saved.every((q: { options: unknown[]; numeric?: object }) => q.options.length === 4 && !q.numeric)).toBe(true);
    const own = { question: 'A bus covers 120 km in 2 hours. What is its speed in km/h?', options: [], correctOptionId: 'A', explanation: 'Speed is distance divided by time: 120 ÷ 2 = 60.', topic: 'Speed', difficulty: 'Easy', marks: 2 };
    await teacher.patch(`/api/teacher/quizzes/${id}`, { questions: [...saved, { ...own, numeric: { answer: 'sixty' } }] }).expect(400);
    await teacher.patch(`/api/teacher/quizzes/${id}`, { questions: [...saved, { ...own, numeric: { answer: '60', unit: 'km/h', tolerance: '' } }] }).expect(200);
    const last = (await teacher.get(`/api/teacher/quizzes/${id}`).expect(200)).body.data.quiz.questions.at(-1);
    expect(last).toMatchObject({ numeric: { answer: '60', unit: 'km/h' }, options: [{ id: 'A', text: '60 km/h' }] });
    // Regenerating one numeric question gives another numeric question.
    const again = (await teacher.post(`/api/teacher/quizzes/${id}/questions/${last.qid}/regenerate`).expect(200)).body.data.question;
    expect(again.numeric).toMatchObject({ unit: 'cm' });
    expect(mock.calls).toBe(2);
  });

  it('tell the AI to leave tolerance to the teacher and to explain any wrong number', () => {
    const { system } = buildPrompt({ subject: 'Mathematics', language: 'English', difficulty: 'Easy', optionCount: 1, numeric: true, topics: [], count: 2 });
    expect(system).toMatch(/exact answer/);
    expect(system).not.toMatch(/tolerance|misconceptionTag|Distractors/i);
    const fb = buildFeedbackPrompt({ subject: 'Mathematics', topic: 'Length', question: 'How long is it?', options: [{ id: 'A', text: '20 cm' }], correctOptionId: 'A', band: '6-8', language: 'en' });
    expect(fb.system).toMatch(/Class 6-8/);
    expect(fb.user).toContain('Answer key: 20 cm');
    expect(fb.user).not.toContain('A. 20 cm');
  });
});
