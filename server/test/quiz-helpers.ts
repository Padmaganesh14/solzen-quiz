import { MockGenerator, setGenerator } from '../src/services/ai/generator';
import { drainJobs } from '../src/services/ai/generation';
import type { TestClient } from './helpers';

export function useMock() {
  const mock = new MockGenerator();
  setGenerator(mock);
  return mock;
}

export const topicRequest = (overrides: Record<string, unknown> = {}) => ({
  subject: 'Mathematics',
  source: { method: 'topic', topic: 'Linear equations' },
  questionCount: 4,
  difficulty: 'Medium',
  optionCount: 4,
  language: 'English',
  ...overrides,
});

export async function generate(teacher: TestClient, body: object = topicRequest()) {
  const res = await teacher.post('/api/ai/quizzes/generate', body).expect(202);
  await drainJobs();
  const job = await teacher.get(`/api/ai/jobs/${res.body.data.jobId}`).expect(200);
  return job.body.data as { id: string; status: string; cacheHit: boolean; questions: Array<{ question: string; correctOptionId: string }>; error?: string };
}

export const settings = (overrides: Record<string, unknown> = {}) => ({
  title: 'Algebra check',
  subjectName: 'Mathematics',
  marksPerQuestion: 2,
  negativeMarking: 0,
  durationMinutes: null,
  maxAttempts: 1,
  immediateFeedback: false,
  showCorrectAnswers: true,
  ...overrides,
});

/** Generates, saves, publishes and assigns a quiz to the teacher's class. Returns ids. */
export async function publishedAssignment(teacher: TestClient, classId: string, quizOverrides: Record<string, unknown> = {}, window?: { startAt: Date; dueAt: Date }) {
  const job = await generate(teacher);
  const created = await teacher.post('/api/teacher/quizzes', { settings: settings(quizOverrides), jobId: job.id }).expect(201);
  const quizId = created.body.data.quiz.id;
  await teacher.post(`/api/teacher/quizzes/${quizId}/publish`, { confirm: true }).expect(200);
  const now = Date.now();
  const res = await teacher
    .post(`/api/teacher/quizzes/${quizId}/assign`, { classId, startAt: window?.startAt ?? new Date(now - 60_000), dueAt: window?.dueAt ?? new Date(now + 3600_000) })
    .expect(201);
  return { quizId, assignmentId: res.body.data.id as string, job };
}
