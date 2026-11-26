/**
 * Every tunable number for SOLZEN XP lives here. XP rewards effort and consistency; it never
 * changes grades, attempt results, topic strengths or academic reports.
 */
export const GAMIFICATION = {
  xp: {
    /** Base XP per correct answer, multiplied by the question's difficulty. */
    perCorrect: 10,
    difficultyMultiplier: { Easy: 1, Medium: 1.5, Hard: 2 } as Record<string, number>,
    /** Awarded once the attempt is graded with at least one answered question. */
    completion: 20,
    perfect: 30,
    /** Cap on quiz + Problem-of-the-Day XP per student per day (institution time zone). Mission rewards are exempt. */
    dailyCap: 500,
    dailyProblemCorrect: 25,
    dailyProblemAttempt: 5,
    /** Self-directed practice (adaptive or revision): effort XP, half the quiz rate. Counts toward the daily cap. */
    practicePerCorrect: 5,
    practiceCompletion: 10,
  },
  /** Level n+1 starts at round(base * n^exponent) cumulative XP; every student starts at level 1. */
  level: { base: 100, exponent: 1.5, max: 200 },
  streak: {
    /** Freezes held at most; refilled at the start of every ISO week. */
    maxFreezes: 1,
    /** Active days in an ISO week for it to count toward the weekly streak. */
    weeklyActiveDays: 3,
    /** "Comeback" badge: active again after at least this many whole days away. */
    comebackDaysAway: 7,
  },
  dailyProblem: {
    /** A question is not reused for the same class within this many days. */
    noRepeatDays: 30,
    /** Upper bound on distinct candidate questions considered per pick. */
    candidateLimit: 5000,
  },
  missions: {
    perWeek: 3,
    /** Templates: target and XP reward. Titles and rules are in services/gamification/missions.ts. */
    templates: {
      complete_quizzes: { target: 3, xp: 60 },
      weak_topic_quizzes: { target: 2, xp: 80 },
      streak_days: { target: 5, xp: 75 },
      daily_problems: { target: 4, xp: 50 },
      high_scores: { target: 2, xp: 70, minPercentage: 80 },
      active_days: { target: 4, xp: 60 },
      correct_answers: { target: 25, xp: 60 },
      perfect_score: { target: 1, xp: 50 },
    },
  },
  /** Attempts graded but not yet rewarded (e.g. after a crash) are picked up for this many days. */
  catchUpDays: 7,
  defaultTimezone: 'Asia/Kolkata',
} as const;

export type MissionTemplateKey = keyof typeof GAMIFICATION.missions.templates;
