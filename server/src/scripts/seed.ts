import type { Types } from 'mongoose';
import { Class, Enrollment, Institution, Quiz, QuizAssignment, QuizAttempt, QuizVersion, StudentAnswer, Subject, User } from '../models';
import { questionHash } from '../services/ai/normalize';
import { gradeAttempt } from '../services/grading';
import { seedGamification } from './seed-gamification';
import { seedHistory } from './seed-history';
import { hashPassword } from '../services/accounts';

/** Demo credentials. For development and demos only; the seed refuses to run in production. */
export const DEMO_ACCOUNTS = {
  admin: { username: 'admin', password: 'DemoAdmin2026' },
  institution: { username: 'greenfield.admin', password: 'DemoInst2026' },
  teacher: { username: 'priya.sharma', password: 'DemoTeach2026' },
  student: { username: 'arjun.mehta', password: 'DemoStud2026' },
  // Second institution, for checking tenant isolation (same demo passwords).
  'riverside teacher': { username: 'rs.daniel.okafor', password: 'DemoTeach2026' },
  'riverside student': { username: 'rs.liam.carter', password: 'DemoStud2026' },
} as const;

export async function seedDemo() {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed demo data in production');
  if (await User.exists({ username: DEMO_ACCOUNTS.admin.username })) return false;

  const pw = async (p: string) => hashPassword(p);
  await User.create({ role: 'admin', fullName: 'Platform Administrator', username: 'admin', passwordHash: await pw(DEMO_ACCOUNTS.admin.password) });

  const institutions = [
    { name: 'Greenfield Tuition Centre', code: 'greenfield', prefix: '' },
    { name: 'Riverside Learning Academy', code: 'riverside', prefix: 'rs.' },
  ];

  for (const spec of institutions) {
    const inst = await Institution.create({ name: spec.name, code: spec.code, contactEmail: `office@${spec.code}.example` });
    const iid = inst._id;
    const isMain = spec.code === 'greenfield';

    await User.create({
      role: 'institution',
      institutionId: iid,
      fullName: `${spec.name} Office`,
      username: isMain ? DEMO_ACCOUNTS.institution.username : `${spec.code}.admin`,
      passwordHash: await pw(DEMO_ACCOUNTS.institution.password),
    });

    const [maths, science, english] = await Subject.create([
      { institutionId: iid, name: 'Mathematics', code: 'MATH' },
      { institutionId: iid, name: 'Science', code: 'SCI' },
      { institutionId: iid, name: 'English', code: 'ENG' },
    ]);

    const teacherPw = await pw(DEMO_ACCOUNTS.teacher.password);
    const [t1, t2] = await User.create([
      {
        role: 'teacher',
        institutionId: iid,
        fullName: isMain ? 'Priya Sharma' : 'Daniel Okafor',
        username: isMain ? DEMO_ACCOUNTS.teacher.username : 'rs.daniel.okafor',
        subjectIds: [maths._id, science._id],
        passwordHash: teacherPw,
      },
      {
        role: 'teacher',
        institutionId: iid,
        fullName: isMain ? 'Rahul Verma' : 'Grace Lin',
        username: `${spec.prefix}${isMain ? 'rahul.verma' : 'grace.lin'}`,
        subjectIds: [english._id],
        passwordHash: teacherPw,
      },
    ]);

    const [c9, c10] = await Class.create([
      { institutionId: iid, name: 'Grade 9 – A', gradeLevel: '9', academicYear: '2026-27', subjectIds: [maths._id, science._id, english._id], teacherIds: [t1._id, t2._id] },
      { institutionId: iid, name: 'Grade 10 – A', gradeLevel: '10', academicYear: '2026-27', subjectIds: [maths._id, science._id], teacherIds: [t1._id] },
    ]);

    const names = isMain
      ? ['Arjun Mehta', 'Ananya Iyer', 'Kabir Singh', 'Meera Nair', 'Rohan Das', 'Sara Khan', 'Vikram Rao', 'Zoya Ali']
      : ['Liam Carter', 'Noah Brooks', 'Ava Patel', 'Mia Chen'];
    const studentPw = await pw(DEMO_ACCOUNTS.student.password);
    const students = await User.create(
      names.map((n, i) => ({
        role: 'student' as const,
        institutionId: iid,
        fullName: n,
        username: isMain && i === 0 ? DEMO_ACCOUNTS.student.username : `${spec.prefix}${n.toLowerCase().replace(/\s+/g, '.')}`,
        subjectIds: [maths._id, science._id, english._id],
        passwordHash: studentPw,
      })),
    );
    await Enrollment.create(
      students.map((s, i) => ({ institutionId: iid, classId: i < Math.ceil(students.length / 2) ? c9._id : c10._id, studentId: s._id })),
    );
    // Both institutions get their own activity and gamification data (different patterns), so
    // signing in as a Riverside student shows tenant isolation: none of Greenfield's XP or badges.
    const grade9 = students.slice(0, Math.ceil(students.length / 2)).map((s) => s._id);
    await seedQuizActivity(iid, t1._id, maths._id, c9._id, grade9, isMain ? 0 : 1);
    await seedHistory(iid, c9._id, grade9, { maths: maths._id, science: science._id, english: english._id }, { maths: t1._id, science: t1._id, english: t2._id }, isMain ? 0 : 1);
    await seedGamification(iid, c9._id, grade9, isMain ? 6 : 3);
  }
  return true;
}

