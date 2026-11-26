import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { DIFFICULTIES, OPTION_IDS, XP_REASONS, XP_SOURCE_TYPES } from '@portal/shared';

/*
 * SOLZEN XP: effort and consistency only. These collections are written exclusively by
 * services/gamification and are never read by grading, progress or academic reports.
 */

const day = { type: String, match: /^\d{4}-\d{2}-\d{2}$/ };

/** One row per student. `xpTotal` always equals the sum of the student's XpEvent amounts. */
const studentStatsSchema = new Schema(
  {
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    xpTotal: { type: Number, default: 0 },
    level: { type: Number, default: 1 },
    currentStreak: { type: Number, default: 0 },
    bestStreak: { type: Number, default: 0 },
    /** YYYY-MM-DD in the institution's time zone. */
    lastActiveDay: { ...day, default: null },
    streakFreezes: { type: Number, default: 1, min: 0, max: 1 },
    freezeWeek: { ...day, default: null },
    weeklyStreak: { type: Number, default: 0 },
    bestWeeklyStreak: { type: Number, default: 0 },
    activeWeek: { ...day, default: null },
    weekActiveDays: { type: Number, default: 0 },
    lastQualifiedWeek: { ...day, default: null },
    dailyProblemStreak: { type: Number, default: 0 },
    bestDailyProblemStreak: { type: Number, default: 0 },
    lastDailyProblemDay: { ...day, default: null },
    counters: {
      quizzesCompleted: { type: Number, default: 0 },
      perfectScores: { type: Number, default: 0 },
      dailyProblemsAnswered: { type: Number, default: 0 },
      dailyProblemsCorrect: { type: Number, default: 0 },
      missionsCompleted: { type: Number, default: 0 },
      comebacks: { type: Number, default: 0 },
    },
    /** Quizzes completed per topic (effort count, not accuracy). */
    topicQuizCounts: { type: [new Schema({ topic: String, count: Number }, { _id: false })], default: [] },
    personalBests: {
      bestScorePct: { type: Number, default: null },
      fastestPerfectSeconds: { type: Number, default: null },
      mostXpInADay: { type: Number, default: 0 },
    },
    /** Bumped by every award; makes concurrent awards for one student conflict and retry. */
    rev: { type: Number, default: 0 },
  },
  { timestamps: true },
);
studentStatsSchema.index({ institutionId: 1, studentId: 1 });
export type StudentStatsDoc = InferSchemaType<typeof studentStatsSchema> & { _id: Types.ObjectId };
export const StudentStats = model('StudentStats', studentStatsSchema);

/** Append-only XP ledger. The unique index makes every award idempotent. */
const xpEventSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    amount: { type: Number, required: true, min: 0 },
    reason: { type: String, enum: XP_REASONS, required: true },
    sourceType: { type: String, enum: XP_SOURCE_TYPES, required: true },
    sourceId: { type: Schema.Types.ObjectId, required: true },
    day: { ...day, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
xpEventSchema.index({ studentId: 1, sourceType: 1, sourceId: 1, reason: 1 }, { unique: true });
xpEventSchema.index({ institutionId: 1, studentId: 1, createdAt: -1 });
xpEventSchema.index({ studentId: 1, day: 1 });
xpEventSchema.index({ institutionId: 1, day: 1 });
export const XpEvent = model('XpEvent', xpEventSchema);

/**
 * One row per processed source (graded attempt or Problem-of-the-Day answer). Marks the source as
 * rewarded, so re-running the hooks returns the stored rewards instead of awarding again, and
 * records activity days for streaks and the teacher engagement view.
 */
const gamificationActivitySchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    sourceType: { type: String, enum: ['attempt', 'daily_problem', 'practice'], required: true },
    sourceId: { type: Schema.Types.ObjectId, required: true },
    day: { ...day, required: true },
    quizVersionId: { type: Schema.Types.ObjectId, ref: 'QuizVersion', default: null },
    /** First graded attempt of this quiz version today: the only one that earns quiz XP. */
    xpEligible: { type: Boolean, default: false },
    /** Gamification was disabled for the institution when this source was graded. */
    skipped: { type: Boolean, default: false },
    rewards: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
gamificationActivitySchema.index({ studentId: 1, sourceType: 1, sourceId: 1 }, { unique: true });
gamificationActivitySchema.index({ studentId: 1, quizVersionId: 1, day: 1 });
gamificationActivitySchema.index({ institutionId: 1, studentId: 1, day: 1 });
export const GamificationActivity = model('GamificationActivity', gamificationActivitySchema);

/** Badges a student has earned. Definitions live in code (services/gamification/badges.ts). */
const studentBadgeSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    badgeKey: { type: String, required: true },
    earnedAt: { type: Date, default: () => new Date() },
  },
  { timestamps: false },
);
studentBadgeSchema.index({ studentId: 1, badgeKey: 1 }, { unique: true });
studentBadgeSchema.index({ institutionId: 1, studentId: 1, earnedAt: -1 });
export const StudentBadge = model('StudentBadge', studentBadgeSchema);

