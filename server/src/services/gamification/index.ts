/**
 * SOLZEN XP (gamification). The only entry points for awards are `onAttemptGraded` and
 * `onDailyProblemAnswered`; both are idempotent and never throw.
 */
export { onAttemptGraded, onDailyProblemAnswered, onPracticeCompleted, summaryFor, badgesFor, xpHistory, classEngagement, catchUp, institutionGamification, todayFor, ensureMissions } from './service';
export { dailyProblemFor, overrideDailyProblem, candidatePool, studentDailyProblem, studentClasses, todaysClassFor, rotatedClass, studentView, dailyProblemXp } from './dailyProblem';
export { levelFor, levelProgress, xpForLevel } from './levels';
export { applyActiveDay, streakView, emptyStreak } from './streak';
export { BADGES } from './badges';
export { MISSION_TEMPLATES, chooseMissions } from './missions';
export { dayKey, addDays, weekStart, daysBetween, isValidDay, dayIndex } from './time';