/* ------------------------- Demo assessment activity ------------------------- */

const DEMO_QUESTIONS: Array<{ topic: string; q: string; tags?: Array<string | null>; opts: string[]; c: number; e: string }> = [
  { topic: 'Linear equations', q: 'Solve for x: 3x + 5 = 20', tags: ['adds instead of subtracting', null, 'stops after one step', 'divides before subtracting'], opts: ['x = 3', 'x = 5', 'x = 15', 'x = 25/3'], c: 1, e: 'Subtract 5 from both sides to get 3x = 15, then divide both sides by 3 to get x = 5.' },
  { topic: 'Linear equations', q: 'Which value of y satisfies 2(y − 4) = 10?', tags: ['subtracts instead of adding', 'forgets to divide by 2', null, 'adds 4 before dividing'], opts: ['y = 1', 'y = 7', 'y = 9', 'y = 14'], c: 2, e: 'Divide both sides by 2 to get y − 4 = 5, so y = 9. Expanding first gives 2y − 8 = 10, the same result.' },
  { topic: 'Linear equations', q: 'A number doubled and then increased by 7 equals 31. What is the number?', tags: [null, 'forgets to double', 'stops after subtracting', 'adds 7 instead of subtracting'], opts: ['12', '19', '24', '14'], c: 0, e: 'Write 2n + 7 = 31. Subtract 7 to get 2n = 24, then divide by 2: n = 12.' },
  { topic: 'Ratios', q: 'Divide 45 in the ratio 2 : 3. What is the larger share?', tags: ['gives the smaller share', null, 'uses 45 ÷ 3 × 2 wrongly', 'divides by the ratio sum only'], opts: ['18', '27', '30', '15'], c: 1, e: 'There are 2 + 3 = 5 parts, so one part is 45 ÷ 5 = 9. The larger share is 3 parts: 3 × 9 = 27.' },
  { topic: 'Ratios', q: 'If 4 notebooks cost ₹120, how much do 7 notebooks cost at the same rate?', tags: ['adds instead of scaling', 'adds the difference in items', null, 'scales by 2'], opts: ['₹180', '₹200', '₹210', '₹240'], c: 2, e: 'One notebook costs ₹120 ÷ 4 = ₹30, so seven cost 7 × ₹30 = ₹210.' },
  { topic: 'Percentages', q: 'What is 15% of 240?', tags: ['takes 10% only', 'takes 12.5%', null, 'misplaces the decimal'], opts: ['24', '30', '36', '40'], c: 2, e: '10% of 240 is 24 and 5% is 12, so 15% is 24 + 12 = 36.' },
];

