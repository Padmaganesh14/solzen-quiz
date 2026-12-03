/**
 * Demo data for an existing institution (default: "Ganesh Institution").
 *
 * Additive and run-once: existing accounts, passwords, classes and quizzes are left untouched;
 * new teachers, students, subjects, a second class, 16 published quizzes, assignments in every
 * state (completed, retake available, missed, open now, upcoming) and graded history are added.
 * History is replayed through the real grading, mastery, review and XP hooks, so every dashboard
 * figure comes from database records. Refuses to run with NODE_ENV=production.
 */
import crypto from 'node:crypto';
import type { Types } from 'mongoose';
import { generationRequestSchema, passwordSchema, questionSchema } from '@portal/shared';
import { Class, Enrollment, Institution, Question, Quiz, QuizAssignment, QuizAttempt, QuizVersion, StudentAnswer, Subject, User } from '../models';
import { hashPassword } from '../services/accounts';
import { generateQuestionSetNow } from '../services/ai/generation';
import { questionHash } from '../services/ai/normalize';
import { gradeAttempt } from '../services/grading';
import { notify } from '../services/notify';
import { DEMO_QUIZZES, type DemoQuiz, type DemoSubject, type Teacher } from './seed-ganesh-data';
import { seedGamification } from './seed-gamification';

type Id = Types.ObjectId;
const DAY = 86_400_000;
const MIN = 60_000;
/** Marks quizzes created by this seed (shown to teachers as the quiz source). */
export const DEMO_MARK = 'Demo content (Ganesh demo seed)';
const OPTION_IDS = ['A', 'B', 'C', 'D'] as const;

export interface SeedGaneshOptions {
  institutionName?: string;
  /** Password for accounts this seed creates. Existing accounts keep their passwords. */
  password: string;
  teacherUsername?: string;
  studentUsername?: string;
  className?: string;
  /** Generate question content with Gemini through the existing pipeline; falls back per quiz. */
  useGemini?: boolean;
  now?: number;
  log?: (msg: string) => void;
}

const NEW_TEACHERS: Record<Exclude<Teacher, 'vignesh'>, { username: string; fullName: string; subjects: DemoSubject[] }> = {
  priya: { username: 'priya.raman', fullName: 'Priya Raman', subjects: ['Java Programming', 'Python Programming', 'Database Management Systems', 'Web Technology'] },
  arun: { username: 'arun.kumar', fullName: 'Arun Kumar', subjects: ['Operating Systems', 'Computer Networks', 'Software Engineering'] },
};
const VIGNESH_SUBJECTS: DemoSubject[] = ['C Programming', 'C++ Programming', 'Data Structures and Algorithms'];
const ALL_SUBJECTS: DemoSubject[] = ['C Programming', 'C++ Programming', 'Java Programming', 'Python Programming', 'Data Structures and Algorithms', 'Database Management Systems', 'Operating Systems', 'Computer Networks', 'Web Technology', 'Software Engineering'];

const STUDENT_NAMES = [
  'Aarav Sharma', 'Diya Patel', 'Karthik Reddy', 'Ananya Iyer', 'Rohan Gupta', 'Sneha Nair', 'Vikram Singh', 'Priyanka Das',
  'Arjun Menon', 'Kavya Krishnan', 'Rahul Verma', 'Meera Pillai', 'Siddharth Rao', 'Ishita Joshi', 'Aditya Kumar', 'Lakshmi Subramanian',
  // GRADE 12
  'Nikhil Bose', 'Pooja Hegde', 'Harish Babu', 'Divya Raghavan', 'Manoj Prabhu', 'Swathi Menon', 'Tarun Malhotra', 'Nandini Rao',
];
const username = (fullName: string) => fullName.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '');

