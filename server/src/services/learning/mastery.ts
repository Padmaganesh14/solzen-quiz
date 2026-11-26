import type { Types } from 'mongoose';
import type { ClassMasteryRow, MasteryRow } from '@portal/shared';
import { LEARNING } from '../../config/learning';
import { logger } from '../../lib/logger';
import { ConceptMastery } from '../../models/Learning';
import { QuizAttempt, QuizVersion, StudentAnswer } from '../../models/Quiz';
import { normText } from '../ai/normalize';
import { computeMastery, masteryLevel } from './algorithms';

type Id = Types.ObjectId;

/**
 * Rebuilds a student's ConceptMastery rows from every graded assignment attempt, in submission
 * order. A full recompute is idempotent and self-healing: re-running it after a retry, a crash or a
 * double submit always yields the same rows. Practice and reviews are deliberately not inputs.
 */
export async function recomputeMastery(institutionId: Id, studentId: Id) {
  const attempts = await QuizAttempt.find({ institutionId, studentId, status: 'submitted' }).select('_id quizVersionId subjectName submittedAt').sort({ submittedAt: 1, _id: 1 }).lean();
  const [answers, versions] = await Promise.all([
    StudentAnswer.find({ institutionId, attemptId: { $in: attempts.map((a) => a._id) } }).select('attemptId qid topic isCorrect').lean(),
    QuizVersion.find({ _id: { $in: [...new Set(attempts.map((a) => a.quizVersionId.toString()))] } }).select('subjectName questions.qid questions.topic').lean(),
  ]);
  const versionById = new Map(versions.map((v) => [v._id.toString(), v]));
  const answersByAttempt = new Map<string, Map<string, (typeof answers)[number]>>();
  for (const a of answers) {
    const key = a.attemptId.toString();
    if (!answersByAttempt.has(key)) answersByAttempt.set(key, new Map());
    answersByAttempt.get(key)!.set(a.qid, a);
  }

  const groups = new Map<string, { subjectName: string; topic: string; outcomes: number[]; last: Date | null }>();
  for (const at of attempts) {
    const v = versionById.get(at.quizVersionId.toString());
    if (!v) continue;
    const subjectName = at.subjectName ?? v.subjectName ?? 'General';
    const mine = answersByAttempt.get(at._id.toString());
    for (const q of v.questions) {
      const ans = mine?.get(q.qid);
      if (!ans) continue;
      if (ans.isCorrect === null && !LEARNING.mastery.unansweredCountsAsWrong) continue;
      const topic = q.topic ?? ans.topic ?? 'General';
      const key = `${normText(subjectName)}␟${normText(topic)}`;
      const g = groups.get(key) ?? { subjectName, topic, outcomes: [], last: null };
      g.outcomes.push(ans.isCorrect === true ? 1 : 0);
      g.last = at.submittedAt ?? g.last;
      groups.set(key, g);
    }
  }

  const ops = [...groups.entries()].map(([key, g]) => {
    const [subjectKey, topicKey] = key.split('␟');
    const m = computeMastery(g.outcomes);
    return {
      updateOne: {
        filter: { studentId, subjectKey, topicKey },
        update: { $set: { institutionId, subjectName: g.subjectName, topic: g.topic, mastery: m.mastery, confidence: m.confidence, answered: m.answered, correct: m.correct, lastPractisedAt: g.last } },
        upsert: true,
      },
    };
  });
  if (ops.length) await ConceptMastery.bulkWrite(ops, { ordered: false });
  // Topics no longer backed by any graded answer (e.g. a deleted attempt) are removed.
  const keep = [...groups.keys()].map((k) => k.split('␟'));
  await ConceptMastery.deleteMany({ studentId, $nor: keep.length ? keep.map(([subjectKey, topicKey]) => ({ subjectKey, topicKey })) : [{ _id: null }] });
}

/** Recomputes when graded attempts exist that are newer than the stored mastery (or none is stored). */
export async function ensureMastery(institutionId: Id, studentId: Id) {
  const [latestAttempt, latestRow] = await Promise.all([
    QuizAttempt.findOne({ institutionId, studentId, status: 'submitted' }).sort({ submittedAt: -1 }).select('submittedAt').lean(),
    ConceptMastery.findOne({ studentId }).sort({ updatedAt: -1 }).select('updatedAt').lean(),
  ]);
  if (!latestAttempt) return;
  const rowAt = (latestRow as { updatedAt?: Date } | null)?.updatedAt;
  if (!rowAt || (latestAttempt.submittedAt && latestAttempt.submittedAt > rowAt)) {
    try {
      await recomputeMastery(institutionId, studentId);
    } catch (err) {
      logger.error({ err }, 'Mastery recompute failed');
    }
  }
}

const toRow = (r: { subjectName: string; topic: string; mastery: number; confidence: number; answered: number; correct: number; lastPractisedAt?: Date | null }): MasteryRow => ({
  subjectName: r.subjectName,
  topic: r.topic,
  mastery: Math.round(r.mastery * 1000) / 10,
  confidence: Math.round(r.confidence * 100) / 100,
  answered: r.answered,
  correct: r.correct,
  level: masteryLevel(r),
  lastPractisedAt: r.lastPractisedAt ? r.lastPractisedAt.toISOString() : null,
});

/** All of a student's topic mastery rows, weakest first. */
export async function masteryFor(institutionId: Id, studentId: Id): Promise<MasteryRow[]> {
  await ensureMastery(institutionId, studentId);
  const rows = await ConceptMastery.find({ institutionId, studentId }).lean();
  return rows.map(toRow).sort((a, b) => a.mastery - b.mastery || b.confidence - a.confidence);
}

/** Weak topics (enough evidence, mastery below the threshold), weakest first. The single source of "weak topics". */
export function weakTopicsOf(rows: MasteryRow[]) {
  return rows.filter((r) => r.level === 'weak').slice(0, LEARNING.mastery.maxRevisionTopics);
}

/** Class (or institution) topic mastery: average over students with enough evidence on the topic. */
export async function groupMastery(institutionId: Id, studentIds?: Id[]): Promise<ClassMasteryRow[]> {
  const rows = await ConceptMastery.aggregate<{ _id: { s: string; t: string }; subjectName: string; topic: string; avg: number; students: number; weak: number }>([
    { $match: { institutionId, answered: { $gte: LEARNING.mastery.minAnswered }, ...(studentIds ? { studentId: { $in: studentIds } } : {}) } },
    {
      $group: {
        _id: { s: '$subjectKey', t: '$topicKey' },
        subjectName: { $first: '$subjectName' },
        topic: { $first: '$topic' },
        avg: { $avg: '$mastery' },
        students: { $sum: 1 },
        weak: { $sum: { $cond: [{ $lt: ['$mastery', LEARNING.mastery.weakBelow] }, 1, 0] } },
      },
    },
    { $sort: { avg: 1 } },
  ]);
  return rows.map((r) => ({ subjectName: r.subjectName, topic: r.topic, averageMastery: Math.round(r.avg * 1000) / 10, students: r.students, weakStudents: r.weak }));
}
