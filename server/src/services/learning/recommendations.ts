import type { Types } from 'mongoose';
import type { ClassMasteryRow, MasteryRow, MisconceptionRow, Recommendation as RecommendationView } from '@portal/shared';
import { LEARNING } from '../../config/learning';
import { isDuplicateKeyError } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { AIUsageLog } from '../../models/AI';
import { Recommendation } from '../../models/Learning';
import { estimateCost, getSettings } from '../settings';
import { generator, type AdviceRequest } from '../ai/generator';
import { institutionGamification } from '../gamification/service';
import { dayKey } from '../gamification/time';

type Id = Types.ObjectId;
const R = LEARNING.recommendations;

/*
 * Prompts are built ONLY from aggregated numbers: subject and topic names, percentages and counts.
 * No names, usernames, emails, ids or free text written by students ever enter a prompt.
 */

export interface StudentFacts {
  topics: Array<Pick<MasteryRow, 'subjectName' | 'topic' | 'mastery' | 'confidence' | 'answered'>>;
  dueReviews: number;
  upcomingDeadlines: number;
}

export interface ClassFacts {
  students: number;
  topics: ClassMasteryRow[];
  misconceptions: Array<Pick<MisconceptionRow, 'topic' | 'tag' | 'count'>>;
}

const SYSTEM_STUDENT = [
  'You are a supportive study coach for a school student.',
  'From the anonymous progress numbers given, write 2-3 short sentences (under 80 words) saying what to work on next and why.',
  'Be encouraging and concrete; mention at most two topics. Never invent data, grades or names. Plain text, no lists or markdown.',
].join('\n');

const SYSTEM_CLASS = [
  'You advise a school teacher about one class.',
  'From the anonymous, aggregated class numbers given, write 2-4 short sentences (under 100 words): which topics to reteach first, which misconceptions to address, and one practical classroom idea.',
  'Never invent data or refer to individual students. Plain text, no lists or markdown.',
].join('\n');

const pct = (v: number) => `${Math.round(v)}%`;

export function buildStudentPrompt(f: StudentFacts): AdviceRequest {
  const topics = [...f.topics].sort((a, b) => a.mastery - b.mastery).slice(0, R.maxTopicsInPrompt);
  const user = [
    'Topic mastery (weakest first):',
    ...(topics.length ? topics.map((t) => `- ${t.topic} (${t.subjectName}): mastery ${pct(t.mastery)}, confidence ${pct(t.confidence * 100)}, ${t.answered} questions answered`) : ['- no assessed topics yet']),
    `Reviews due today: ${f.dueReviews}`,
    `Assignments due in the next 7 days: ${f.upcomingDeadlines}`,
  ].join('\n');
  return { system: SYSTEM_STUDENT, user };
}

export function buildClassPrompt(f: ClassFacts): AdviceRequest {
  const topics = [...f.topics].sort((a, b) => a.averageMastery - b.averageMastery).slice(0, R.maxTopicsInPrompt);
  const user = [
    `Class size: ${f.students} students`,
    'Topic mastery across the class (weakest first):',
    ...(topics.length ? topics.map((t) => `- ${t.topic} (${t.subjectName}): average mastery ${pct(t.averageMastery)}, ${t.weakStudents} of ${t.students} assessed students below the weak threshold`) : ['- no assessed topics yet']),
    'Most frequent misconceptions (from chosen wrong options):',
    ...(f.misconceptions.length ? f.misconceptions.slice(0, 6).map((m) => `- ${m.topic}: "${m.tag}" chosen ${m.count} times`) : ['- none recorded']),
  ].join('\n');
  return { system: SYSTEM_CLASS, user };
}

export function fallbackStudent(f: StudentFacts): string {
  const weak = [...f.topics].filter((t) => t.answered >= LEARNING.mastery.minAnswered).sort((a, b) => a.mastery - b.mastery);
  const parts: string[] = [];
  if (f.dueReviews) parts.push(`Start with your ${f.dueReviews} due review${f.dueReviews === 1 ? '' : 's'}; they only take a few minutes.`);
  if (weak[0] && weak[0].mastery < LEARNING.mastery.weakBelow * 100) parts.push(`Then practise ${weak[0].topic} (${weak[0].subjectName}), your weakest topic at ${pct(weak[0].mastery)} mastery.`);
  else if (weak[0]) parts.push(`You’re doing well. Keep ${weak[0].topic} fresh with a short practice set.`);
  if (f.upcomingDeadlines) parts.push(`You have ${f.upcomingDeadlines} assignment${f.upcomingDeadlines === 1 ? '' : 's'} due this week, so plan time for ${f.upcomingDeadlines === 1 ? 'it' : 'them'}.`);
  return parts.join(' ') || 'Complete your assigned quizzes to get personalised suggestions.';
}

