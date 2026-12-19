import { beforeEach, describe, expect, it } from 'vitest';
import { AIUsageLog, AnswerCheck, AuditLog, Quiz, QuizVersion } from '../src/models';
import { drainAnswerChecks, queueAnswerChecks, setAnswerCheckTiming, type CheckableQuestion } from '../src/services/ai/answerCheck';
import { loginAs, seedWorld, type TestClient } from './helpers';
import { generate, settings, useMock } from './quiz-helpers';

beforeEach(() => setAnswerCheckTiming({ publishWaitMs: 5000, backoffMs: 0 }));

async function setup(configure?: (m: ReturnType<typeof useMock>) => void) {
  const w = await seedWorld();
  const mock = useMock();
  configure?.(mock);
  const teacher = await loginAs('alpha.teacher', 'teacher');
  const job = await generate(teacher);
  const id = (await teacher.post('/api/teacher/quizzes', { settings: settings(), jobId: job.id }).expect(201)).body.data.quiz.id as string;
  await drainAnswerChecks();
  return { w, mock, teacher, id };
}
const questionsOf = async (t: TestClient, id: string) => (await t.get(`/api/teacher/quizzes/${id}`).expect(200)).body.data.quiz.questions;
const checksOf = async (t: TestClient, id: string) => (await t.get(`/api/teacher/quizzes/${id}/answer-checks`).expect(200)).body.data.items;
const publish = (t: TestClient, id: string) => t.post(`/api/teacher/quizzes/${id}/publish`, { confirm: true });
const wrongFor = (q: { options: Array<{ id: string }>; correctOptionId: string }) => q.options.find((o) => o.id !== q.correctOptionId)!.id;

