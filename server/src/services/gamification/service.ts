import mongoose, { type ClientSession, type Types } from 'mongoose';
import { XP_REASON_LABELS, type BadgeView, type EngagementRow, type GamificationSummary, type MissionView, type Rewards, type XpReason } from '@portal/shared';
import { GAMIFICATION } from '../../config/gamification';
import { logger } from '../../lib/logger';
import { Enrollment } from '../../models/Academic';
import { PracticeSession } from '../../models/Learning';
import { DailyProblemResponse, GamificationActivity, StudentBadge, StudentMission, StudentStats, XpEvent } from '../../models/Gamification';
import { Institution } from '../../models/Institution';
import { QuizAttempt, QuizVersion, StudentAnswer } from '../../models/Quiz';
import { User } from '../../models/User';
import { notify } from '../notify';
import { studentProgress } from '../progress';
import { BADGES, BADGE_BY_KEY, badgeProgress, satisfiedBadges, type BadgeFacts } from './badges';
import { studentDailyProblem } from './dailyProblem';
import { levelFor, levelProgress } from './levels';
import { chooseMissions, missionText, TEMPLATE_BY_KEY, type MissionEvent } from './missions';
import { applyActiveDay, applyConsecutive, emptyStreak, streakView, type StreakState } from './streak';
import { addDays, dayKey, weekStart } from './time';

type Id = Types.ObjectId;
const X = GAMIFICATION.xp;
/** Reasons that count toward the daily cap. Mission rewards are exempt. */
const CAPPED_REASONS: XpReason[] = ['quiz_correct', 'quiz_completion', 'quiz_perfect', 'daily_problem_correct', 'daily_problem_attempt', 'practice_correct', 'practice_completion'];

/* ------------------------------- Institution -------------------------------- */

export async function institutionGamification(institutionId: Id) {
  const inst = await Institution.findById(institutionId).select('timezone settings').lean();
  return {
    enabled: inst?.settings?.gamificationEnabled !== false,
    timezone: inst?.timezone || GAMIFICATION.defaultTimezone,
  };
}

export const todayFor = (timezone: string, now = new Date()) => dayKey(now, timezone);

/* ---------------------------------- Stats ----------------------------------- */

type StatsLean = NonNullable<Awaited<ReturnType<typeof loadStats>>>;
const loadStats = (studentId: Id, session?: ClientSession) => StudentStats.findOne({ studentId }).session(session ?? null).lean();

async function ensureStats(studentId: Id, institutionId: Id) {
  try {
    await StudentStats.updateOne({ studentId }, { $setOnInsert: { studentId, institutionId } }, { upsert: true });
  } catch (err) {
    if ((err as { code?: number }).code !== 11000) throw err; // concurrent first award: row exists now
  }
}

const streakOf = (s: Partial<StatsLean> | null): StreakState => ({
  ...emptyStreak(),
  ...(s
    ? {
        currentStreak: s.currentStreak ?? 0,
        bestStreak: s.bestStreak ?? 0,
        lastActiveDay: s.lastActiveDay ?? null,
        streakFreezes: s.streakFreezes ?? GAMIFICATION.streak.maxFreezes,
        freezeWeek: s.freezeWeek ?? null,
        weeklyStreak: s.weeklyStreak ?? 0,
        bestWeeklyStreak: s.bestWeeklyStreak ?? 0,
        activeWeek: s.activeWeek ?? null,
        weekActiveDays: s.weekActiveDays ?? 0,
        lastQualifiedWeek: s.lastQualifiedWeek ?? null,
      }
    : {}),
});

type Counters = { quizzesCompleted: number; perfectScores: number; dailyProblemsAnswered: number; dailyProblemsCorrect: number; missionsCompleted: number; comebacks: number };
const countersOf = (s: Partial<StatsLean> | null): Counters => ({
  quizzesCompleted: s?.counters?.quizzesCompleted ?? 0,
  perfectScores: s?.counters?.perfectScores ?? 0,
  dailyProblemsAnswered: s?.counters?.dailyProblemsAnswered ?? 0,
  dailyProblemsCorrect: s?.counters?.dailyProblemsCorrect ?? 0,
  missionsCompleted: s?.counters?.missionsCompleted ?? 0,
  comebacks: s?.counters?.comebacks ?? 0,
});

