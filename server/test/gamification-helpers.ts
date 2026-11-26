import { Types } from 'mongoose';
import { Quiz, QuizAssignment, QuizAttempt, QuizVersion, StudentAnswer } from '../src/models';
import { gradeAttempt } from '../src/services/grading';

type Id = Types.ObjectId;
let seq = 0;

export interface WorldSide {
  inst: { _id: Id };
  teacher: { _id: Id };
  subject: { _id: Id; name?: string };
  klass: { _id: Id };
}

/** Publishes a quiz version with the given difficulties for the side's class subject. */
export async function makeVersion(side: WorldSide, difficulties: Array<'Easy' | 'Medium' | 'Hard'>, topic = 'Algebra') {
  const n = ++seq;
  const questions = difficulties.map((difficulty, i) => ({
    qid: `q${i + 1}`,
    questionHash: `hash-${n}-${i}`,
    question: `Synthetic question ${n}.${i + 1}: what is ${i} + ${n}?`,
    options: [
      { id: 'A', text: `${i + n}` },
      { id: 'B', text: `${i + n + 1}`, misconceptionTag: 'off by one' },
      { id: 'C', text: `${i + n + 2}`, misconceptionTag: 'counts twice' },
    ],
    correctOptionId: 'A',
    explanation: 'Adding the two numbers gives the first option exactly.',
    topic,
    difficulty,
    marks: 1,
  }));
  const settings = { title: `Quiz ${n}`, subjectId: side.subject._id, subjectName: 'Mathematics', negativeMarking: 0, maxAttempts: 3 };
  const quiz = await Quiz.create({ institutionId: side.inst._id, teacherId: side.teacher._id, ...settings, questions, status: 'published', hasUnpublishedChanges: false, latestVersion: 1 });
  const version = await QuizVersion.create({ institutionId: side.inst._id, quizId: quiz._id, teacherId: side.teacher._id, version: 1, ...settings, questions, totalMarks: questions.length });
  return { quiz, version };
}

/**
 * Creates a submitted, server-graded attempt (as `finalize` would) without calling the award hooks.
 * The assignment is closed at submission unless `open` (open assignments lock their questions out of practice).
 * `correct[i]` says whether question i was answered correctly (null = unanswered).
 */
export async function gradedAttempt(side: WorldSide, studentId: Id, opts: { version?: Awaited<ReturnType<typeof makeVersion>>['version']; difficulties?: Array<'Easy' | 'Medium' | 'Hard'>; correct?: Array<boolean | null>; submittedAt?: Date; topic?: string; open?: boolean } = {}) {
  const version = opts.version ?? (await makeVersion(side, opts.difficulties ?? ['Medium', 'Medium', 'Medium'], opts.topic)).version;
  const correct = opts.correct ?? version.questions.map(() => true);
  const submittedAt = opts.submittedAt ?? new Date();
  const assignment = await QuizAssignment.create({ institutionId: side.inst._id, quizId: version.quizId, quizVersionId: version._id, teacherId: side.teacher._id, classId: side.klass._id, studentIds: [studentId], title: version.title, subjectName: 'Mathematics', startAt: new Date(submittedAt.getTime() - 86_400_000), dueAt: new Date(submittedAt.getTime() + 86_400_000), closedAt: opts.open ? null : submittedAt });
  const answers = new Map(version.questions.map((q, i) => [q.qid, correct[i] === null ? null : correct[i] ? q.correctOptionId : 'B']));
  const r = gradeAttempt(version.questions, answers, 0);
  const attempt = await QuizAttempt.create({
    institutionId: side.inst._id,
    assignmentId: assignment._id,
    quizId: version.quizId,
    quizVersionId: version._id,
    studentId,
    classId: side.klass._id,
    attemptNumber: 1,
    status: 'submitted',
    startedAt: new Date(submittedAt.getTime() - 120_000),
    deadlineAt: submittedAt,
    submittedAt,
    score: r.score,
    maxScore: r.maxScore,
    percentage: r.percentage,
    correctCount: r.correctCount,
    incorrectCount: r.incorrectCount,
    unansweredCount: r.unansweredCount,
    topicStats: r.topicStats,
    subjectName: 'Mathematics',
  });
  await StudentAnswer.insertMany(r.graded.map((g) => ({ institutionId: side.inst._id, attemptId: attempt._id, studentId, quizId: version.quizId, qid: g.qid, selectedOptionId: g.selectedOptionId, isCorrect: g.isCorrect, marksAwarded: g.marksAwarded })));
  return { attempt, version };
}

/** A Date at `HH:MM` UTC on the given UTC day. */
export const utc = (day: string, time = '06:00') => new Date(`${day}T${time}:00.000Z`);

/**
 * Fills the student's mission slots for the weeks of `dates` with inert placeholders, so tests
 * that assert exact XP are not affected by whichever missions the seeded selection picks.
 */
export async function parkMissions(institutionId: Id, studentId: Id, dates: Date[] = [new Date()], tz = 'Asia/Kolkata') {
  const { StudentMission } = await import('../src/models');
  const { dayKey, weekStart } = await import('../src/services/gamification');
  const weeks = [...new Set(dates.map((d) => weekStart(dayKey(d, tz))))];
  for (const week of weeks) {
    await StudentMission.insertMany([0, 1, 2].map((slot) => ({ institutionId, studentId, weekStart: week, templateKey: `test_noop_${slot}`, slot, target: 999, xpReward: 0 })));
  }
}
