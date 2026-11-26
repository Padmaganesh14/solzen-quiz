import type { Types } from 'mongoose';
import { AuditLog } from '../models/AuditLog';
import { AIUsageLog, GenerationJob, QuizGenerationCache } from '../models/AI';
import { QuizAssignment, QuizAttempt } from '../models/Quiz';
import { Institution } from '../models/Institution';
import { User } from '../models/User';

type Id = Types.ObjectId;

/** Best submitted percentage per (assignment, student), the basis for averages and completion. */
export async function bestAttempts(match: Record<string, unknown>) {
  return QuizAttempt.aggregate<{ assignmentId: Id; studentId: Id; quizId: Id; best: number; attempts: number; subjectName?: string; lastAt: Date }>([
    { $match: { ...match, status: 'submitted' } },
    {
      $group: {
        _id: { a: '$assignmentId', s: '$studentId' },
        quizId: { $first: '$quizId' },
        best: { $max: '$percentage' },
        attempts: { $sum: 1 },
        subjectName: { $first: '$subjectName' },
        lastAt: { $max: '$submittedAt' },
      },
    },
    { $project: { _id: 0, assignmentId: '$_id.a', studentId: '$_id.s', quizId: 1, best: 1, attempts: 1, subjectName: 1, lastAt: 1 } },
  ]);
}

export interface StudentSummary {
  studentId: string;
  completed: number;
  assigned: number;
  overdue: number;
  average: number | null;
  needsAttention: boolean;
  reason?: string;
}

/**
 * Per-student completion and averages over the assignments matched by `assignmentMatch`.
 * A student needs attention if their average is below 50% or they have two or more overdue quizzes.
 */
export async function studentSummaries(institutionId: Id, assignmentMatch: Record<string, unknown> = {}, studentIds?: Id[]) {
  const now = new Date();
  const assignments = await QuizAssignment.find({ institutionId, startAt: { $lte: now }, ...assignmentMatch })
    .select('studentIds dueAt closedAt')
    .lean();
  const best = await bestAttempts({ institutionId, assignmentId: { $in: assignments.map((a) => a._id) } });
  const done = new Map<string, number[]>();
  for (const b of best) {
    const key = b.studentId.toString();
    done.set(key, [...(done.get(key) ?? []), b.best]);
  }
  const doneSet = new Set(best.map((b) => `${b.assignmentId}:${b.studentId}`));
  const summary = new Map<string, StudentSummary>();
  const filter = studentIds ? new Set(studentIds.map(String)) : null;
  for (const a of assignments) {
    for (const s of a.studentIds) {
      const sid = s.toString();
      if (filter && !filter.has(sid)) continue;
      const row = summary.get(sid) ?? { studentId: sid, completed: 0, assigned: 0, overdue: 0, average: null, needsAttention: false };
      row.assigned++;
      if (doneSet.has(`${a._id}:${sid}`)) row.completed++;
      else if (a.dueAt < now || a.closedAt) row.overdue++;
      summary.set(sid, row);
    }
  }
  for (const row of summary.values()) {
    const scores = done.get(row.studentId);
    row.average = scores?.length ? scores.reduce((x, y) => x + y, 0) / scores.length : null;
    if (row.average !== null && row.average < 50) {
      row.needsAttention = true;
      row.reason = `Average ${row.average.toFixed(0)}%`;
    } else if (row.overdue >= 2) {
      row.needsAttention = true;
      row.reason = `${row.overdue} overdue quizzes`;
    }
  }
  return [...summary.values()];
}

export function aggregateSummaries(rows: StudentSummary[]) {
  const assigned = rows.reduce((s, r) => s + r.assigned, 0);
  const completed = rows.reduce((s, r) => s + r.completed, 0);
  const scored = rows.filter((r) => r.average !== null);
  return {
    completionRate: assigned ? (completed / assigned) * 100 : null,
    averageScore: scored.length ? scored.reduce((s, r) => s + (r.average ?? 0), 0) / scored.length : null,
    needsAttention: rows.filter((r) => r.needsAttention),
  };
}

export async function attachNames<T extends { studentId: string }>(rows: T[]) {
  const users = await User.find({ _id: { $in: rows.map((r) => r.studentId) } }).select('fullName username').lean();
  const map = new Map(users.map((u) => [u._id.toString(), u]));
  return rows.map((r) => ({ ...r, fullName: map.get(r.studentId)?.fullName ?? 'Unknown', username: map.get(r.studentId)?.username }));
}

export async function recentActivity(filter: Record<string, unknown>, limit = 10) {
  const logs = await AuditLog.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
  return logs.map((l) => ({ id: l._id.toString(), action: l.action, summary: l.summary ?? l.action, actorName: l.actorName, actorRole: l.actorRole, createdAt: l.createdAt }));
}

/** AI usage totals: request volume, cache-hit rate and estimated spend. */
export async function aiUsageSummary(match: Record<string, unknown> = {}) {
  const [row] = await AIUsageLog.aggregate<{ requests: number; hits: number; misses: number; failed: number; cost: number; inputTokens: number; outputTokens: number }>([
    { $match: match },
    {
      $group: {
        _id: null,
        requests: { $sum: 1 },
        hits: { $sum: { $cond: ['$cacheHit', 1, 0] } },
        misses: { $sum: { $cond: ['$cacheHit', 0, 1] } },
        failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } },
        cost: { $sum: '$estimatedCostUsd' },
        inputTokens: { $sum: '$inputTokens' },
        outputTokens: { $sum: '$outputTokens' },
      },
    },
  ]);
  const r = row ?? { requests: 0, hits: 0, misses: 0, failed: 0, cost: 0, inputTokens: 0, outputTokens: 0 };
  return { ...r, hitRate: r.requests ? (r.hits / r.requests) * 100 : null };
}

export async function aiUsageDaily(days: number, match: Record<string, unknown> = {}) {
  const since = new Date(Date.now() - days * 86400_000);
  return AIUsageLog.aggregate<{ date: string; hits: number; misses: number; cost: number }>([
    { $match: { ...match, createdAt: { $gte: since } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
        hits: { $sum: { $cond: ['$cacheHit', 1, 0] } },
        misses: { $sum: { $cond: ['$cacheHit', 0, 1] } },
        cost: { $sum: '$estimatedCostUsd' },
      },
    },
    { $sort: { _id: 1 } },
    { $project: { _id: 0, date: '$_id', hits: 1, misses: 1, cost: 1 } },
  ]);
}

export async function platformCounts() {
  const [institutions, activeInstitutions, teachers, students, quizzesGenerated, attempts, cacheEntries] = await Promise.all([
    Institution.countDocuments(),
    Institution.countDocuments({ status: 'active' }),
    User.countDocuments({ role: 'teacher', status: 'active' }),
    User.countDocuments({ role: 'student', status: 'active' }),
    GenerationJob.countDocuments({ status: 'succeeded' }),
    QuizAttempt.countDocuments({ status: 'submitted' }),
    QuizGenerationCache.countDocuments({ status: 'ready' }),
  ]);
  return { institutions, activeInstitutions, teachers, students, quizzesGenerated, attempts, cacheEntries };
}
