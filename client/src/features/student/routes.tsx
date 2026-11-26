import { Navigate, Route, Routes } from 'react-router-dom';
import { InAppNotFound } from '@/features/common/ErrorPages';
import { AchievementsPage } from './gamification';
import { PracticePage, PracticeSessionPage } from './learning';
import { StudentDashboard, StudentProfilePage, StudentProgressPage, StudentQuizPage, StudentQuizzesPage, StudentResultPage } from './pages';

export default function StudentRoutes() {
  return (
    <Routes>
      <Route index element={<Navigate to="dashboard" replace />} />
      <Route path="dashboard" element={<StudentDashboard />} />
      <Route path="quizzes" element={<StudentQuizzesPage />} />
      <Route path="quizzes/:id" element={<StudentQuizPage />} />
      <Route path="results/:attemptId" element={<StudentResultPage />} />
      <Route path="progress" element={<StudentProgressPage />} />
      <Route path="profile" element={<StudentProfilePage />} />
      <Route path="achievements" element={<AchievementsPage />} />
      <Route path="practice" element={<PracticePage />} />
      <Route path="practice/:id" element={<PracticeSessionPage />} />
      <Route path="*" element={<InAppNotFound />} />
    </Routes>
  );
}
