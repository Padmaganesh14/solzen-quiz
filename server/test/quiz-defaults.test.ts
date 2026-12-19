import { describe, expect, it } from 'vitest';
import { mixCounts } from '@portal/shared';
import { QuizVersion } from '../src/models';
import { planCells } from '../src/services/ai/normalize';
import { loginAs, seedWorld, type TestClient } from './helpers';
import { generate, publishedAssignment, settings, topicRequest, useMock } from './quiz-helpers';

type Job = Awaited<ReturnType<typeof generate>> & { bankCount: number; questions: Array<{ question: string; difficulty: string }> };
const tally = (list: Array<{ difficulty: string }>) => list.reduce<Record<string, number>>((n, q) => ({ ...n, [q.difficulty]: (n[q.difficulty] ?? 0) + 1 }), {});
const ask = (t: TestClient, over: Record<string, unknown>) => generate(t, topicRequest(over)) as Promise<Job>;

describe('mixed difficulty', () => {
  it('splits 30/50/20 and always adds up', () => {
    expect(mixCounts(10)).toEqual({ Easy: 3, Medium: 5, Hard: 2 });
    expect(mixCounts(1)).toEqual({ Easy: 0, Medium: 1, Hard: 0 });
    for (let n = 1; n <= 50; n++) {
      const m = mixCounts(n);
      expect(m.Easy + m.Medium + m.Hard).toBe(n);
      const cells = planCells([{ name: 'a', count: Math.ceil(n / 2) }, { name: 'b', count: Math.floor(n / 2) }], 'Mixed', m);
      const of = (f: (c: (typeof cells)[number]) => boolean) => cells.filter(f).reduce((s, c) => s + c.count, 0);
      expect({ Easy: of((c) => c.difficulty === 'Easy'), Medium: of((c) => c.difficulty === 'Medium'), Hard: of((c) => c.difficulty === 'Hard') }).toEqual(m);
      expect(of((c) => c.name === 'a')).toBe(Math.ceil(n / 2));
    }
  });

  it('generates the mix, and fills only the missing levels after bank questions', async () => {
    await seedWorld();
    const mock = useMock();
    const teacher = await loginAs('alpha.teacher', 'teacher');
    const hard = await ask(teacher, { difficulty: 'Hard', questionCount: 2 });
    const quizId = (await teacher.post('/api/teacher/quizzes', { settings: settings({ difficulty: 'Hard' }), jobId: hard.id }).expect(201)).body.data.quiz.id;
    await teacher.post(`/api/teacher/quizzes/${quizId}/publish`, { confirm: true }).expect(200);

    const mixed = await ask(teacher, { difficulty: 'Mixed', questionCount: 10 });
    expect(mixed.bankCount).toBe(2);
    expect(tally(mixed.questions)).toEqual({ Easy: 3, Medium: 5, Hard: 2 });
    expect(mock.calls).toBe(2);
    expect((await ask(teacher, { difficulty: 'Mixed', questionCount: 10 })).cacheHit).toBe(true);
    await teacher.post('/api/teacher/quizzes', { settings: settings({ difficulty: 'Mixed', shuffleQuestions: true }), jobId: mixed.id }).expect(201);
  });
});

describe('shuffled order', () => {
  async function world(over: Record<string, unknown>) {
    const w = await seedWorld();
    useMock();
    const teacher = await loginAs('alpha.teacher', 'teacher');
    const ids = await publishedAssignment(teacher, w.a.klass._id.toString(), over);
    const version = (await QuizVersion.findOne({ quizId: ids.quizId }).lean())!;
    return { ...ids, version, original: version.questions.map((q) => q.qid) };
  }
  const start = async (student: TestClient, assignmentId: string) => (await student.post(`/api/student/quizzes/${assignmentId}/start`, { acceptInstructions: true }).expect(201)).body.data.attemptId as string;
  const orderOf = async (student: TestClient, id: string) => (await student.get(`/api/student/attempts/${id}`).expect(200)).body.data.questions.map((q: { qid: string }) => q.qid) as string[];

  it('keeps one order per attempt, through sequential answers and the result', async () => {
    const { assignmentId, version, original } = await world({ shuffleQuestions: true, navigationPolicy: 'sequential', maxAttempts: 20 });
    const student = await loginAs('alpha.s1', 'student');
    const orders = new Set<string>();
    for (let n = 0; n < 6; n++) {
      const id = await start(student, assignmentId);
      const order = await orderOf(student, id);
      expect([...order].sort()).toEqual([...original].sort());
      expect(await orderOf(student, id)).toEqual(order);
      orders.add(order.join());
      for (const [i, qid] of order.entries()) {
        // Only the question on screen can be answered, in the shuffled order.
        if (i + 1 < order.length) await student.put(`/api/student/attempts/${id}/answers`, { questionId: order[i + 1], selectedOptionId: 'A', seq: 1 }).expect(409);
        await student.put(`/api/student/attempts/${id}/answers`, { questionId: qid, selectedOptionId: version.questions.find((q) => q.qid === qid)!.correctOptionId, seq: 10 + i }).expect(200);
        if (i + 1 < order.length) await student.post(`/api/student/attempts/${id}/navigate`, { index: i + 1 }).expect(200);
      }
      await student.post(`/api/student/attempts/${id}/submit`).expect(200);
      const result = (await student.get(`/api/student/attempts/${id}/result`).expect(200)).body.data;
      expect(result.questions.map((q: { qid: string }) => q.qid)).toEqual(order);
      expect(result.questions.every((q: { feedback: { isCorrect: boolean } }) => q.feedback.isCorrect)).toBe(true);
    }
    // 24 orders are possible: six attempts sharing one would mean the order is not shuffled.
    expect(orders.size).toBeGreaterThan(1);
  });

  it('leaves quizzes without the setting in the teacher’s order', async () => {
    const { assignmentId, original } = await world({});
    const student = await loginAs('alpha.s1', 'student');
    expect(await orderOf(student, await start(student, assignmentId))).toEqual(original);
  });
});
