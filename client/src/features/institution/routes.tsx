import { Navigate, Route, Routes } from 'react-router-dom';
import { InAppNotFound } from '@/features/common/ErrorPages';
import { MembersPage } from './MembersPage';
import { ClassesPage, InstitutionDashboard, InstitutionSettingsPage, ReportsPage, SubjectsPage } from './pages';

export default function InstitutionRoutes() {
  return (
    <Routes>
      <Route index element={<Navigate to="dashboard" replace />} />
      <Route path="dashboard" element={<InstitutionDashboard />} />
      <Route path="students" element={<MembersPage key="students" kind="students" />} />
      <Route path="teachers" element={<MembersPage key="teachers" kind="teachers" />} />
      <Route path="classes" element={<ClassesPage />} />
      <Route path="subjects" element={<SubjectsPage />} />
      <Route path="reports" element={<ReportsPage />} />
      <Route path="settings" element={<InstitutionSettingsPage />} />
      <Route path="*" element={<InAppNotFound />} />
    </Routes>
  );
}
