import { describe, expect, it } from 'vitest';
import { buildPrompt } from '../src/services/ai/generator';
import { drainFeedbackJobs } from '../src/services/feedback/service';
import { loginAs, seedWorld } from './helpers';
import { generate, settings, topicRequest, useMock } from './quiz-helpers';

describe('true/false questions', () => {
  it('go from generation through the answer check, the attempt and personal feedback', async () => {
    const w = await seedWorld();
    const mock = useMock();
    const teacher = await loginAs('alpha.teacher', 'teacher');
    const body = topicRequest({ questionType: 'true_false', optionCount: 4 });
    const job = await generate(teacher, body);
    expect(job.questions).toHaveLength(4);
    for (const q of job.questions as unknown as Array<{ options: Array<{ id: string; text: string }> }>) expect(q.options.map((o) => [o.id, o.text])).toEqual([['A', 'True'], ['B', 'False']]);
    // Multiple choice on the same topic is another request, and this one ignores the option count.
    expect((await generate(teacher, topicRequest())).cacheHit).toBe(false);
    expect((await generate(teacher, { ...body, optionCount: 5 })).cacheHit).toBe(true);

    const quizId = (await teacher.post('/api/teacher/quizzes', { settings: settings(), jobId: job.id }).expect(201)).body.data.quiz.id;
    const qid = (await teacher.get(`/api/teacher/quizzes/${quizId}`).expect(200)).body.data.quiz.questions[0].qid;
    const fresh = (await teacher.post(`/api/teacher/quizzes/${quizId}/questions/${qid}/regenerate`, {}).expect(200)).body.data.question;
    expect(fresh.options.map((o: { text: string }) => o.text)).toEqual(['True', 'False']);
    await teacher.post(`/api/teacher/quizzes/${quizId}/publish`, { confirm: true }).expect(200); // every answer check agrees
    expect(mock.solveCalls).toBeGreaterThan(0);

    const now = Date.now();
    const assignmentId = (await teacher.post(`/api/teacher/quizzes/${quizId}/assign`, { classId: w.a.klass._id.toString(), startAt: new Date(now - 60_000), dueAt: new Date(now + 3600_000) }).expect(201)).body.data.id;
    await drainFeedbackJobs();
    const student = await loginAs('alpha.s1', 'student');
    const id = (await student.post(`/api/student/quizzes/${assignmentId}/start`, { acceptInstructions: true }).expect(201)).body.data.attemptId;
    const questions = (await student.get(`/api/student/attempts/${id}`).expect(200)).body.data.questions;
    for (const [i, q] of questions.entries()) await student.put(`/api/student/attempts/${id}/answers`, { questionId: q.qid, selectedOptionId: 'A', confidence: 'sure', seq: i + 1 }).expect(200);
    await student.post(`/api/student/attempts/${id}/submit`).expect(200);
    const result = (await student.get(`/api/student/attempts/${id}/result`).expect(200)).body.data.questions;
    expect(result.filter((q: { feedback: { isCorrect: boolean } }) => q.feedback.isCorrect)).toHaveLength(2);
    for (const q of result) expect(q.feedback.personal).toMatchObject({ source: 'ai', case: q.feedback.isCorrect ? 'right_sure' : 'wrong_sure' });

    // Published true/false questions are offered for true/false requests only.
    const bankCount = async (over: object) => ((await generate(await loginAs('beta.teacher', 'teacher'), { ...body, questionCount: 2, ...over })) as unknown as { bankCount: number }).bankCount;
    expect(await bankCount({})).toBe(2);
    expect(await bankCount({ questionType: 'mcq_single' })).toBe(0);
  });

  it('asks the AI for statements in the quiz language', () => {
    const { system } = buildPrompt({ subject: 'Biology', language: 'Tamil', difficulty: 'Easy', optionCount: 2, trueFalse: true, topics: [], count: 2 });
    expect(system).toContain('true/false');
    expect(system).toContain('in Tamil');
    expect(system).not.toContain('none of the above');
  });
});
