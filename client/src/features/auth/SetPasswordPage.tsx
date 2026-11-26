import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { changePasswordSchema, resetPasswordSchema, type ChangePasswordInput, type ResetPasswordInput } from '@portal/shared';
import { Button, Notice, PasswordInput } from '@/components/ui';
import { Brand } from '@/components/layout/Brand';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { homeFor } from './LoginPage';

function AuthCard({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-ivory">
      <header className="border-b border-line bg-white px-5 py-4 sm:px-8">
        <Brand />
      </header>
      <main className="flex justify-center px-5 py-12">
        <div className="surface w-full max-w-md p-6 shadow-soft sm:p-8">
          <h1 className="font-display text-[26px] font-semibold tracking-tight">{title}</h1>
          <p className="mt-1.5 text-[14px] text-ink-muted">{description}</p>
          <div className="mt-6">{children}</div>
        </div>
      </main>
    </div>
  );
}

const RULES = 'At least 10 characters, including a letter and a number.';

/** Used for both invitation acceptance and password reset links. */
export function TokenPasswordPage({ mode }: { mode: 'invite' | 'reset' }) {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ username: string } | null>(null);
  const { register, handleSubmit, formState } = useForm<ResetPasswordInput>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { token, password: '', confirmPassword: '' },
  });

  const submit = handleSubmit(async (v) => {
    setError(null);
    try {
      setDone(await api.post<{ username: string }>(mode === 'invite' ? '/auth/accept-invite' : '/auth/reset-password', v));
    } catch (err) {
      setError(errorMessage(err));
    }
  });

  const title = mode === 'invite' ? 'Activate your account' : 'Choose a new password';
  if (!token)
    return (
      <AuthCard title={title} description="This link is incomplete.">
        <Notice tone="danger">The link is missing its security token. Open the full link from your email, or ask your institution for a new one.</Notice>
        <Link to="/" className="mt-5 inline-block text-[14px] font-medium text-forest hover:underline">
          Back to sign in
        </Link>
      </AuthCard>
    );

  return (
    <AuthCard title={title} description={mode === 'invite' ? 'Set a password to finish setting up your account.' : 'Your new password replaces the old one and signs you out everywhere.'}>
      {done ? (
        <div className="space-y-5">
          <Notice tone="success" title="Password saved">
            You can now sign in as <strong>{done.username}</strong>.
          </Notice>
          <Link to="/">
            <Button className="w-full">Go to sign in</Button>
          </Link>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          {error && <Notice tone="danger">{error}</Notice>}
          <PasswordInput label="New password" autoComplete="new-password" hint={RULES} error={formState.errors.password?.message} {...register('password')} />
          <PasswordInput label="Confirm password" autoComplete="new-password" error={formState.errors.confirmPassword?.message} {...register('confirmPassword')} />
          <Button type="submit" className="w-full" size="lg" loading={formState.isSubmitting}>
            Save password
          </Button>
        </form>
      )}
    </AuthCard>
  );
}

/** Forced on first sign-in when an account was created with an initial password. */
export function ChangePasswordPage() {
  const { user, setUser, logout } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<ChangePasswordInput>({ resolver: zodResolver(changePasswordSchema) });

  const submit = handleSubmit(async (v) => {
    setError(null);
    try {
      const res = await api.post<{ user: NonNullable<typeof user> }>('/auth/change-password', v);
      setUser(res.user);
      toast.success('Password updated');
      navigate(homeFor(res.user), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    }
  });

  return (
    <AuthCard
      title={user?.mustChangePassword ? 'Set your own password' : 'Change password'}
      description={user?.mustChangePassword ? 'Your account was created with a temporary password. Choose a new one to continue.' : 'Update the password you use to sign in.'}
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        {error && <Notice tone="danger">{error}</Notice>}
        <PasswordInput label="Current password" autoComplete="current-password" error={formState.errors.currentPassword?.message} {...register('currentPassword')} />
        <PasswordInput label="New password" autoComplete="new-password" hint={RULES} error={formState.errors.password?.message} {...register('password')} />
        <PasswordInput label="Confirm new password" autoComplete="new-password" error={formState.errors.confirmPassword?.message} {...register('confirmPassword')} />
        <Button type="submit" className="w-full" size="lg" loading={formState.isSubmitting}>
          Update password
        </Button>
        {user?.mustChangePassword && (
          <button type="button" onClick={() => logout().then(() => navigate('/'))} className="w-full text-center text-[13.5px] text-ink-muted hover:text-forest">
            Sign out instead
          </button>
        )}
      </form>
    </AuthCard>
  );
}
