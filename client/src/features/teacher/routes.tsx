import { Navigate, Route, Routes } from 'react-router-dom';
import { InAppNotFound } from '@/features/common/ErrorPages';
import { AssignmentsPage, MaterialsPage, QuizzesPage, TeacherAnalyticsPage, TeacherStudentsPage } from './pages';
import { TeacherDashboard } from './dashboard/TeacherDashboard';
import { EngagementPage } from './EngagementPage';
import { ExplanationsPage } from './ExplanationsPage';
import { MasteryPage } from './MasteryPage';
import { QuizBuilderPage } from './QuizBuilderPage';
import { QuizEditorPage } from './QuizEditorPage';

export default function TeacherRoutes() {
  return (
    <Routes>
      <Route index element={<Navigate to="dashboard" replace />} />
      <Route path="dashboard" element={<TeacherDashboard />} />
      <Route path="materials" element={<MaterialsPage />} />
      <Route path="quizzes" element={<QuizzesPage />} />
      <Route path="quizzes/create" element={<QuizBuilderPage />} />
      <Route path="quizzes/:id/edit" element={<QuizEditorPage />} />
      <Route path="quizzes/:id/explanations" element={<ExplanationsPage />} />
      <Route path="assignments" element={<AssignmentsPage />} />
      <Route path="students" element={<TeacherStudentsPage />} />
      <Route path="analytics" element={<TeacherAnalyticsPage />} />
      <Route path="engagement" element={<EngagementPage />} />
      <Route path="mastery" element={<MasteryPage />} />
      <Route path="*" element={<InAppNotFound />} />
    </Routes>
  );
}
