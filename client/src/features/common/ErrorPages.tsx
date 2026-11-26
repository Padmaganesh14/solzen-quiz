import { Link } from 'react-router-dom';
import { ROLE_HOME } from '@portal/shared';
import { Button } from '@/components/ui';
import { Brand } from '@/components/layout/Brand';
import { useAuth } from '@/lib/auth';

function ErrorLayout({ code, title, message }: { code: string; title: string; message: string }) {
  const { user } = useAuth();
  return (
    <div className="flex min-h-screen flex-col bg-ivory">
      <header className="px-6 py-5">
        <Brand />
      </header>
      <main className="flex flex-1 items-center justify-center px-6 pb-24">
        <div className="max-w-md text-center">
          <p className="font-display text-[64px] font-semibold leading-none text-gold">{code}</p>
          <h1 className="mt-4 font-display text-[26px] font-semibold">{title}</h1>
          <p className="mt-2 text-ink-muted">{message}</p>
          <Link to={user ? ROLE_HOME[user.role] : '/'} className="mt-7 inline-block">
            <Button>{user ? 'Go to my dashboard' : 'Go to sign in'}</Button>
          </Link>
        </div>
      </main>
    </div>
  );
}

export const NotFoundPage = () => <ErrorLayout code="404" title="Page not found" message="The page you’re looking for doesn’t exist or has moved." />;

export const ForbiddenPage = () => (
  <ErrorLayout code="403" title="You don’t have access" message="This area belongs to a different account type. If you think this is a mistake, contact your institution." />
);

/** "Not found" inside a role area, keeping the app shell visible. */
export function InAppNotFound() {
  return (
    <div className="py-20 text-center">
      <p className="font-display text-[48px] font-semibold text-gold">404</p>
      <p className="mt-2 text-ink-muted">This page doesn’t exist.</p>
    </div>
  );
}