// `misconceptionTag` labels what a wrong option represents. Teacher-facing only; never sent to students.
const optionSchema = new Schema({ id: { type: String, enum: OPTION_IDS, required: true }, text: { type: String, required: true }, misconceptionTag: { type: String, maxlength: 80 } }, { _id: false });

/**
 * One question per class per day. The question is snapshotted from an immutable QuizVersion so the
 * answer key can never change after students answer.
 */
const dailyProblemSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    classId: { type: Schema.Types.ObjectId, ref: 'Class', required: true },
    day: { ...day, required: true },
    quizVersionId: { type: Schema.Types.ObjectId, ref: 'QuizVersion', required: true },
    /** Question id inside the version (`QuizVersion.questions[].qid`). */
    qid: { type: String, required: true },
    questionHash: { type: String, required: true },
    /** "auto", or the id of the teacher who chose the question. */
    pickedBy: { type: String, required: true },
    subjectName: String,
    question: { type: String, required: true },
    options: { type: [optionSchema], required: true },
    correctOptionId: { type: String, enum: OPTION_IDS, required: true },
    explanation: { type: String, required: true },
    topic: String,
    difficulty: { type: String, enum: DIFFICULTIES },
  },
  { timestamps: true },
);
dailyProblemSchema.index({ classId: 1, day: 1 }, { unique: true });
dailyProblemSchema.index({ institutionId: 1, classId: 1, day: -1 });
export type DailyProblemDoc = InferSchemaType<typeof dailyProblemSchema> & { _id: Types.ObjectId };
export const DailyProblem = model('DailyProblem', dailyProblemSchema);

const dailyProblemResponseSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    dailyProblemId: { type: Schema.Types.ObjectId, ref: 'DailyProblem', required: true },
    classId: { type: Schema.Types.ObjectId, ref: 'Class', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    day: { ...day, required: true },
    selectedOptionId: { type: String, enum: OPTION_IDS, required: true },
    isCorrect: { type: Boolean, required: true },
    answeredAt: { type: Date, default: () => new Date() },
  },
  { timestamps: false },
);
dailyProblemResponseSchema.index({ studentId: 1, dailyProblemId: 1 }, { unique: true });
dailyProblemResponseSchema.index({ institutionId: 1, dailyProblemId: 1 });
export type DailyProblemResponseDoc = InferSchemaType<typeof dailyProblemResponseSchema> & { _id: Types.ObjectId };
export const DailyProblemResponse = model('DailyProblemResponse', dailyProblemResponseSchema);

/** Weekly missions. Templates live in code; three are chosen per student per ISO week. */
const studentMissionSchema = new Schema(
  {
    institutionId: { type: Schema.Types.ObjectId, ref: 'Institution', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    /** Monday (YYYY-MM-DD) of the ISO week. */
    weekStart: { ...day, required: true },
    templateKey: { type: String, required: true },
    /** 0..perWeek-1; a second unique index so concurrent generation can never create extra missions. */
    slot: { type: Number, required: true },
    target: { type: Number, required: true },
    progress: { type: Number, default: 0 },
    params: { topic: String },
    xpReward: { type: Number, required: true },
    completedAt: { type: Date, default: null },
    xpAwarded: { type: Number, default: 0 },
  },
  { timestamps: true },
);
studentMissionSchema.index({ studentId: 1, weekStart: 1, templateKey: 1 }, { unique: true });
studentMissionSchema.index({ studentId: 1, weekStart: 1, slot: 1 }, { unique: true });
export type StudentMissionDoc = InferSchemaType<typeof studentMissionSchema> & { _id: Types.ObjectId };
export const StudentMission = model('StudentMission', studentMissionSchema);