function factsOf(s: Partial<StatsLean> | null): BadgeFacts {
  const c = countersOf(s);
  return {
    level: levelFor(s?.xpTotal ?? 0),
    bestStreak: s?.bestStreak ?? 0,
    bestWeeklyStreak: s?.bestWeeklyStreak ?? 0,
    bestDailyProblemStreak: s?.bestDailyProblemStreak ?? 0,
    quizzesCompleted: c.quizzesCompleted,
    perfectScores: c.perfectScores,
    dailyProblemsCorrect: c.dailyProblemsCorrect,
    missionsCompleted: c.missionsCompleted,
    comebacks: c.comebacks,
    maxTopicQuizzes: Math.max(0, ...(s?.topicQuizCounts ?? []).map((t) => t.count ?? 0)),
  };
}

/* --------------------------------- Missions --------------------------------- */

function isDupError(err: unknown) {
  const e = err as { code?: number; writeErrors?: Array<{ code?: number; err?: { code?: number } }> };
  return e.code === 11000 || Boolean(e.writeErrors?.length && e.writeErrors.every((w) => (w.code ?? w.err?.code) === 11000));
}

/** Creates this week's missions on first need. Deterministic per (student, week); race-safe via unique indexes. */
export async function ensureMissions(institutionId: Id, studentId: Id, week: string) {
  const existing = await StudentMission.countDocuments({ studentId, weekStart: week });
  if (existing >= GAMIFICATION.missions.perWeek) return;
  // Weak topic from the existing topic strengths (read-only; XP never writes academic data).
  const weak = (await studentProgress(institutionId, studentId)).revisionTopics[0] ?? null;
  const chosen = chooseMissions(studentId.toString(), week, weak);
  try {
    await StudentMission.insertMany(chosen.map((m) => ({ ...m, institutionId, studentId, weekStart: week })), { ordered: false });
  } catch (err) {
    if (!isDupError(err)) throw err;
  }
}

function missionView(m: { _id: Id; templateKey: string; target: number; progress: number; xpReward: number; completedAt?: Date | null; params?: { topic?: string | null } | null }): MissionView {
  const text = missionText(m.templateKey, m.target, m.params ?? undefined);
  return { id: m._id.toString(), templateKey: m.templateKey, ...text, target: m.target, progress: Math.min(m.progress, m.target), xpReward: m.xpReward, completedAt: m.completedAt ? m.completedAt.toISOString() : null };
}

/* ---------------------------------- Awards ---------------------------------- */

interface AttemptSource {
  kind: 'attempt';
  correctXp: number;
  answered: number;
  correctCount: number;
  questionCount: number;
  percentage: number;
  durationSeconds: number;
  topics: string[];
  quizVersionId: Id;
}
interface DailySource {
  kind: 'daily_problem';
  correct: boolean;
}
interface PracticeSource {
  kind: 'practice';
  correctXp: number;
  answered: number;
}
interface Source {
  institutionId: Id;
  studentId: Id;
  sourceType: 'attempt' | 'daily_problem' | 'practice';
  sourceId: Id;
  at: Date;
  detail: AttemptSource | DailySource | PracticeSource;
}

interface Line {
  reason: XpReason;
  amount: number;
  sourceType: 'attempt' | 'daily_problem' | 'mission' | 'practice';
  sourceId: Id;
}

const emptyRewards = (s: StreakState): Rewards => ({ xpGained: 0, capped: false, newBadges: [], missionsCompleted: [], streak: { current: s.currentStreak, best: s.bestStreak, extended: false, freezeUsed: false } });

/**
 * Applies one graded source to the student's XP, streaks, counters, missions and badges in a
 * single transaction. Re-running for the same source returns the stored rewards and awards
 * nothing: the GamificationActivity marker and the XpEvent / StudentBadge unique indexes guard it.
 * Every award bumps the StudentStats row first, so concurrent awards for one student conflict
 * and the transaction retries with fresh state (daily cap and eligibility stay correct).
 */
