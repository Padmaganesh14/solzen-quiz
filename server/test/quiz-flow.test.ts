import { describe, expect, it } from 'vitest';
import { QuizAttempt, QuizVersion, StudentAnswer } from '../src/models';
import { gradeAttempt } from '../src/services/grading';
import { extractPdfText, isPdf } from '../src/services/pdf';
import { loginAs, seedWorld } from './helpers';
import { generate, publishedAssignment, settings, useMock } from './quiz-helpers';

async function setup(quizOverrides: Record<string, unknown> = {}, window?: { startAt: Date; dueAt: Date }) {
  const w = await seedWorld();
  useMock();
  const teacher = await loginAs('alpha.teacher', 'teacher');
  const ids = await publishedAssignment(teacher, w.a.klass._id.toString(), quizOverrides, window);
  const student = await loginAs('alpha.s1', 'student');
  const version = await QuizVersion.findOne({ quizId: ids.quizId }).lean();
  return { w, teacher, student, ...ids, version: version! };
}

describe('grading', () => {
  it('scores from the answer key with negative marking, never below zero', () => {
    const qs = [
      { qid: 'a', correctOptionId: 'A', marks: 2, topic: 'T1' },
      { qid: 'b', correctOptionId: 'B', marks: 2, topic: 'T1' },
      { qid: 'c', correctOptionId: 'C', marks: 2, topic: 'T2' },
    ];
    const r = gradeAttempt(qs, new Map([['a', 'A'], ['b', 'C']]), 0.5);
    expect(r.score).toBe(1.5);
    expect(r.correctCount).toBe(1);
    expect(r.incorrectCount).toBe(1);
    expect(r.unansweredCount).toBe(1);
    expect(r.topicStats).toEqual([{ topic: 'T1', correct: 1, total: 2 }, { topic: 'T2', correct: 0, total: 1 }]);
    expect(gradeAttempt(qs, new Map([['a', 'D'], ['b', 'D'], ['c', 'D']]), 1).score).toBe(0);
  });
});

describe('quiz lifecycle', () => {
  it('requires explicit publish and keeps completed attempts on their original version', async () => {
    const w = await seedWorld();
    useMock();
    const t = await loginAs('alpha.teacher', 'teacher');
    const job = await generate(t);
    const quiz = (await t.post('/api/teacher/quizzes', { settings: settings(), jobId: job.id }).expect(201)).body.data.quiz;
    await t.post(`/api/teacher/quizzes/${quiz.id}/assign`, { classId: w.a.klass._id.toString(), startAt: new Date(), dueAt: new Date(Date.now() + 3600_000) }).expect(400);
    await t.post(`/api/teacher/quizzes/${quiz.id}/publish`, {}).expect(400);
    await t.post(`/api/teacher/quizzes/${quiz.id}/publish`, { confirm: true }).expect(200);

    const full = (await t.get(`/api/teacher/quizzes/${quiz.id}`).expect(200)).body.data.quiz;
    const edited = full.questions.map((q: Record<string, unknown>, i: number) => (i === 0 ? { ...q, question: `${q.question} (edited)` } : q));
    await t.patch(`/api/teacher/quizzes/${quiz.id}`, { questions: edited }).expect(200);
    const v1 = await QuizVersion.findOne({ quizId: quiz.id, version: 1 }).lean();
    expect(v1!.questions[0].question).not.toMatch(/edited/);
    await t.post(`/api/teacher/quizzes/${quiz.id}/publish`, { confirm: true }).expect(200);
    expect(await QuizVersion.countDocuments({ quizId: quiz.id })).toBe(2);
  });

  it('rejects duplicate questions within a quiz', async () => {
    await seedWorld();
    useMock();
    const t = await loginAs('alpha.teacher', 'teacher');
    const job = await generate(t);
    const quiz = (await t.post('/api/teacher/quizzes', { settings: settings(), jobId: job.id }).expect(201)).body.data.quiz;
    const full = (await t.get(`/api/teacher/quizzes/${quiz.id}`).expect(200)).body.data.quiz;
    const dup = { ...full.questions[0], qid: undefined, question: full.questions[0].question.toUpperCase() };
    const res = await t.patch(`/api/teacher/quizzes/${quiz.id}`, { questions: [...full.questions, dup] }).expect(400);
    expect(res.body.error.message).toMatch(/duplicates/);
  });

  it('regenerates a single question that differs from the rest', async () => {
    await seedWorld();
    useMock();
    const t = await loginAs('alpha.teacher', 'teacher');
    const job = await generate(t);
    const quiz = (await t.post('/api/teacher/quizzes', { settings: settings(), jobId: job.id }).expect(201)).body.data.quiz;
    const full = (await t.get(`/api/teacher/quizzes/${quiz.id}`).expect(200)).body.data.quiz;
    const res = await t.post(`/api/teacher/quizzes/${quiz.id}/questions/${full.questions[0].qid}/regenerate`).expect(200);
    expect(full.questions.map((q: { question: string }) => q.question)).not.toContain(res.body.data.question.question);
  });
});

