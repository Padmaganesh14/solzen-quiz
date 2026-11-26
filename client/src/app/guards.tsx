import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import type { Role } from '@portal/shared';
import { useAuth } from '@/lib/auth';
import { ForbiddenPage } from '@/features/common/ErrorPages';
import { BrandMark } from '@/components/layout/Brand';

export function FullPageLoader() {
  return (
    <div className="grid min-h-screen place-items-center bg-ivory" role="status" aria-label="Loading">
      <BrandMark className="h-12 w-12 animate-pulse" />
    </div>
  );
}

/** UX-level guard only: every API call is authorised again on the server. */
export function RequireRole({ role, children }: { role: Role; children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <FullPageLoader />;
  if (!user) return <Navigate to="/" replace state={{ from: location.pathname }} />;
  if (user.mustChangePassword) return <Navigate to="/change-password" replace />;
  if (user.role !== role) return <ForbiddenPage />;
  return <>{children}</>;
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <FullPageLoader />;
  if (!user) return <Navigate to="/" replace />;
  return <>{children}</>;
}

export function PublicOnly({ children }: { children: ReactNode }) {
  const { loading } = useAuth();
  if (loading) return <FullPageLoader />;
  return <>{children}</>;
}