async function processSource(src: Source): Promise<Rewards | null> {
  const key = { studentId: src.studentId, sourceType: src.sourceType, sourceId: src.sourceId };
  const done = await GamificationActivity.findOne(key).lean();
  if (done) return done.skipped ? null : (done.rewards as Rewards);

  const cfg = await institutionGamification(src.institutionId);
  const day = dayKey(src.at, cfg.timezone);
  const quizVersionId = src.detail.kind === 'attempt' ? src.detail.quizVersionId : null;
  if (!cfg.enabled) {
    // Recorded as skipped so re-enabling later never back-fills rewards for this source.
    try {
      await GamificationActivity.create({ ...key, institutionId: src.institutionId, day, quizVersionId, skipped: true });
    } catch (err) {
      if (!isDupError(err)) throw err;
    }
    return null;
  }

  await ensureStats(src.studentId, src.institutionId);
  await ensureMissions(src.institutionId, src.studentId, weekStart(day));

  let rewards: Rewards | null = null;
  let levelUp: Rewards['levelUp'];
  await mongoose.connection.transaction(async (session) => {
    rewards = null;
    levelUp = undefined;
    // Write first: serialises concurrent awards for this student.
    const stats = await StudentStats.findOneAndUpdate({ studentId: src.studentId }, { $inc: { rev: 1 } }, { returnDocument: 'after', session }).lean();
    if (!stats) throw new Error('StudentStats row missing');
    const already = await GamificationActivity.findOne(key).session(session).lean();
    if (already) {
      rewards = already.skipped ? null : (already.rewards as Rewards);
      return;
    }

    const d = src.detail;
    const xpEligible =
      d.kind === 'attempt'
        ? !(await GamificationActivity.exists({ studentId: src.studentId, sourceType: 'attempt', quizVersionId: d.quizVersionId, day, xpEligible: true }).session(session))
        : true;

    // 1. XP lines for the source itself.
    const own: Line[] = [];
    const base = { sourceType: src.sourceType, sourceId: src.sourceId } as const;
    if (d.kind === 'attempt' && xpEligible) {
      if (d.correctXp > 0) own.push({ ...base, reason: 'quiz_correct', amount: d.correctXp });
      if (d.answered > 0) own.push({ ...base, reason: 'quiz_completion', amount: X.completion });
      if (d.questionCount > 0 && d.correctCount === d.questionCount) own.push({ ...base, reason: 'quiz_perfect', amount: X.perfect });
    } else if (d.kind === 'daily_problem') {
      own.push({ ...base, reason: d.correct ? 'daily_problem_correct' : 'daily_problem_attempt', amount: d.correct ? X.dailyProblemCorrect : X.dailyProblemAttempt });
    } else if (d.kind === 'practice') {
      if (d.correctXp > 0) own.push({ ...base, reason: 'practice_correct', amount: d.correctXp });
      if (d.answered > 0) own.push({ ...base, reason: 'practice_completion', amount: X.practiceCompletion });
    }

    // 2. Daily cap (institution day).
    const todayTotals = await XpEvent.aggregate<{ _id: boolean; total: number }>([
      { $match: { studentId: src.studentId, day } },
      { $group: { _id: { $in: ['$reason', CAPPED_REASONS] }, total: { $sum: '$amount' } } },
    ]).session(session);
    const cappedToday = todayTotals.find((t) => t._id === true)?.total ?? 0;
    const uncappedToday = todayTotals.find((t) => t._id === false)?.total ?? 0;
    let remaining = Math.max(0, X.dailyCap - cappedToday);
    let capped = false;
    const lines: Line[] = [];
    for (const l of own) {
      const amount = Math.min(l.amount, remaining);
      if (amount < l.amount) capped = true;
      remaining -= amount;
      if (amount > 0) lines.push({ ...l, amount });
    }

    // 3. Streaks and counters.
    const streak = applyActiveDay(streakOf(stats), day);
    const counters = countersOf(stats);
    if (streak.comeback) counters.comebacks += 1;
    const topicCounts = new Map((stats.topicQuizCounts ?? []).map((t) => [t.topic ?? '', t.count ?? 0]));
    const bests = { bestScorePct: stats.personalBests?.bestScorePct ?? null, fastestPerfectSeconds: stats.personalBests?.fastestPerfectSeconds ?? null, mostXpInADay: stats.personalBests?.mostXpInADay ?? 0 };
    let daily = { count: stats.dailyProblemStreak ?? 0, lastDay: stats.lastDailyProblemDay ?? null };
    let bestDaily = stats.bestDailyProblemStreak ?? 0;
    let event: MissionEvent;
    if (d.kind === 'attempt') {
      const perfect = d.questionCount > 0 && d.correctCount === d.questionCount;
      if (xpEligible) {
        counters.quizzesCompleted += 1;
        if (perfect) counters.perfectScores += 1;
        for (const t of new Set(d.topics)) topicCounts.set(t, (topicCounts.get(t) ?? 0) + 1);
      }
      bests.bestScorePct = Math.max(bests.bestScorePct ?? 0, Math.round(d.percentage * 10) / 10);
      if (perfect && d.durationSeconds > 0) bests.fastestPerfectSeconds = Math.min(bests.fastestPerfectSeconds ?? Infinity, d.durationSeconds);
      event = { kind: 'attempt', xpEligible, correctCount: d.correctCount, percentage: d.percentage, perfect, topics: d.topics, newDay: streak.newDay, currentStreak: streak.state.currentStreak };
    } else if (d.kind === 'practice') {
      event = { kind: 'practice', newDay: streak.newDay, currentStreak: streak.state.currentStreak };
    } else {
      counters.dailyProblemsAnswered += 1;
      if (d.correct) counters.dailyProblemsCorrect += 1;
      daily = applyConsecutive(daily, day);
      bestDaily = Math.max(bestDaily, daily.count);
      event = { kind: 'daily_problem', correct: d.correct, newDay: streak.newDay, currentStreak: streak.state.currentStreak };
    }

    // 4. Missions for the event's ISO week.
    const missionsCompleted: Rewards['missionsCompleted'] = [];
    const missions = await StudentMission.find({ studentId: src.studentId, weekStart: weekStart(day), completedAt: null }).session(session);
    for (const m of missions) {
      const t = TEMPLATE_BY_KEY.get(m.templateKey as never);
      if (!t) continue;
      const params = { topic: m.params?.topic ?? undefined };
      const next = Math.min(m.target, t.apply(m.progress, event, params));
      if (next === m.progress) continue;
      m.progress = next;
      if (next >= m.target) {
        m.completedAt = new Date();
        m.xpAwarded = m.xpReward;
        counters.missionsCompleted += 1;
        lines.push({ reason: 'mission_complete', amount: m.xpReward, sourceType: 'mission', sourceId: m._id });
        missionsCompleted.push({ key: m.templateKey, title: missionText(m.templateKey, m.target, params).title, xp: m.xpReward });
      }
      await m.save({ session });
    }

    // 5. Ledger (unique index = idempotency backstop) and totals.
    const gained = lines.reduce((s, l) => s + l.amount, 0);
    if (lines.length) {
      await XpEvent.insertMany(lines.map((l) => ({ ...l, institutionId: src.institutionId, studentId: src.studentId, day })), { session });
    }
    const xpTotal = (stats.xpTotal ?? 0) + gained;
    const fromLevel = levelFor(stats.xpTotal ?? 0);
    const level = levelFor(xpTotal);
    if (level > fromLevel) levelUp = { from: fromLevel, to: level };
    bests.mostXpInADay = Math.max(bests.mostXpInADay, cappedToday + uncappedToday + gained);

    const nextStats = {
      ...streak.state,
      xpTotal,
      level,
      counters,
      topicQuizCounts: [...topicCounts.entries()].map(([topic, count]) => ({ topic, count })),
      personalBests: bests,
      dailyProblemStreak: daily.count,
      lastDailyProblemDay: daily.lastDay,
      bestDailyProblemStreak: bestDaily,
    };

    // 6. Badges.
    const have = new Set((await StudentBadge.find({ studentId: src.studentId }).select('badgeKey').session(session).lean()).map((b) => b.badgeKey));
    const fresh = satisfiedBadges(factsOf(nextStats as unknown as StatsLean)).filter((k) => !have.has(k));
    if (fresh.length) {
      await StudentBadge.insertMany(fresh.map((badgeKey) => ({ institutionId: src.institutionId, studentId: src.studentId, badgeKey })), { session });
    }

    await StudentStats.updateOne({ studentId: src.studentId }, { $set: nextStats }, { session });

    rewards = {
      xpGained: gained,
      capped,
      ...(levelUp ? { levelUp } : {}),
      newBadges: fresh.map((k) => {
        const b = BADGE_BY_KEY.get(k)!;
        return { key: b.key, name: b.name, description: b.description, icon: b.icon };
      }),
      missionsCompleted,
      streak: { current: streak.state.currentStreak, best: streak.state.bestStreak, extended: streak.newDay, freezeUsed: streak.freezeUsed },
    };
    await GamificationActivity.create([{ ...key, institutionId: src.institutionId, day, quizVersionId, xpEligible: d.kind === 'attempt' ? xpEligible : false, rewards }], { session });
  });

  const r = rewards as Rewards | null;
  if (r) {
    const n = { institutionId: src.institutionId, link: '/student/achievements' };
    for (const b of r.newBadges) await notify([src.studentId], { ...n, type: 'badge_earned', title: `Badge earned: ${b.name}`, body: b.description });
    if (r.levelUp) await notify([src.studentId], { ...n, type: 'level_up', title: `You reached level ${r.levelUp.to}`, body: 'Keep practising to reach the next level.' });
  }
  return r;
}

