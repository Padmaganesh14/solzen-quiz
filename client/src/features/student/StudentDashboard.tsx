import { LearningProgress, RecentResults } from './dashboard/LearningProgress';
import { Achievements, DailyChallenge, NextSteps } from './dashboard/Motivation';
import { UpcomingQuizzes } from './dashboard/Quizzes';
import { Welcome } from './dashboard/Welcome';

/**
 * Student dashboard. The order is agreed: welcome, quizzes, learning progress (figures, then
 * charts), recent results, achievements, next steps. The daily challenge follows. Each section loads and fails on its own, so one failing endpoint never
 * hides the rest.
 */
export function StudentDashboard() {
  return (
    <div className="min-w-0 space-y-6">
      <Welcome />
      <UpcomingQuizzes />
      <LearningProgress />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:auto-cols-fr xl:grid-flow-col xl:grid-cols-none">
        <RecentResults />
        <Achievements />
        <NextSteps />
      </div>
      <DailyChallenge />
    </div>
  );
}