describe('teacher scope', () => {
  it('cannot assign to classes they do not teach or see students outside them', async () => {
    const w = await seedWorld();
    useMock();
    const t = await loginAs('alpha.teacher', 'teacher');
    const job = await generate(t);
    const quiz = (await t.post('/api/teacher/quizzes', { settings: settings(), jobId: job.id }).expect(201)).body.data.quiz;
    await t.post(`/api/teacher/quizzes/${quiz.id}/publish`, { confirm: true }).expect(200);
    const window = { startAt: new Date(), dueAt: new Date(Date.now() + 3600_000) };
    await t.post(`/api/teacher/quizzes/${quiz.id}/assign`, { classId: w.a.otherClass._id.toString(), ...window }).expect(403);
    await t.post(`/api/teacher/quizzes/${quiz.id}/assign`, { classId: w.b.klass._id.toString(), ...window }).expect(404);
    await t.post(`/api/teacher/quizzes/${quiz.id}/assign`, { classId: w.a.klass._id.toString(), studentIds: [w.a.outsider._id.toString()], ...window }).expect(400);

    const students = (await t.get('/api/teacher/students').expect(200)).body.data.items.map((s: { username: string }) => s.username);
    expect(students.sort()).toEqual(['alpha.s1', 'alpha.s2']);
    await t.get(`/api/teacher/students/${w.a.outsider._id}/progress`).expect(404);
    await t.get(`/api/teacher/students/${w.b.students[0]._id}/progress`).expect(404);

    const other = await loginAs('alpha.teacher2', 'teacher');
    await other.get(`/api/teacher/quizzes/${quiz.id}`).expect(404);
  });
});

describe('student attempts', () => {
  it('lists only assigned quizzes and never exposes the answer key before submission', async () => {
    const { student, assignmentId } = await setup({ immediateFeedback: false });
    const list = await student.get('/api/student/quizzes').expect(200);
    expect(list.body.data.items).toHaveLength(1);
    const start = await student.post(`/api/student/quizzes/${assignmentId}/start`).expect(201);
    const attempt = await student.get(`/api/student/attempts/${start.body.data.attemptId}`).expect(200);
    const body = JSON.stringify(attempt.body);
    expect(body).not.toMatch(/correctOptionId|explanation/);
    const outsider = await loginAs('alpha.s3', 'student');
    await outsider.get(`/api/student/quizzes/${assignmentId}`).expect(404);
    await outsider.get(`/api/student/attempts/${start.body.data.attemptId}`).expect(404);
  });

  it('grades on the server and ignores any client-supplied score', async () => {
    const { student, assignmentId, version } = await setup({ marksPerQuestion: 2, negativeMarking: 1 });
    const { attemptId } = (await student.post(`/api/student/quizzes/${assignmentId}/start`).expect(201)).body.data;
    const [q1, q2] = version.questions;
    await student.put(`/api/student/attempts/${attemptId}/answers`, { questionId: q1.qid, selectedOptionId: q1.correctOptionId }).expect(200);
    const wrong = q2.options.find((o) => o.id !== q2.correctOptionId)!.id;
    await student.put(`/api/student/attempts/${attemptId}/answers`, { questionId: q2.qid, selectedOptionId: wrong, score: 999, isCorrect: true }).expect(200);
    await student.post(`/api/student/attempts/${attemptId}/submit`, { score: 100 }).expect(200);
    const result = (await student.get(`/api/student/attempts/${attemptId}/result`).expect(200)).body.data;
    expect(result.attempt.score).toBe(1); // +2 −1, two unanswered
    expect(result.attempt.maxScore).toBe(8);
    expect(result.attempt.correctCount).toBe(1);
    expect(result.questions[0].feedback.correctOptionId).toBe(q1.correctOptionId);
  });

  it('enforces attempt limits, opening times and deadlines', async () => {
    const { student, assignmentId } = await setup({ maxAttempts: 1 });
    const { attemptId } = (await student.post(`/api/student/quizzes/${assignmentId}/start`).expect(201)).body.data;
    // Starting again resumes the open attempt instead of creating a second one.
    expect((await student.post(`/api/student/quizzes/${assignmentId}/start`).expect(200)).body.data.attemptId).toBe(attemptId);
    await student.post(`/api/student/attempts/${attemptId}/submit`).expect(200);
    await student.post(`/api/student/quizzes/${assignmentId}/start`).expect(403);
    await student.put(`/api/student/attempts/${attemptId}/answers`, { questionId: 'x', selectedOptionId: 'A' }).expect(409);
    expect(await QuizAttempt.countDocuments()).toBe(1);
  });

  it('refuses to start before the window opens or after it closes', async () => {
    const future = { startAt: new Date(Date.now() + 3600_000), dueAt: new Date(Date.now() + 7200_000) };
    const { student, assignmentId } = await setup({}, future);
    await student.post(`/api/student/quizzes/${assignmentId}/start`).expect(403);
  });

  it('auto-submits when the time limit has passed and rejects late answers', async () => {
    const { student, assignmentId, version } = await setup({ durationMinutes: 5 });
    const { attemptId } = (await student.post(`/api/student/quizzes/${assignmentId}/start`).expect(201)).body.data;
    await QuizAttempt.updateOne({ _id: attemptId }, { deadlineAt: new Date(Date.now() - 60_000) });
    await student.put(`/api/student/attempts/${attemptId}/answers`, { questionId: version.questions[0].qid, selectedOptionId: 'A' }).expect(410);
    const a = await QuizAttempt.findById(attemptId).lean();
    expect(a?.status).toBe('submitted');
    expect(a?.autoSubmitted).toBe(true);
  });

  it('allows only one open attempt under concurrent starts', async () => {
    const { student, assignmentId } = await setup({ maxAttempts: 3 });
    const results = await Promise.all(Array.from({ length: 5 }, () => student.post(`/api/student/quizzes/${assignmentId}/start`)));
    const ids = new Set(results.map((r) => r.body.data?.attemptId).filter(Boolean));
    expect(ids.size).toBe(1);
    expect(await QuizAttempt.countDocuments({ status: 'in_progress' })).toBe(1);
  });
});