async function awardAttempt(attemptId: Id) {
  const attempt = await QuizAttempt.findById(attemptId).lean();
  if (!attempt || attempt.status !== 'submitted') return null;
  const [version, answers] = await Promise.all([QuizVersion.findById(attempt.quizVersionId).select('questions.qid questions.difficulty questions.topic').lean(), StudentAnswer.find({ attemptId }).select('qid isCorrect selectedOptionId').lean()]);
  if (!version) return null;
  const difficulty = new Map(version.questions.map((q) => [q.qid, q.difficulty]));
  const correct = answers.filter((a) => a.isCorrect === true);
  const correctXp = Math.round(correct.reduce((s, a) => s + X.perCorrect * (X.difficultyMultiplier[difficulty.get(a.qid) ?? 'Medium'] ?? 1), 0));
  return processSource({
    institutionId: attempt.institutionId,
    studentId: attempt.studentId,
    sourceType: 'attempt',
    sourceId: attempt._id,
    at: attempt.submittedAt ?? new Date(),
    detail: {
      kind: 'attempt',
      quizVersionId: attempt.quizVersionId,
      correctXp,
      correctCount: correct.length,
      answered: answers.filter((a) => a.selectedOptionId).length,
      questionCount: version.questions.length,
      percentage: attempt.percentage,
      durationSeconds: attempt.submittedAt && attempt.startedAt ? Math.round((attempt.submittedAt.getTime() - attempt.startedAt.getTime()) / 1000) : 0,
      topics: [...new Set(version.questions.map((q) => q.topic))],
    },
  });
}

