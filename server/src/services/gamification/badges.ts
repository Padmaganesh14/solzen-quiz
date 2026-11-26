/**
 * Badge definitions. Each rule reads the student's effort counters (never scores as ability
 * judgements) and returns progress toward a target; a badge is earned when progress >= target.
 * `icon` names a lucide-react icon the client renders.
 */

export interface BadgeFacts {
  level: number;
  bestStreak: number;
  bestWeeklyStreak: number;
  bestDailyProblemStreak: number;
  quizzesCompleted: number;
  perfectScores: number;
  dailyProblemsCorrect: number;
  missionsCompleted: number;
  comebacks: number;
  maxTopicQuizzes: number;
}

export interface BadgeDefinition {
  key: string;
  name: string;
  description: string;
  icon: string;
  target: number;
  progress: (f: BadgeFacts) => number;
}

const def = (key: string, name: string, description: string, icon: string, target: number, progress: (f: BadgeFacts) => number): BadgeDefinition => ({ key, name, description, icon, target, progress });

export const BADGES: BadgeDefinition[] = [
  def('first_quiz', 'First steps', 'Complete your first quiz.', 'Footprints', 1, (f) => f.quizzesCompleted),
  def('first_perfect', 'Perfect score', 'Get every question right in a quiz.', 'Star', 1, (f) => f.perfectScores),
  def('streak_3', 'Warming up', 'Keep a 3-day streak.', 'Flame', 3, (f) => f.bestStreak),
  def('streak_7', 'On fire', 'Keep a 7-day streak.', 'Flame', 7, (f) => f.bestStreak),
  def('streak_30', 'Unstoppable', 'Keep a 30-day streak.', 'Zap', 30, (f) => f.bestStreak),
  def('quizzes_10', 'Quiz explorer', 'Complete 10 quizzes.', 'Compass', 10, (f) => f.quizzesCompleted),
  def('quizzes_50', 'Quiz champion', 'Complete 50 quizzes.', 'Trophy', 50, (f) => f.quizzesCompleted),
  def('topic_5', 'Topic deep-dive', 'Complete 5 quizzes in the same topic.', 'Layers', 5, (f) => f.maxTopicQuizzes),
  def('level_5', 'Level 5', 'Reach level 5.', 'TrendingUp', 5, (f) => f.level),
  def('level_10', 'Level 10', 'Reach level 10.', 'Rocket', 10, (f) => f.level),
  def('daily_first_correct', 'Problem solver', 'Solve a Problem of the Day.', 'Lightbulb', 1, (f) => f.dailyProblemsCorrect),
  def('daily_streak_7', 'Daily devotee', 'Answer the Problem of the Day 7 days in a row.', 'CalendarCheck', 7, (f) => f.bestDailyProblemStreak),
  def('comeback', 'Welcome back', 'Return to practice after a week or more away.', 'RefreshCw', 1, (f) => f.comebacks),
  def('first_mission', 'Mission accomplished', 'Complete your first weekly mission.', 'Target', 1, (f) => f.missionsCompleted),
  def('weekly_3', 'Steady habit', 'Be active 3+ days a week for 3 weeks in a row.', 'CalendarRange', 3, (f) => f.bestWeeklyStreak),
];

export const BADGE_BY_KEY = new Map(BADGES.map((b) => [b.key, b]));

export function badgeProgress(b: BadgeDefinition, f: BadgeFacts) {
  return Math.min(b.target, Math.max(0, b.progress(f)));
}

/** Keys of badges whose rule is satisfied by these facts. */
export function satisfiedBadges(f: BadgeFacts): string[] {
  return BADGES.filter((b) => b.progress(f) >= b.target).map((b) => b.key);
}