describe('feedback visibility', () => {
  it('immediate mode reveals feedback per locked answer and blocks changes', async () => {
    const { student, assignmentId, version } = await setup({ immediateFeedback: true, showCorrectAnswers: true });
    const { attemptId } = (await student.post(`/api/student/quizzes/${assignmentId}/start`).expect(201)).body.data;
    const q = version.questions[0];
    const wrong = q.options.find((o) => o.id !== q.correctOptionId)!.id;
    const unlocked = await student.put(`/api/student/attempts/${attemptId}/answers`, { questionId: q.qid, selectedOptionId: wrong }).expect(200);
    expect(unlocked.body.data.question.feedback).toBeUndefined();
    const locked = await student.put(`/api/student/attempts/${attemptId}/answers`, { questionId: q.qid, selectedOptionId: wrong, lock: true }).expect(200);
    expect(locked.body.data.question.feedback.isCorrect).toBe(false);
    expect(locked.body.data.question.feedback.correctOptionId).toBe(q.correctOptionId);
    expect(locked.body.data.question.feedback.explanation).toBeTruthy();
    await student.put(`/api/student/attempts/${attemptId}/answers`, { questionId: q.qid, selectedOptionId: q.correctOptionId, lock: true }).expect(409);
    // Unlocked questions still hide their answers.
    const view = await student.get(`/api/student/attempts/${attemptId}`).expect(200);
    expect(view.body.data.questions[1].feedback).toBeUndefined();
  });

  it('after-submission mode never reveals answers during the attempt, even when lock is requested', async () => {
    const { student, assignmentId, version } = await setup({ immediateFeedback: false });
    const { attemptId } = (await student.post(`/api/student/quizzes/${assignmentId}/start`).expect(201)).body.data;
    const q = version.questions[0];
    const res = await student.put(`/api/student/attempts/${attemptId}/answers`, { questionId: q.qid, selectedOptionId: 'A', lock: true }).expect(200);
    expect(res.body.data.question.feedback).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toMatch(/correctOptionId|explanation/);
    await student.get(`/api/student/attempts/${attemptId}/result`).expect(409);
  });

  it('hides correct answers in results when the teacher disables them', async () => {
    const { student, assignmentId, version } = await setup({ showCorrectAnswers: false });
    const { attemptId } = (await student.post(`/api/student/quizzes/${assignmentId}/start`).expect(201)).body.data;
    const q = version.questions[0];
    const wrong = q.options.find((o) => o.id !== q.correctOptionId)!.id;
    await student.put(`/api/student/attempts/${attemptId}/answers`, { questionId: q.qid, selectedOptionId: wrong }).expect(200);
    await student.post(`/api/student/attempts/${attemptId}/submit`).expect(200);
    const result = (await student.get(`/api/student/attempts/${attemptId}/result`).expect(200)).body.data;
    expect(result.questions[0].feedback.isCorrect).toBe(false);
    expect(result.questions[0].feedback.correctOptionId).toBeUndefined();
    expect(result.questions[0].feedback.explanation).toBeUndefined();
    expect(await StudentAnswer.countDocuments({ attemptId })).toBe(version.questions.length);
  });
});