async function awardPractice(sessionId: Id) {
  const session = await PracticeSession.findById(sessionId).lean();
  if (!session || session.status !== 'completed') return null;
  const answered = session.items.filter((i) => i.answeredAt);
  const correctXp = Math.round(answered.filter((i) => i.isCorrect).reduce((s, i) => s + X.practicePerCorrect * (X.difficultyMultiplier[i.difficulty ?? 'Medium'] ?? 1), 0));
  return processSource({ institutionId: session.institutionId, studentId: session.studentId, sourceType: 'practice', sourceId: session._id, at: session.completedAt ?? new Date(), detail: { kind: 'practice', correctXp, answered: answered.length } });
}

/** Entry point after a practice session completes. Effort XP only; never throws; safe to re-run. */
export async function onPracticeCompleted(session: { _id: Id }): Promise<Rewards | null> {
  try {
    return await awardPractice(session._id);
  } catch (err) {
    logger.error({ err, sessionId: session._id.toString() }, 'Gamification award for practice failed');
    return null;
  }
}

async function awardDailyProblem(responseId: Id) {
  const r = await DailyProblemResponse.findById(responseId).lean();
  if (!r) return null;
  return processSource({ institutionId: r.institutionId, studentId: r.studentId, sourceType: 'daily_problem', sourceId: r._id, at: r.answeredAt, detail: { kind: 'daily_problem', correct: r.isCorrect } });
}

/**
 * Entry point after an attempt is graded (manual submit, timer auto-submit, or expiry). Never throws:
 * a gamification failure must not break grading. Safe to call again for the same attempt.
 */
export async function onAttemptGraded(attempt: { _id: Id }): Promise<Rewards | null> {
  try {
    return await awardAttempt(attempt._id);
  } catch (err) {
    logger.error({ err, attemptId: attempt._id.toString() }, 'Gamification award for attempt failed');
    return null;
  }
}

/** Entry point after a Problem-of-the-Day answer is graded. Never throws; safe to re-run. */
export async function onDailyProblemAnswered(response: { _id: Id }): Promise<Rewards | null> {
  try {
    return await awardDailyProblem(response._id);
  } catch (err) {
    logger.error({ err, responseId: response._id.toString() }, 'Gamification award for daily problem failed');
    return null;
  }
}