/** Deterministic PRNG so the demo looks the same on every run. */
function rng(seed: string) {
  let h = crypto.createHash('sha256').update(seed).digest().readUInt32LE(0);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How each student tends to perform: a base level, strong and weak subjects, and a trend. */
interface Profile { base: number; strong: DemoSubject[]; weak: DemoSubject[]; weakQuizzes: string[]; trend: number }
function profileFor(index: number, isMainStudent: boolean): Profile {
  if (isMainStudent) {
    // The demo student: solid overall, strong in Python and Web, weak in pointers and OS, improving.
    return { base: 0.64, strong: ['Python Programming', 'Web Technology'], weak: ['Operating Systems'], weakQuizzes: ['c-pointers'], trend: 0.12 };
  }
  const bases = [0.88, 0.45, 0.72, 0.58, 0.93, 0.38, 0.67, 0.8, 0.52, 0.76, 0.62, 0.84, 0.42, 0.7, 0.55, 0.9, 0.6, 0.78, 0.48, 0.86, 0.66, 0.35, 0.74, 0.57];
  return {
    base: bases[index % bases.length],
    strong: [ALL_SUBJECTS[(index * 3) % ALL_SUBJECTS.length]],
    weak: [ALL_SUBJECTS[(index * 7 + 4) % ALL_SUBJECTS.length]],
    weakQuizzes: [],
    trend: ((index % 5) - 2) * 0.04,
  };
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export async function seedGanesh(opts: SeedGaneshOptions) {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed demo data with NODE_ENV=production');
  const log = opts.log ?? (() => undefined);
  const pw = passwordSchema.safeParse(opts.password);
  if (!pw.success) throw new Error(`Demo password does not meet the password policy: ${pw.error.issues[0]?.message}`);
  const now = opts.now ?? Date.now();

  /* ------------------------------ Institution ------------------------------ */
  const insts = await Institution.find({ name: opts.institutionName ?? 'Ganesh Institution' }).select('_id name').lean();
  if (insts.length !== 1) throw new Error(`Expected exactly one institution named "${opts.institutionName ?? 'Ganesh Institution'}", found ${insts.length}.`);
  const iid = insts[0]._id;
  if (await Quiz.exists({ institutionId: iid, 'source.summary': DEMO_MARK })) {
    log('Demo data is already present for this institution; nothing to do.');
    return { created: false as const };
  }

  const vignesh = await User.findOne({ institutionId: iid, role: 'teacher', username: opts.teacherUsername ?? 'teacher2007' });
  const mainStudent = await User.findOne({ institutionId: iid, role: 'student', username: opts.studentUsername ?? 'ganesh2007' });
  if (!vignesh) throw new Error(`Teacher "${opts.teacherUsername ?? 'teacher2007'}" not found in this institution.`);
  if (!mainStudent) throw new Error(`Student "${opts.studentUsername ?? 'ganesh2007'}" not found in this institution.`);
  const passwordHash = await hashPassword(opts.password);

  /* ------------------------------- Subjects ------------------------------- */
  const subjectId = new Map<DemoSubject, Id>();
  for (const name of ALL_SUBJECTS) {
    const existing = await Subject.findOne({ institutionId: iid, name }).collation({ locale: 'en', strength: 2 });
    subjectId.set(name, (existing ?? (await Subject.create({ institutionId: iid, name })))._id);
  }
  const ids = (names: DemoSubject[]) => names.map((n) => subjectId.get(n)!);

  /* ------------------------------- Accounts ------------------------------- */
  // Existing accounts are reused as they are; only missing ones are created.
  const ensureUser = async (role: 'teacher' | 'student', u: string, fullName: string, subjects: Id[]) => {
    const existing = await User.findOne({ username: u });
    if (existing) {
      if (String(existing.institutionId) !== String(iid) || existing.role !== role) throw new Error(`Username "${u}" is already used by another account; not touching it.`);
      await User.updateOne({ _id: existing._id }, { $addToSet: { subjectIds: { $each: subjects } } });
      return existing;
    }
    return User.create({ role, institutionId: iid, fullName, username: u, passwordHash, subjectIds: subjects, status: 'active' });
  };
  await User.updateOne({ _id: vignesh._id }, { $addToSet: { subjectIds: { $each: ids(VIGNESH_SUBJECTS) } } });
  const teachers: Record<Teacher, Id> = { vignesh: vignesh._id, priya: vignesh._id, arun: vignesh._id };
  for (const [key, t] of Object.entries(NEW_TEACHERS) as Array<[Exclude<Teacher, 'vignesh'>, (typeof NEW_TEACHERS)['priya']]>) {
    teachers[key] = (await ensureUser('teacher', t.username, t.fullName, ids(t.subjects)))._id;
  }
  await User.updateOne({ _id: mainStudent._id }, { $addToSet: { subjectIds: { $each: ids(ALL_SUBJECTS) } } });
  const students = [];
  for (const name of STUDENT_NAMES) students.push(await ensureUser('student', username(name), name, ids(ALL_SUBJECTS)));

  /* -------------------------------- Classes -------------------------------- */
  const g11Name = opts.className ?? 'GRADE 11';
  let grade11 = await Class.findOne({ institutionId: iid, name: g11Name }).collation({ locale: 'en', strength: 2 });
  grade11 ??= await Class.create({ institutionId: iid, name: g11Name, teacherIds: [vignesh._id] });
  await Class.updateOne({ _id: grade11._id }, { $addToSet: { teacherIds: { $each: Object.values(teachers) }, subjectIds: { $each: ids(ALL_SUBJECTS) } }, $set: { status: 'active' } });
  let grade12 = await Class.findOne({ institutionId: iid, name: 'GRADE 12' }).collation({ locale: 'en', strength: 2 });
  grade12 ??= await Class.create({ institutionId: iid, name: 'GRADE 12', teacherIds: [teachers.priya, teachers.arun], subjectIds: ids(ALL_SUBJECTS) });

  const g11Students = [mainStudent, ...students.slice(0, 16)];
  const g12Students = students.slice(16);
  const enrol = (classId: Id, list: Array<{ _id: Id }>) =>
    Promise.all(list.map((s) => Enrollment.updateOne({ classId, studentId: s._id }, { $setOnInsert: { institutionId: iid, classId, studentId: s._id } }, { upsert: true })));
  await enrol(grade11._id, g11Students);
  await enrol(grade12._id, g12Students);
  log(`Accounts ready: 3 teachers, ${g11Students.length + g12Students.length} students in ${g11Name} and GRADE 12.`);

  /* ------------------------------- Quizzes -------------------------------- */
  const summary: Array<{ quiz: string; phase: string; questions: number; minutes: number; source: string }> = [];
  for (const spec of DEMO_QUIZZES) {
    const teacherId = teachers[spec.teacher];
    let questions: SeedQuestion[] = buildQuestions(spec);
    let source = 'prewritten';
    if (opts.useGemini) {
      const ai = await geminiQuestions(spec, { userId: teacherId, institutionId: iid }, log);
      if (ai) {
        questions = ai;
        source = 'gemini';
      }
    }
    const exam = spec.exam ?? {};
    const settings = {
      title: spec.title,
      subjectId: subjectId.get(spec.subject),
      subjectName: spec.subject,
      language: 'English',
      difficulty: spec.difficulty,
      marksPerQuestion: spec.marksPerQuestion,
      negativeMarking: spec.negativeMarking ?? 0,
      durationMinutes: spec.durationMinutes,
      maxAttempts: exam.maxAttempts ?? 1,
      immediateFeedback: exam.immediateFeedback ?? false,
      showCorrectAnswers: exam.showCorrectAnswers ?? true,
      displayMode: 'one' as const,
      passingPercentage: 40,
      navigationPolicy: exam.navigationPolicy ?? 'free',
      requireFullscreen: exam.requireFullscreen ?? false,
      violationPolicy: exam.violationPolicy ?? 'WARNING_ONLY',
      violationLimit: exam.violationLimit ?? 3,
      recoveryPolicy: exam.recoveryPolicy ?? 'ALLOW_RESUME',
    };
    const quiz = await Quiz.create({ institutionId: iid, teacherId, ...settings, questions, status: 'published', hasUnpublishedChanges: false, latestVersion: 1, source: { method: source === 'gemini' ? 'topic' : 'manual', summary: DEMO_MARK } });
    const version = await QuizVersion.create({ institutionId: iid, quizId: quiz._id, teacherId, version: 1, ...settings, questions, totalMarks: questions.reduce((s, q) => s + q.marks, 0) });
    quiz.latestVersionId = version._id;
    await quiz.save();

    const window = windowFor(spec, now);
    const targets: Array<{ classId: Id; list: Array<{ _id: Id; username: string }> }> = [{ classId: grade11._id, list: g11Students }];
    if (spec.grade12) targets.push({ classId: grade12._id, list: g12Students });
    for (const { classId, list } of targets) {
      const assignment = await QuizAssignment.create({ institutionId: iid, quizId: quiz._id, quizVersionId: version._id, teacherId, classId, studentIds: list.map((s) => s._id), wholeClass: true, title: spec.title, subjectName: spec.subject, startAt: window.startAt, dueAt: window.dueAt });
      if (spec.phase === 'available' || spec.phase === 'upcoming') {
        await notify(list.map((s) => s._id), { institutionId: iid, type: 'quiz.assigned', title: `New quiz: ${spec.title}`, body: `${spec.durationMinutes} min · due ${window.dueAt.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`, link: `/student/quizzes/${assignment._id}` });
      }
      if (spec.phase === 'completed' || spec.phase === 'retake' || spec.phase === 'missed') {
        for (const [index, student] of list.entries()) {
          const isMain = String(student._id) === String(mainStudent._id);
          if (spec.phase === 'missed' && isMain) continue; // the demo student missed this one
          const r = rng(`${student.username}:${spec.key}`);
          if (!isMain && r() < 0.08) continue; // a few students miss each quiz
          await createAttempt({ iid, spec, version, assignment, classId, studentId: student._id, profile: profileFor(index + (classId === grade12._id ? 17 : 0), isMain), r, takenAt: window.takenAt + (index * 47 * MIN) % (9 * 3600_000), now });
        }
      }
    }
    summary.push({ quiz: spec.title, phase: spec.phase, questions: questions.length, minutes: spec.durationMinutes, source });
  }

  /* --------------- Gamification, mastery, reviews (real hooks) --------------- */
  // The demo student goes first: seedGamification gives studentIds[0] a full Problem-of-the-Day
  // streak and makes their missed questions due for review today.
  await seedGamification(iid, grade11._id, g11Students.map((s) => s._id), 7);
  await seedGamification(iid, grade12._id, g12Students.map((s) => s._id), 4);
  log('Replayed attempts through the grading, mastery, review and XP hooks.');

  return {
    created: true as const,
    accounts: {
      teachers: [vignesh.username, ...Object.values(NEW_TEACHERS).map((t) => t.username)],
      students: [mainStudent.username, ...students.map((s) => s.username)],
    },
    classes: [g11Name, 'GRADE 12'],
    quizzes: summary,
  };
}

/* ------------------------------- Helpers -------------------------------- */

interface SeedQuestion {
  qid: string;
  sourceQuestionId?: Id;
  questionHash: string;
  question: string;
  options: Array<{ id: string; text: string; misconceptionTag?: string }>;
  correctOptionId: string;
  explanation: string;
  topic: string;
  difficulty: string;
  marks: number;
}

function buildQuestions(spec: DemoQuiz) {
  const seen = new Set<string>();
  return spec.questions.map((d, i) => {
    const options = d.o.map((text, j) => ({ id: OPTION_IDS[j], text, ...(d.g?.[j] && j !== d.c ? { misconceptionTag: d.g[j]! } : {}) }));
    const parsed = questionSchema.safeParse({ question: d.q, options, correctOptionId: OPTION_IDS[d.c], explanation: d.e, topic: d.t, difficulty: spec.difficulty, marks: spec.marksPerQuestion });
    if (!parsed.success) throw new Error(`Invalid demo question ${spec.key} #${i + 1}: ${parsed.error.issues[0]?.message}`);
    const hash = questionHash({ question: d.q, options });
    if (seen.has(hash)) throw new Error(`Duplicate demo question ${spec.key} #${i + 1}`);
    seen.add(hash);
    return { qid: `${spec.key}-q${i + 1}`, questionHash: hash, question: d.q, options, correctOptionId: OPTION_IDS[d.c], explanation: d.e, topic: d.t, difficulty: spec.difficulty, marks: spec.marksPerQuestion };
  });
}

/** Optional: question content from Gemini via the existing generation pipeline (cache, quotas, usage log). */
async function geminiQuestions(spec: DemoQuiz, actor: { userId: Id; institutionId: Id }, log: (m: string) => void) {
  try {
    const request = generationRequestSchema.parse({ subject: spec.subject, source: { method: 'topic', topic: spec.title }, questionCount: spec.questions.length, difficulty: spec.difficulty, optionCount: 4, language: 'English', marksPerQuestion: spec.marksPerQuestion });
    const set = await generateQuestionSetNow(request, actor, `demo-seed-${spec.key}`, 'quiz_generation');
    const docs = await Question.find({ _id: { $in: set.questionIds } }).lean();
    if (docs.length < spec.questions.length) throw new Error(`only ${docs.length} valid questions`);
    return docs.slice(0, spec.questions.length).map((d, i) => ({ qid: `${spec.key}-q${i + 1}`, sourceQuestionId: d._id, questionHash: d.questionHash, question: d.question, options: d.options.map((o) => ({ id: o.id, text: o.text, ...(o.misconceptionTag ? { misconceptionTag: o.misconceptionTag } : {}) })), correctOptionId: d.correctOptionId, explanation: d.explanation, topic: d.topic, difficulty: spec.difficulty, marks: spec.marksPerQuestion }));
  } catch (err) {
    log(`Gemini unavailable for "${spec.title}" (${(err as Error).message}); using prewritten questions.`);
    return null;
  }
}

function windowFor(spec: DemoQuiz, now: number) {
  switch (spec.phase) {
    case 'completed': {
      const takenAt = now - spec.days * DAY;
      return { startAt: new Date(takenAt - 4 * DAY), dueAt: new Date(Math.min(takenAt + 2 * DAY, now - DAY)), takenAt };
    }
    case 'retake':
      return { startAt: new Date(now - (spec.days + 2) * DAY), dueAt: new Date(now + 4 * DAY), takenAt: now - spec.days * DAY };
    case 'missed':
      return { startAt: new Date(now - (spec.days + 7) * DAY), dueAt: new Date(now - spec.days * DAY), takenAt: now - (spec.days + 3) * DAY };
    case 'available':
      return { startAt: new Date(now - 6 * 3600_000), dueAt: new Date(now + spec.days * DAY), takenAt: now };
    case 'upcoming':
      return { startAt: new Date(now + spec.days * DAY), dueAt: new Date(now + (spec.days + 7) * DAY), takenAt: now };
  }
}

async function createAttempt(a: {
  iid: Id;
  spec: DemoQuiz;
  version: { _id: Id; quizId: Id; questions: Array<{ qid: string; correctOptionId: string; marks: number; topic: string; options: Array<{ id: string; misconceptionTag?: string | null }> }>; negativeMarking?: number | null };
  assignment: { _id: Id };
  classId: Id;
  studentId: Id;
  profile: Profile;
  r: () => number;
  takenAt: number;
  now: number;
}) {
  const { spec, version, profile, r } = a;
  const iid = a.iid;
  // Older quizzes are a little weaker for improving students (the trend), harder quizzes lower.
  const age = clamp(spec.days / 40, 0, 1);
  const p = clamp(
    profile.base +
      (profile.strong.includes(spec.subject) ? 0.18 : 0) -
      (profile.weak.includes(spec.subject) ? 0.25 : 0) -
      (profile.weakQuizzes.includes(spec.key) ? 0.3 : 0) -
      profile.trend * age +
      (spec.difficulty === 'Hard' ? -0.12 : spec.difficulty === 'Medium' ? -0.05 : 0),
    0.1,
    0.97,
  );
  const answers = new Map<string, string | null>();
  for (const q of version.questions) {
    const x = r();
    if (x < p) answers.set(q.qid, q.correctOptionId);
    else if (r() < 0.07) answers.set(q.qid, null);
    else {
      // Most wrong answers pick the tagged misconception, so the misconception report shows patterns.
      const wrong = q.options.filter((o) => o.id !== q.correctOptionId);
      const tagged = wrong.find((o) => o.misconceptionTag);
      answers.set(q.qid, (tagged && r() < 0.65 ? tagged : wrong[Math.floor(r() * wrong.length)]).id);
    }
  }
  const graded = gradeAttempt(version.questions, answers, version.negativeMarking ?? 0);
  const durationMs = spec.durationMinutes * MIN;
  const submittedAt = new Date(Math.min(a.takenAt, a.now - 3600_000));
  const timedOut = r() < 0.06;
  const startedAt = new Date(submittedAt.getTime() - (timedOut ? durationMs : durationMs * (0.4 + 0.5 * r())));
  const violations = r() < 0.12 ? [{ type: 'TAB_SWITCH', at: new Date(startedAt.getTime() + 4 * MIN), counted: true, detail: 'Window lost focus' }] : [];
  const attempt = await QuizAttempt.create({
    institutionId: iid,
    assignmentId: a.assignment._id,
    quizId: version.quizId,
    quizVersionId: version._id,
    studentId: a.studentId,
    classId: a.classId,
    attemptNumber: 1,
    status: 'submitted',
    startedAt,
    deadlineAt: new Date(startedAt.getTime() + durationMs),
    submittedAt,
    autoSubmitted: timedOut,
    submissionReason: timedOut ? 'timeout' : 'manual',
    instructionsAcceptedAt: startedAt,
    violations,
    violationCount: violations.length,
    score: graded.score,
    maxScore: graded.maxScore,
    percentage: graded.percentage,
    passed: graded.percentage >= 40,
    correctCount: graded.correctCount,
    incorrectCount: graded.incorrectCount,
    unansweredCount: graded.unansweredCount,
    topicStats: graded.topicStats,
    subjectName: spec.subject,
  });
  await StudentAnswer.insertMany(
    graded.graded.map((g) => ({ institutionId: iid, attemptId: attempt._id, studentId: a.studentId, quizId: version.quizId, qid: g.qid, topic: version.questions.find((q) => q.qid === g.qid)!.topic, selectedOptionId: g.selectedOptionId, locked: true, isCorrect: g.isCorrect, marksAwarded: g.marksAwarded, answeredAt: submittedAt })),
  );
}
