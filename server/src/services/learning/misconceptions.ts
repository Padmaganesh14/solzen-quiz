import type { Types } from 'mongoose';
import type { MisconceptionRow } from '@portal/shared';
import { LEARNING } from '../../config/learning';
import { QuizAssignment, QuizAttempt, QuizVersion, StudentAnswer } from '../../models/Quiz';

type Id = Types.ObjectId;

/**
 * Most frequently chosen misconceptions: wrong options picked in graded attempts, grouped by the
 * option's misconception tag within (subject, topic). Scoped to the given assignment filter, so a
 * teacher only sees their own assignments' classes.
 */
export async function misconceptions(institutionId: Id, assignmentFilter: Record<string, unknown>): Promise<MisconceptionRow[]> {
  const assignmentIds = await QuizAssignment.find({ institutionId, ...assignmentFilter }).distinct('_id');
  if (!assignmentIds.length) return [];
  const attempts = await QuizAttempt.find({ institutionId, assignmentId: { $in: assignmentIds }, status: 'submitted' })
    .sort({ submittedAt: -1 })
    .limit(LEARNING.misconceptions.attemptLimit)
    .select('_id quizVersionId studentId')
    .lean();
  const [answers, versions] = await Promise.all([
    StudentAnswer.find({ institutionId, attemptId: { $in: attempts.map((a) => a._id) }, isCorrect: false, selectedOptionId: { $ne: null } }).select('attemptId qid selectedOptionId').lean(),
    QuizVersion.find({ institutionId, _id: { $in: [...new Set(attempts.map((a) => a.quizVersionId.toString()))] } }).select('subjectName questions.qid questions.topic questions.options').lean(),
  ]);
  const attemptById = new Map(attempts.map((a) => [a._id.toString(), a]));
  const versionById = new Map(versions.map((v) => [v._id.toString(), v]));
  const groups = new Map<string, { tag: string; topic: string; subjectName: string; count: number; students: Set<string>; example: string }>();
  for (const ans of answers) {
    const at = attemptById.get(ans.attemptId.toString());
    const v = at && versionById.get(at.quizVersionId.toString());
    const q = v?.questions.find((x) => x.qid === ans.qid);
    const opt = q?.options.find((o) => o.id === ans.selectedOptionId);
    const tag = opt?.misconceptionTag;
    if (!v || !q || !opt || !tag) continue;
    const key = `${v.subjectName}␟${q.topic}␟${tag}`;
    const g = groups.get(key) ?? { tag, topic: q.topic, subjectName: v.subjectName, count: 0, students: new Set<string>(), example: opt.text };
    g.count++;
    g.students.add(at.studentId.toString());
    groups.set(key, g);
  }
  return [...groups.values()]
    .map((g) => ({ tag: g.tag, topic: g.topic, subjectName: g.subjectName, count: g.count, students: g.students.size, example: g.example }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    .slice(0, LEARNING.misconceptions.top);
}