/** Re-runs the hooks for recent graded work that has no reward marker (e.g. after a crash). */
export async function catchUp(institutionId: Id, studentId: Id) {
  const since = new Date(Date.now() - GAMIFICATION.catchUpDays * 86_400_000);
  const [attempts, responses] = await Promise.all([
    QuizAttempt.find({ institutionId, studentId, status: 'submitted', submittedAt: { $gte: since } }).select('_id submittedAt').lean(),
    DailyProblemResponse.find({ institutionId, studentId, answeredAt: { $gte: since } }).select('_id answeredAt').lean(),
  ]);
  if (!attempts.length && !responses.length) return;
  const ids = [...attempts.map((a) => a._id), ...responses.map((r) => r._id)];
  const processed = new Set((await GamificationActivity.find({ studentId, sourceId: { $in: ids } }).distinct('sourceId')).map(String));
  const pending = [
    ...attempts.filter((a) => !processed.has(a._id.toString())).map((a) => ({ at: a.submittedAt!, run: () => onAttemptGraded(a) })),
    ...responses.filter((r) => !processed.has(r._id.toString())).map((r) => ({ at: r.answeredAt, run: () => onDailyProblemAnswered(r) })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  for (const p of pending.slice(0, 25)) await p.run();
}

/* ---------------------------------- Reads ----------------------------------- */

async function badgeViews(studentId: Id, stats: Partial<StatsLean> | null): Promise<BadgeView[]> {
  const earned = await StudentBadge.find({ studentId }).lean();
  const at = new Map(earned.map((b) => [b.badgeKey, b.earnedAt]));
  const facts = factsOf(stats);
  return BADGES.map((b) => ({
    key: b.key,
    name: b.name,
    description: b.description,
    icon: b.icon,
    earned: at.has(b.key),
    earnedAt: at.get(b.key)?.toISOString() ?? null,
    progress: at.has(b.key) ? b.target : badgeProgress(b, facts),
    target: b.target,
  }));
}

export async function badgesFor(institutionId: Id, studentId: Id) {
  const stats = await StudentStats.findOne({ studentId, institutionId }).lean();
  return badgeViews(studentId, stats);
}

export async function summaryFor(institutionId: Id, studentId: Id): Promise<GamificationSummary> {
  const cfg = await institutionGamification(institutionId);
  const today = todayFor(cfg.timezone);
  const base = {
    enabled: cfg.enabled,
    today,
    timezone: cfg.timezone,
    dailyCap: X.dailyCap,
  };
  if (!cfg.enabled) {
    return { ...base, level: levelProgress(0), streak: streakView(emptyStreak(), today), personalBests: { bestScorePct: null, fastestPerfectSeconds: null, mostXpInADay: 0 }, xpToday: 0, dailyProblem: null, missions: [], latestBadges: [], badgeCounts: { earned: 0, total: BADGES.length } };
  }
  await catchUp(institutionId, studentId);
  await ensureMissions(institutionId, studentId, weekStart(today));
  const weekFrom = addDays(today, -6);
  const [stats, xpToday, dailyProblem, missions, weekRows] = await Promise.all([
    StudentStats.findOne({ studentId, institutionId }).lean(),
    XpEvent.aggregate<{ total: number }>([{ $match: { studentId, day: today, reason: { $in: CAPPED_REASONS } } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
    studentDailyProblem(institutionId, studentId, today),
    StudentMission.find({ studentId, weekStart: weekStart(today) }).sort({ slot: 1 }).lean(),
    XpEvent.aggregate<{ _id: string; xp: number }>([{ $match: { studentId, day: { $gte: weekFrom, $lte: today } } }, { $group: { _id: '$day', xp: { $sum: '$amount' } } }]),
  ]);
  const byDay = new Map(weekRows.map((r) => [r._id, r.xp]));
  const badges = await badgeViews(studentId, stats);
  const earned = badges.filter((b) => b.earned).sort((a, b) => (b.earnedAt ?? '').localeCompare(a.earnedAt ?? ''));
  return {
    ...base,
    level: levelProgress(stats?.xpTotal ?? 0),
    streak: streakView(streakOf(stats), today),
    personalBests: {
      bestScorePct: stats?.personalBests?.bestScorePct ?? null,
      fastestPerfectSeconds: stats?.personalBests?.fastestPerfectSeconds ?? null,
      mostXpInADay: stats?.personalBests?.mostXpInADay ?? 0,
    },
    xpToday: xpToday[0]?.total ?? 0,
    dailyProblem,
    missions: missions.map(missionView),
    latestBadges: earned.slice(0, 4),
    badgeCounts: { earned: earned.length, total: BADGES.length },
    weekXp: Array.from({ length: 7 }, (_, i) => {
      const day = addDays(weekFrom, i);
      return { day, xp: byDay.get(day) ?? 0 };
    }),
  };
}

export async function xpHistory(institutionId: Id, studentId: Id, page: number, pageSize: number) {
  const filter = { institutionId, studentId };
  const [rows, total] = await Promise.all([
    XpEvent.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * pageSize).limit(pageSize).lean(),
    XpEvent.countDocuments(filter),
  ]);
  const attemptIds = rows.filter((r) => r.sourceType === 'attempt').map((r) => r.sourceId);
  const missionIds = rows.filter((r) => r.sourceType === 'mission').map((r) => r.sourceId);
  const [attempts, missions] = await Promise.all([
    QuizAttempt.find({ _id: { $in: attemptIds }, institutionId, studentId }).select('assignmentId').populate('assignmentId', 'title').lean(),
    StudentMission.find({ _id: { $in: missionIds }, studentId }).lean(),
  ]);
  const label = (r: (typeof rows)[number]) => {
    if (r.sourceType === 'attempt') {
      const a = attempts.find((x) => x._id.equals(r.sourceId));
      const title = (a?.assignmentId as unknown as { title?: string } | undefined)?.title;
      return title ? `${XP_REASON_LABELS[r.reason as XpReason]} · ${title}` : XP_REASON_LABELS[r.reason as XpReason];
    }
    if (r.sourceType === 'mission') {
      const m = missions.find((x) => x._id.equals(r.sourceId));
      return m ? `Mission: ${missionText(m.templateKey, m.target, m.params ?? undefined).title}` : XP_REASON_LABELS.mission_complete;
    }
    return XP_REASON_LABELS[r.reason as XpReason];
  };
  return {
    items: rows.map((r) => ({ id: r._id.toString(), amount: r.amount, reason: r.reason as XpReason, sourceType: r.sourceType as 'attempt', label: label(r), day: r.day, createdAt: (r as unknown as { createdAt: Date }).createdAt.toISOString() })),
    page,
    pageSize,
    total,
  };
}

/** Class engagement (effort and consistency, not performance) for a teacher. Caller authorises the class. */
export async function classEngagement(institutionId: Id, classId: Id): Promise<{ enabled: boolean; today: string; rows: EngagementRow[] }> {
  const cfg = await institutionGamification(institutionId);
  const today = todayFor(cfg.timezone);
  const studentIds = (await Enrollment.find({ institutionId, classId }).distinct('studentId')) as Id[];
  const [students, stats, days, weekly] = await Promise.all([
    User.find({ _id: { $in: studentIds }, institutionId, role: 'student', status: { $ne: 'suspended' } }).select('fullName').sort({ fullName: 1 }).lean(),
    StudentStats.find({ institutionId, studentId: { $in: studentIds } }).lean(),
    GamificationActivity.aggregate<{ _id: { s: Id; d: string } }>([
      { $match: { institutionId, studentId: { $in: studentIds }, day: { $gte: addDays(today, -29) } } },
      { $group: { _id: { s: '$studentId', d: '$day' } } },
    ]),
    XpEvent.aggregate<{ _id: Id; total: number }>([
      { $match: { institutionId, studentId: { $in: studentIds }, day: { $gte: weekStart(today) } } },
      { $group: { _id: '$studentId', total: { $sum: '$amount' } } },
    ]),
  ]);
  const since7 = addDays(today, -6);
  const rows = students.map((s) => {
    const st = stats.find((x) => x.studentId.equals(s._id)) ?? null;
    const mine = days.filter((x) => x._id.s.equals(s._id));
    const view = streakView(streakOf(st), today);
    return {
      studentId: s._id.toString(),
      fullName: s.fullName,
      activeDays7: mine.filter((x) => x._id.d >= since7).length,
      activeDays30: mine.length,
      currentStreak: view.current,
      bestStreak: view.best,
      weeklyStreak: view.weeklyStreak,
      weeklyXp: weekly.find((w) => w._id.equals(s._id))?.total ?? 0,
      level: levelFor(st?.xpTotal ?? 0),
      lastActiveDay: st?.lastActiveDay ?? null,
    };
  });
  return { enabled: cfg.enabled, today, rows };
}
