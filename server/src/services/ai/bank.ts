import type { Types } from 'mongoose';
import type { GenerationRequest } from '@portal/shared';
import { Question, type QuestionDoc } from '../../models/AI';
import { QuizVersion } from '../../models/Quiz';
import { normText, type planCells } from './normalize';

/*
 * Question bank first (requirements v1.0, Section 3): approved questions are used before the AI
 * writes new ones. A bank question is approved once a teacher has published it unchanged.
 */

type Id = Types.ObjectId;

const bankKey = (q: { subject: string; language: string; difficulty: string; topic: string }) => [q.subject, q.language, q.difficulty, q.topic].map(normText).join('|');

interface PublishedQuestion {
  sourceQuestionId?: unknown;
  questionHash: string;
  correctOptionId: string;
}

/**
 * Marks the bank copies of published questions as approved. A question whose text, options or
 * answer the teacher changed is not the bank's question any more, so its bank copy is left alone.
 * Returns how many were newly marked.
 */
export async function approveInBank(published: PublishedQuestion[]) {
  const bySource = new Map(published.filter((q) => q.sourceQuestionId).map((q) => [String(q.sourceQuestionId), q]));
  if (!bySource.size) return 0;
  const docs = await Question.find({ _id: { $in: [...bySource.keys()] }, approvedKey: null }).select('questionHash correctOptionId subject language difficulty topic').lean();
  const now = new Date();
  const ops = docs.flatMap((d) => {
    const q = bySource.get(d._id.toString())!;
    if (q.questionHash !== d.questionHash || q.correctOptionId !== d.correctOptionId || !d.subject || !d.language) return [];
    return [{ updateOne: { filter: { _id: d._id, approvedKey: null }, update: { $set: { approvedKey: bankKey({ subject: d.subject, language: d.language, difficulty: d.difficulty, topic: d.topic }), approvedAt: now } } } }];
  });
  return ops.length ? (await Question.bulkWrite(ops)).modifiedCount : 0;
}

/** Marks questions published before approvals were recorded. Safe to run again. */
export async function backfillApprovals() {
  let marked = 0;
  for await (const v of QuizVersion.find().select('questions.sourceQuestionId questions.questionHash questions.correctOptionId').lean().cursor()) marked += await approveInBank(v.questions);
  return marked;
}

/**
 * Approved questions that fit a request, up to the number planned per topic and difficulty. Always the same ones,
 * oldest approval first, so identical requests stay identical. Requests based on a file or with
 * instructions need questions written for them, so they get none.
 */
export async function approvedFor(request: GenerationRequest, plan: ReturnType<typeof planCells>, institutionId: Id, useShared: boolean): Promise<QuestionDoc[]> {
  if (request.source.method === 'pdf' || request.instructions) return [];
  const own = { scope: 'institution' as const, institutionId };
  const out = new Map<string, QuestionDoc>();
  for (const t of plan) {
    const found = await Question.find({
      approvedKey: bankKey({ subject: request.subject, language: request.language, difficulty: t.difficulty, topic: t.name }),
      flagged: { $ne: true },
      options: { $size: request.optionCount },
      ...(request.classBand ? { classBand: request.classBand } : {}),
      $or: useShared ? [own, { scope: 'global' }] : [own],
    })
      .sort({ approvedAt: 1, _id: 1 })
      // The school and the shared bank can each hold a copy of the same question.
      .limit(t.count * 2)
      .lean<QuestionDoc[]>();
    let left = t.count;
    for (const q of found) {
      if (!left) break;
      if (out.has(q.questionHash)) continue;
      out.set(q.questionHash, q);
      left--;
    }
  }
  return [...out.values()];
}
