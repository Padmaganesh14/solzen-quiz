import type { Types } from 'mongoose';
import { QuizAssignment, QuizAttempt } from '../models/Quiz';
import { masteryFor, weakTopicsOf } from './learning/mastery';

/**
 * A single student's learning progress: timeline, subject/topic accuracy, completion and
 * improvement across repeated attempts. Callers must already have authorised access to the student.
 */
export async function studentProgress(institutionId: Types.ObjectId, studentId: Types.ObjectId) {
  const now = new Date();
  const [attempts, assignments, mastery] = await Promise.all([
    QuizAttempt.find({ institutionId, studentId, status: 'submitted' }).sort({ submittedAt: 1 }).populate('assignmentId', 'title').lean(),
    QuizAssignment.find({ institutionId, studentIds: studentId, startAt: { $lte: now } }).select('title dueAt closedAt').lean(),
    // Academic mastery (ConceptMastery) is the single source of weak topics.
    masteryFor(institutionId, studentId),
  ]);

  const timeline = attempts.map((a) => ({
    attemptId: a._id.toString(),
    title: (a.assignmentId as unknown as { title?: string })?.title ?? 'Quiz',
    subject: a.subjectName,
    date: a.submittedAt,
    percentage: Math.round(a.percentage * 10) / 10,
    attemptNumber: a.attemptNumber,
  }));

  const bySubject = new Map<string, { correct: number; total: number }>();
  const byTopic = new Map<string, { correct: number; total: number }>();
  for (const a of attempts) {
    const subject = a.subjectName ?? 'General';
    for (const t of a.topicStats) {
      const s = bySubject.get(subject) ?? { correct: 0, total: 0 };
      s.correct += t.correct ?? 0;
      s.total += t.total ?? 0;
      bySubject.set(subject, s);
      const key = t.topic ?? 'General';
      const tp = byTopic.get(key) ?? { correct: 0, total: 0 };
      tp.correct += t.correct ?? 0;
      tp.total += t.total ?? 0;
      byTopic.set(key, tp);
    }
  }
  const accuracy = (m: Map<string, { correct: number; total: number }>) =>
    [...m.entries()].map(([name, v]) => ({ name, correct: v.correct, total: v.total, accuracy: v.total ? (v.correct / v.total) * 100 : 0 })).sort((a, b) => a.accuracy - b.accuracy);

  const completedIds = new Set(attempts.map((a) => a.assignmentId && (a.assignmentId as unknown as { _id: Types.ObjectId })._id.toString()));
  const completed = assignments.filter((a) => completedIds.has(a._id.toString())).length;
  const overdue = assignments.filter((a) => !completedIds.has(a._id.toString()) && (a.dueAt < now || a.closedAt)).length;

  // Improvement: first vs best attempt for quizzes taken more than once.
  const grouped = new Map<string, typeof attempts>();
  for (const a of attempts) {
    const key = (a.assignmentId as unknown as { _id: Types.ObjectId })._id.toString();
    grouped.set(key, [...(grouped.get(key) ?? []), a]);
  }
  const improvement = [...grouped.values()]
    .filter((list) => list.length > 1)
    .map((list) => ({
      title: (list[0].assignmentId as unknown as { title?: string })?.title ?? 'Quiz',
      first: list[0].percentage,
      best: Math.max(...list.map((x) => x.percentage)),
      attempts: list.length,
    }));

  const topics = accuracy(byTopic);
  return {
    timeline,
    subjects: accuracy(bySubject),
    topics,
    completion: { assigned: assignments.length, completed, overdue, pending: assignments.length - completed - overdue },
    improvement,
    average: attempts.length ? attempts.reduce((s, a) => s + a.percentage, 0) / attempts.length : null,
    mastery,
    revisionTopics: [...new Set(weakTopicsOf(mastery).map((t) => t.topic))],
  };
}