async function seedQuizActivity(institutionId: Types.ObjectId, teacherId: Types.ObjectId, subjectId: Types.ObjectId, classId: Types.ObjectId, studentIds: Types.ObjectId[], variant = 0) {
  const ids = ['A', 'B', 'C', 'D'] as const;
  const questions = DEMO_QUESTIONS.map((d, i) => {
    // Misconception tags on wrong options (teacher-only) so the misconception analytics have demo data.
    const options = d.opts.map((text, j) => ({ id: ids[j], text, ...(d.tags?.[j] ? { misconceptionTag: d.tags[j]! } : {}) }));
    return { qid: `demo${i + 1}`, questionHash: questionHash({ question: d.q, options }), question: d.q, options, correctOptionId: ids[d.c], explanation: d.e, topic: d.topic, difficulty: 'Medium' as const, marks: 1 };
  });
  const settings = { title: 'Algebra & ratios check-in', subjectId, subjectName: 'Mathematics', language: 'English', difficulty: 'Medium' as const, marksPerQuestion: 1, negativeMarking: 0, durationMinutes: 20, maxAttempts: 2, immediateFeedback: true, showCorrectAnswers: true, displayMode: 'one' as const };
  const quiz = await Quiz.create({ institutionId, teacherId, ...settings, questions, status: 'published', hasUnpublishedChanges: false, latestVersion: 1, source: { method: 'topics', summary: 'Linear equations, Ratios, Percentages' } });
  const version = await QuizVersion.create({ institutionId, quizId: quiz._id, teacherId, version: 1, ...settings, questions, totalMarks: questions.length });
  quiz.latestVersionId = version._id;
  await quiz.save();

  const day = 86400_000;
  const now = Date.now();
  const past = await QuizAssignment.create({ institutionId, quizId: quiz._id, quizVersionId: version._id, teacherId, classId, studentIds, title: settings.title, subjectName: 'Mathematics', startAt: new Date(now - 10 * day), dueAt: new Date(now - 3 * day) });
  await QuizAssignment.create({ institutionId, quizId: quiz._id, quizVersionId: version._id, teacherId, classId, studentIds, title: `${settings.title} (retake week)`, subjectName: 'Mathematics', startAt: new Date(now - day), dueAt: new Date(now + 5 * day) });

  // Deterministic answer patterns: index = which questions each student got right.
  const patterns = [[0, 1, 2, 3, 5], [0, 1, 2, 3, 4, 5], [0, 3], [0, 1, 5]];
  for (const [i, studentId] of studentIds.entries()) {
    const right = new Set(patterns[(i + variant) % patterns.length]);
    if (i === studentIds.length - 1 && studentIds.length > 3) continue; // one student missed it
    const answers = new Map(questions.map((q, j) => [q.qid, right.has(j) ? q.correctOptionId : q.options.find((o) => o.id !== q.correctOptionId)!.id]));
    const r = gradeAttempt(questions, answers, 0);
    const submittedAt = new Date(now - (5 - (i % 3)) * day);
    const attempt = await QuizAttempt.create({ institutionId, assignmentId: past._id, quizId: quiz._id, quizVersionId: version._id, studentId, classId, attemptNumber: 1, status: 'submitted', startedAt: new Date(submittedAt.getTime() - 12 * 60_000), deadlineAt: submittedAt, submittedAt, score: r.score, maxScore: r.maxScore, percentage: r.percentage, correctCount: r.correctCount, incorrectCount: r.incorrectCount, unansweredCount: r.unansweredCount, topicStats: r.topicStats, subjectName: 'Mathematics' });
    await StudentAnswer.insertMany(r.graded.map((g) => ({ institutionId, attemptId: attempt._id, studentId, quizId: quiz._id, qid: g.qid, topic: questions.find((q) => q.qid === g.qid)!.topic, selectedOptionId: g.selectedOptionId, locked: true, isCorrect: g.isCorrect, marksAwarded: g.marksAwarded, answeredAt: submittedAt })));
  }
}
