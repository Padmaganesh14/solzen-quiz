import { z } from 'zod';
import { OPTION_IDS } from './quiz';
import { objectIdSchema } from './users';

/**
 * Gamification (SOLZEN XP). XP measures effort and consistency, never ability: nothing here
 * feeds grades, attempt results, topic strengths or academic reports.
 */

export const XP_REASONS = [
  'quiz_correct',
  'quiz_completion',
  'quiz_perfect',
  'daily_problem_correct',
  'daily_problem_attempt',
  'mission_complete',
  'practice_correct',
  'practice_completion',
] as const;
export type XpReason = (typeof XP_REASONS)[number];

export const XP_SOURCE_TYPES = ['attempt', 'daily_problem', 'mission', 'practice'] as const;
export type XpSourceType = (typeof XP_SOURCE_TYPES)[number];

export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

/** True for any IANA time zone the runtime knows (e.g. "Asia/Kolkata", "Europe/London"). */
export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const timezoneSchema = z.string().trim().min(1).max(64).refine(isValidTimezone, 'Unknown time zone');

/** A calendar day in the institution's time zone, `YYYY-MM-DD`. */
export const dayKeySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD');

/* --------------------------------- Requests -------------------------------- */

export const gamificationSettingsSchema = z
  .object({
    gamificationEnabled: z.boolean().optional(),
    timezone: timezoneSchema.optional(),
  })
  .refine((v) => v.gamificationEnabled !== undefined || v.timezone !== undefined, 'Nothing to update');
export type GamificationSettingsInput = z.infer<typeof gamificationSettingsSchema>;

export const dailyProblemAnswerSchema = z.object({
  dailyProblemId: objectIdSchema,
  selectedOptionId: z.enum(OPTION_IDS),
});
export type DailyProblemAnswerInput = z.infer<typeof dailyProblemAnswerSchema>;

export const dailyProblemDateQuerySchema = z.object({ date: dayKeySchema.optional() });

export const dailyProblemOverrideSchema = z.object({
  quizVersionId: objectIdSchema,
  qid: z.string().trim().min(1).max(64),
});
export type DailyProblemOverrideInput = z.infer<typeof dailyProblemOverrideSchema>;

export const xpHistoryQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

/* --------------------------------- Responses ------------------------------- */

export const levelProgressSchema = z.object({
  level: z.number().int(),
  xpTotal: z.number(),
  /** Cumulative XP at which the current level started. */
  levelStartXp: z.number(),
  /** Cumulative XP at which the next level starts. */
  nextLevelXp: z.number(),
  /** XP earned inside the current level ("1,240" in "1,240 / 1,800"). */
  xpIntoLevel: z.number(),
  /** XP the current level spans ("1,800" in "1,240 / 1,800"). */
  xpForNextLevel: z.number(),
});
export type LevelProgress = z.infer<typeof levelProgressSchema>;

export const streakViewSchema = z.object({
  current: z.number().int(),
  best: z.number().int(),
  activeToday: z.boolean(),
  /** Streak survives today only if the student is active (or a freeze covers the gap). */
  atRisk: z.boolean(),
  freezesAvailable: z.number().int(),
  weeklyStreak: z.number().int(),
});
export type StreakView = z.infer<typeof streakViewSchema>;

export const badgeViewSchema = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string(),
  icon: z.string(),
  earned: z.boolean(),
  earnedAt: z.string().nullable().optional(),
  progress: z.number(),
  target: z.number(),
});
export type BadgeView = z.infer<typeof badgeViewSchema>;

export const missionViewSchema = z.object({
  id: z.string(),
  templateKey: z.string(),
  title: z.string(),
  description: z.string(),
  target: z.number(),
  progress: z.number(),
  xpReward: z.number(),
  completedAt: z.string().nullable(),
});
export type MissionView = z.infer<typeof missionViewSchema>;

export const rewardsSchema = z.object({
  xpGained: z.number(),
  /** True when the daily XP cap trimmed this award. */
  capped: z.boolean(),
  levelUp: z.object({ from: z.number(), to: z.number() }).optional(),
  newBadges: z.array(z.object({ key: z.string(), name: z.string(), description: z.string(), icon: z.string() })),
  missionsCompleted: z.array(z.object({ key: z.string(), title: z.string(), xp: z.number() })),
  streak: z.object({ current: z.number(), best: z.number(), extended: z.boolean(), freezeUsed: z.boolean() }),
});
export type Rewards = z.infer<typeof rewardsSchema>;

export const dailyProblemViewSchema = z.object({
  id: z.string().nullable(),
  classId: z.string(),
  className: z.string(),
  day: z.string(),
  /** False when no published question qualifies: show the friendly empty state. */
  available: z.boolean(),
  subjectName: z.string().optional(),
  topic: z.string().optional(),
  difficulty: z.string().optional(),
  question: z.string().optional(),
  options: z.array(z.object({ id: z.string(), text: z.string() })).optional(),
  answered: z.boolean(),
  /** Only present after the student has answered. */
  result: z
    .object({ selectedOptionId: z.string(), isCorrect: z.boolean(), correctOptionId: z.string(), explanation: z.string(), /** XP actually awarded for this answer. */ xpEarned: z.number().optional() })
    .optional(),
});
export type DailyProblemView = z.infer<typeof dailyProblemViewSchema>;

export const gamificationSummarySchema = z.object({
  enabled: z.boolean(),
  today: z.string(),
  timezone: z.string(),
  level: levelProgressSchema,
  streak: streakViewSchema,
  personalBests: z.object({
    bestScorePct: z.number().nullable(),
    fastestPerfectSeconds: z.number().nullable(),
    mostXpInADay: z.number(),
  }),
  xpToday: z.number(),
  dailyCap: z.number(),
  /** One per student per day; rotates across the student's classes. Null when not in a class. */
  dailyProblem: dailyProblemViewSchema.nullable(),
  missions: z.array(missionViewSchema),
  latestBadges: z.array(badgeViewSchema),
  badgeCounts: z.object({ earned: z.number(), total: z.number() }),
  /** XP earned on each of the last seven days (oldest first, ending today), from the XP ledger. */
  weekXp: z.array(z.object({ day: z.string(), xp: z.number() })).optional(),
});
export type GamificationSummary = z.infer<typeof gamificationSummarySchema>;

export const xpHistoryItemSchema = z.object({
  id: z.string(),
  amount: z.number(),
  reason: z.enum(XP_REASONS),
  sourceType: z.enum(XP_SOURCE_TYPES),
  label: z.string(),
  day: z.string(),
  createdAt: z.string(),
});
export type XpHistoryItem = z.infer<typeof xpHistoryItemSchema>;

export const engagementRowSchema = z.object({
  studentId: z.string(),
  fullName: z.string(),
  activeDays7: z.number(),
  activeDays30: z.number(),
  currentStreak: z.number(),
  bestStreak: z.number(),
  weeklyStreak: z.number(),
  weeklyXp: z.number(),
  level: z.number(),
  lastActiveDay: z.string().nullable(),
});
export type EngagementRow = z.infer<typeof engagementRowSchema>;

export const XP_REASON_LABELS: Record<XpReason, string> = {
  quiz_correct: 'Correct answers',
  quiz_completion: 'Quiz completed',
  quiz_perfect: 'Perfect score',
  daily_problem_correct: 'Problem of the Day: correct',
  daily_problem_attempt: 'Problem of the Day: attempted',
  mission_complete: 'Mission completed',
  practice_correct: 'Practice: correct answers',
  practice_completion: 'Practice set completed',
};
