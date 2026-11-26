import { Navigate, Route, Routes } from 'react-router-dom';
import { InAppNotFound } from '@/features/common/ErrorPages';
import { AdminDashboard, AdminSettingsPage, AiUsagePage, AuditLogsPage, InstitutionsPage, UsersPage } from './pages';

export default function AdminRoutes() {
  return (
    <Routes>
      <Route index element={<Navigate to="dashboard" replace />} />
      <Route path="dashboard" element={<AdminDashboard />} />
      <Route path="institutions" element={<InstitutionsPage />} />
      <Route path="users" element={<UsersPage />} />
      <Route path="ai-usage" element={<AiUsagePage />} />
      <Route path="audit-logs" element={<AuditLogsPage />} />
      <Route path="settings" element={<AdminSettingsPage />} />
      <Route path="*" element={<InAppNotFound />} />
    </Routes>
  );
}