describe('independent answer check', () => {
  it('solves AI-written questions in the background, without showing the solver the key', async () => {
    const { mock, teacher, id } = await setup();
    expect(mock.solveCalls).toBe(1); // one call for the whole quiz
    expect(JSON.stringify(mock.solveRequests)).not.toMatch(/correctOptionId|explanation|misconceptionTag/);
    expect((await checksOf(teacher, id)).map((c: { status: string }) => c.status)).toEqual(['agrees', 'agrees', 'agrees', 'agrees']);
    await publish(teacher, id).expect(200);
    expect(mock.solveCalls).toBe(1);
    expect(await AIUsageLog.countDocuments({ feature: 'answer_check', status: 'success' })).toBe(1);
  });

  it('blocks publishing when the solution differs, until the teacher confirms', async () => {
    let target = '';
    const { teacher, id } = await setup((m) => (m.solveAs = (q) => ((target ||= q) === q ? 'NONE' : undefined)));
    const questions = await questionsOf(teacher, id);
    const i = questions.findIndex((q: { question: string }) => q.question === target);
    const res = await publish(teacher, id).expect(409);
    expect(res.body.error).toMatchObject({ code: 'ANSWER_CHECK_REQUIRED', message: `Check the answer to question ${i + 1}: correct it or confirm it.` });
    expect((await checksOf(teacher, id))[i]).toMatchObject({ status: 'differs', solvedOptionId: null });
    expect(await QuizVersion.countDocuments()).toBe(0);

    const confirm = (body: object, t = teacher) => t.post(`/api/teacher/quizzes/${id}/questions/${questions[i].qid}/confirm-answer`, body);
    await confirm({ correctOptionId: wrongFor(questions[i]) }).expect(409); // not the saved answer
    await confirm({ correctOptionId: questions[i].correctOptionId }, await loginAs('alpha.teacher2', 'teacher')).expect(404);
    await confirm({ correctOptionId: questions[i].correctOptionId }).expect(200);
    expect(await AuditLog.countDocuments({ action: 'quiz.answer_confirmed' })).toBe(1);

    // Saving without changing the question keeps the confirmation.
    await teacher.patch(`/api/teacher/quizzes/${id}`, { questions: await questionsOf(teacher, id) }).expect(200);
    expect((await checksOf(teacher, id))[i].status).toBe('confirmed');
    await publish(teacher, id).expect(200);
  });

  it('catches a wrong key, accepts the corrected one without another AI call, and drops a confirmation when the answer changes', async () => {
    const { mock, teacher, id } = await setup();
    const questions = await questionsOf(teacher, id);
    const right = questions[0].correctOptionId;
    const wrong = wrongFor(questions[0]);
    const save = async (correctOptionId: string) => {
      await teacher.patch(`/api/teacher/quizzes/${id}`, { questions: questions.map((q: object, i: number) => (i ? q : { ...q, correctOptionId })) }).expect(200);
      await drainAnswerChecks();
    };
    await save(wrong);
    expect((await checksOf(teacher, id))[0]).toMatchObject({ status: 'differs', solvedOptionId: right });
    await publish(teacher, id).expect(409);
    await teacher.post(`/api/teacher/quizzes/${id}/questions/${questions[0].qid}/confirm-answer`, { correctOptionId: wrong }).expect(200);
    await save(questions[0].options.find((o: { id: string }) => o.id !== wrong && o.id !== right).id);
    expect((await checksOf(teacher, id))[0].status).toBe('differs'); // the confirmation was for another answer
    await save(right);
    expect(mock.solveCalls).toBe(1);
    await publish(teacher, id).expect(200);
  });

  it('asks the teacher to confirm when the AI is down, and checks again on the next publish', async () => {
    const { mock, teacher, id } = await setup((m) => (m.solveFailNext = 1000));
    expect(mock.solveCalls).toBe(4); // the first call and 3 retries
    expect((await checksOf(teacher, id)).every((c: { status: string }) => c.status === 'failed')).toBe(true);
    expect((await publish(teacher, id).expect(409)).body.error.message).toMatch(/couldn’t check the answer to questions 1, 2, 3, 4/);
    mock.solveFailNext = 0;
    await publish(teacher, id).expect(200);
  });

  it('does not check questions the teacher wrote, and checks drafts made before this feature on publish', async () => {
    const { mock, teacher, id } = await setup();
    const own = { question: 'Solve x - 4 = 1. What is x?', options: [{ id: 'A', text: '5' }, { id: 'B', text: '3' }], correctOptionId: 'A', explanation: 'Add 4 to both sides of the equation, giving x = 5.', topic: 'Linear equations', difficulty: 'Easy', marks: 2 };
    await teacher.patch(`/api/teacher/quizzes/${id}`, { questions: [...(await questionsOf(teacher, id)), own] }).expect(200);
    await drainAnswerChecks();
    expect(mock.solveCalls).toBe(1);
    expect((await checksOf(teacher, id)).at(-1).status).toBe('not_needed');
    await AnswerCheck.deleteMany({});
    await publish(teacher, id).expect(200);
    expect(mock.solveCalls).toBe(2);
  });

  it('checks a regenerated question too', async () => {
    const { mock, teacher, id } = await setup();
    const questions = await questionsOf(teacher, id);
    const { question } = (await teacher.post(`/api/teacher/quizzes/${id}/questions/${questions[0].qid}/regenerate`).expect(200)).body.data;
    expect(question.sourceQuestionId).toBeTruthy();
    await teacher.patch(`/api/teacher/quizzes/${id}`, { questions: [question, ...questions.slice(1)] }).expect(200);
    await drainAnswerChecks();
    expect(mock.solveCalls).toBe(2);
    expect(mock.solveRequests[1].questions).toHaveLength(1); // only the new one
  });

  it('solves each question once when checks run at the same time', async () => {
    const { w, mock, id } = await setup();
    await AnswerCheck.deleteMany({});
    mock.solveDelayMs = 50;
    const quiz = (await Quiz.findById(id).lean())!;
    const solved = () => mock.solveRequests.flatMap((r) => r.questions).length;
    const before = solved();
    await Promise.all([1, 2, 3].map(() => queueAnswerChecks('Mathematics', quiz.questions as unknown as CheckableQuestion[], { institutionId: w.a.inst._id, userId: w.a.teacher._id })));
    expect(solved() - before).toBe(quiz.questions.length);
  });

  it('refuses to publish a quiz that was edited while its answers were being checked', async () => {
    const { mock, teacher, id } = await setup();
    await AnswerCheck.deleteMany({});
    const solve = mock.solve.bind(mock);
    mock.solve = async (p) => {
      await Quiz.updateOne({ _id: id }, { title: 'Edited in another tab' });
      return solve(p);
    };
    expect((await publish(teacher, id).expect(409)).body.error.message).toMatch(/changed while its answers were being checked/);
    expect(await QuizVersion.countDocuments()).toBe(0);
  });
});