describe('teacher analytics', () => {
  it('reports per-student marks and per-question accuracy', async () => {
    const { teacher, student, assignmentId, version } = await setup();
    const { attemptId } = (await student.post(`/api/student/quizzes/${assignmentId}/start`).expect(201)).body.data;
    for (const q of version.questions) await student.put(`/api/student/attempts/${attemptId}/answers`, { questionId: q.qid, selectedOptionId: q.correctOptionId });
    await student.post(`/api/student/attempts/${attemptId}/submit`).expect(200);
    const res = (await teacher.get(`/api/teacher/analytics/assignments/${assignmentId}`).expect(200)).body.data;
    expect(res.stats.completed).toBe(1);
    expect(res.stats.highest).toBe(100);
    expect(res.questions.every((q: { correctRate: number }) => q.correctRate === 100)).toBe(true);
    const inst = await loginAs('alpha.office', 'institution');
    const report = (await inst.get('/api/institution/reports/assessments').expect(200)).body.data.items;
    expect(report[0].completed).toBe(1);
  });
});

describe('PDF extraction', () => {
  it('extracts text per page and rejects non-PDF content', async () => {
    const pdf = makePdf(['Photosynthesis converts light energy into chemical energy stored in glucose.', 'Chlorophyll absorbs mostly blue and red light.']);
    expect(isPdf(pdf)).toBe(true);
    expect(isPdf(Buffer.from('not a pdf'))).toBe(false);
    const out = await extractPdfText(pdf);
    expect(out.pageCount).toBe(2);
    expect(out.pages[0].text).toMatch(/Photosynthesis/);
    expect(out.pages[1].text).toMatch(/Chlorophyll/);
  });

  it('uploads through the API with content validation', async () => {
    await seedWorld();
    const t = await loginAs('alpha.teacher', 'teacher');
    await t.upload('/api/teacher/materials', 'file', Buffer.from('hello, not really a pdf'), 'fake.pdf').expect(400);
    const scanned = await t.upload('/api/teacher/materials', 'file', makePdf(['Short']), 'scan.pdf').expect(201);
    expect(scanned.body.data.material.status).toBe('needs_ocr');
    const sentence = 'Cells are the basic structural and functional units of all living organisms. ';
    const good = await t.upload('/api/teacher/materials', 'file', makePdf([sentence.repeat(3), sentence.repeat(3)]), 'biology.pdf').expect(201);
    expect(good.body.data.material.status).toBe('ready');
    const id = good.body.data.material.id;
    const detail = await t.get(`/api/teacher/materials/${id}`).expect(200);
    expect(detail.body.data.pages).toHaveLength(2);
    const file = await t.get(`/api/teacher/materials/${id}/file`).expect(200);
    expect(file.headers['content-type']).toMatch(/pdf/);
    // Generation from the PDF is institution-scoped and uses the extracted text.
    useMock();
    const job = await generate(t, { subject: 'Biology', source: { method: 'pdf', materialId: id }, questionCount: 3, difficulty: 'Easy', optionCount: 4, language: 'English' });
    expect(job.status).toBe('succeeded');
    const other = await loginAs('beta.teacher', 'teacher');
    await other.get(`/api/teacher/materials/${id}`).expect(404);
    await other.post('/api/ai/quizzes/generate', { subject: 'Biology', source: { method: 'pdf', materialId: id }, questionCount: 3, difficulty: 'Easy', optionCount: 4, language: 'English' }).expect(404);
  });
});

/** Builds a minimal valid multi-page PDF with one line of Helvetica text per page. */
export function makePdf(lines: string[]) {
  const objects: string[] = [];
  const pageIds = lines.map((_, i) => 3 + i * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${lines.length} >>`;
  const fontId = 3 + lines.length * 2;
  lines.forEach((line, i) => {
    const stream = `BT /F1 12 Tf 50 750 Td (${line.replace(/[()\\]/g, '')}) Tj ET`;
    objects[3 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${4 + i * 2} 0 R >>`;
    objects[4 + i * 2] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  objects[fontId] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let i = 1; i < objects.length; i++) {
    offsets[i] = out.length;
    out += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i++) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}