export function fallbackClass(f: ClassFacts): string {
  const weak = [...f.topics].sort((a, b) => a.averageMastery - b.averageMastery);
  const parts: string[] = [];
  if (weak[0]) parts.push(`Reteach ${weak[0].topic} first: average mastery is ${pct(weak[0].averageMastery)}, with ${weak[0].weakStudents} of ${weak[0].students} students below the threshold.`);
  if (weak[1] && weak[1].averageMastery < LEARNING.mastery.weakBelow * 100) parts.push(`${weak[1].topic} also needs attention (${pct(weak[1].averageMastery)}).`);
  if (f.misconceptions[0]) parts.push(`Address the misconception "${f.misconceptions[0].tag}" in ${f.misconceptions[0].topic}; it was chosen ${f.misconceptions[0].count} times.`);
  return parts.join(' ') || 'Not enough graded work yet. Assign a short diagnostic quiz to see where the class stands.';
}

/**
 * Cached per (scope, target, day). Uses the AI provider when configured and under the
 * per-institution daily cap; otherwise, or on any failure, the rule-based fallback.
 * Usage is logged without content.
 */
export async function recommendationFor(opts: { institutionId: Id; scope: 'student' | 'class'; targetId: Id; userId: Id; facts: () => Promise<StudentFacts | ClassFacts> }): Promise<RecommendationView> {
  const { timezone } = await institutionGamification(opts.institutionId);
  const day = dayKey(new Date(), timezone);
  const key = { scope: opts.scope, targetId: opts.targetId, day };
  const cached = await Recommendation.findOne({ ...key, institutionId: opts.institutionId }).lean();
  if (cached) return { text: cached.text, source: cached.source as 'ai' | 'fallback', day };

  const facts = await opts.facts();
  const prompt = opts.scope === 'student' ? buildStudentPrompt(facts as StudentFacts) : buildClassPrompt(facts as ClassFacts);
  const fallback = opts.scope === 'student' ? fallbackStudent(facts as StudentFacts) : fallbackClass(facts as ClassFacts);
  let text = fallback;
  let source: 'ai' | 'fallback' = 'fallback';
  const gen = generator();
  if (gen.configured) {
    const since = new Date(Date.now() - 86_400_000);
    const used = await AIUsageLog.countDocuments({ institutionId: opts.institutionId, feature: 'recommendation', cacheHit: false, createdAt: { $gte: since } });
    if (used < R.dailyAiCallsPerInstitution) {
      const started = Date.now();
      try {
        const res = await gen.advise(prompt);
        text = res.text.replace(/\s+/g, ' ').trim().slice(0, R.maxChars);
        source = 'ai';
        const settings = await getSettings();
        await AIUsageLog.create({ institutionId: opts.institutionId, userId: opts.userId, feature: 'recommendation', model: res.model, cacheHit: false, status: 'success', inputTokens: res.inputTokens, outputTokens: res.outputTokens, estimatedCostUsd: estimateCost(settings, res.model, res.inputTokens, res.outputTokens), durationMs: Date.now() - started });
      } catch (err) {
        logger.warn({ errCode: (err as { code?: string }).code }, 'Recommendation AI call failed; using fallback');
        await AIUsageLog.create({ institutionId: opts.institutionId, userId: opts.userId, feature: 'recommendation', model: gen.model, cacheHit: false, status: 'failed', durationMs: Date.now() - started, errorCode: (err as { code?: string }).code ?? 'ERROR' }).catch(() => undefined);
      }
    }
  }
  try {
    await Recommendation.create({ ...key, institutionId: opts.institutionId, text, source });
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    const won = await Recommendation.findOne(key).lean(); // a concurrent request cached first
    if (won) return { text: won.text, source: won.source as 'ai' | 'fallback', day };
  }
  return { text, source, day };
}
