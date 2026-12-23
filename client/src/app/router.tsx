import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import type { Role } from '@portal/shared';
import { AppShell } from '@/components/layout/AppShell';
import { Skeleton } from '@/components/ui';
import { LoginPage } from '@/features/auth/LoginPage';
import { ChangePasswordPage, TokenPasswordPage } from '@/features/auth/SetPasswordPage';
import { NotFoundPage } from '@/features/common/ErrorPages';
import { StudentShell } from '@/features/student/shell/StudentShell';
import { StudentThemed } from '@/features/student/shell/StudentThemed';
import { TeacherShell } from '@/features/teacher/shell/TeacherShell';
import { PublicOnly, RequireAuth, RequireRole } from './guards';

const StudentRoutes = lazy(() => import('@/features/student/routes'));
const TeacherRoutes = lazy(() => import('@/features/teacher/routes'));
const InstitutionRoutes = lazy(() => import('@/features/institution/routes'));
const AdminRoutes = lazy(() => import('@/features/admin/routes'));

function PageFallback() {
  return (
    <div className="space-y-4" aria-busy>
      <Skeleton className="h-9 w-64" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
      <Skeleton className="h-72" />
    </div>
  );
}

function RoleArea({ role, children }: { role: Role; children: ReactNode }) {
  return (
    <RequireRole role={role}>
      <Suspense fallback={<PageFallback />}>{children}</Suspense>
    </RequireRole>
  );
}

const router = createBrowserRouter([
  { path: '/', element: <PublicOnly><LoginPage /></PublicOnly> },
  { path: '/reset-password', element: <TokenPasswordPage mode="reset" /> },
  { path: '/accept-invite', element: <TokenPasswordPage mode="invite" /> },
  { path: '/change-password', element: <RequireAuth><StudentThemed><ChangePasswordPage /></StudentThemed></RequireAuth> },
  {
    element: <AppShell />,
    children: [
      { path: '/institution/*', element: <RoleArea role="institution"><InstitutionRoutes /></RoleArea> },
      { path: '/admin/*', element: <RoleArea role="admin"><AdminRoutes /></RoleArea> },
    ],
  },
  {
    // The Student Portal has its own layout and theme; the other roles keep AppShell.
    element: <StudentShell />,
    children: [{ path: '/student/*', element: <RoleArea role="student"><StudentRoutes /></RoleArea> }],
  },
  {
    // The teacher workspace has its own layout and theme; the other roles keep AppShell.
    element: <TeacherShell />,
    children: [{ path: '/teacher/*', element: <RoleArea role="teacher"><TeacherRoutes /></RoleArea> }],
  },
  { path: '*', element: <NotFoundPage /> },
]);

export function AppRouter() {
  return <RouterProvider router={router} />;
}

