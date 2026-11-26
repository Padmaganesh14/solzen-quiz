import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { GoogleLogin, GoogleOAuthProvider } from '@react-oauth/google';
import { toast } from 'sonner';
import type { z } from 'zod';
import clsx from 'clsx';
import { AlertCircle, ArrowRight, Building2, Check, Clock, GraduationCap, KeyRound, Lock, Presentation, ShieldCheck, User, type LucideIcon } from 'lucide-react';
import { loginSchema, ROLE_HOME, type LoginInput, type Role, type SessionUser } from '@portal/shared';
import { Button, Checkbox, Input, PasswordInput } from '@/components/ui';
import { Brand, BrandMark, APP_NAME } from '@/components/layout/Brand';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ForgotPasswordModal } from './ForgotPasswordModal';
import { LoginIllustration } from './LoginIllustration';

const ROLE_OPTIONS: Array<{ role: Role; label: string; hint: string; icon: LucideIcon }> = [
  { role: 'student', label: 'Student', hint: 'Quizzes & progress', icon: GraduationCap },
  { role: 'teacher', label: 'Teacher', hint: 'Classes & assessments', icon: Presentation },
  { role: 'institution', label: 'Institution', hint: 'Centre management', icon: Building2 },
  { role: 'admin', label: 'Admin', hint: 'Platform operations', icon: ShieldCheck },
];

interface AuthConfig {
  googleClientId: string | null;
  passwordResetByEmail: boolean;
}

export function homeFor(user: SessionUser) {
  return user.mustChangePassword ? '/change-password' : ROLE_HOME[user.role];
}

const fmtWait = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${s}s`);

/** Turns API failures into short, safe messages; never shows internal details. */
function describeError(err: unknown): { message: string; retryAfter?: number } {
  if (!(err instanceof ApiError)) return { message: 'We couldn’t reach the server. Check your connection and try again.' };
  if (err.status === 429) return { message: 'Too many sign-in attempts. Please wait before trying again.', retryAfter: err.retryAfter ?? 60 };
  if (err.status === 423) return { message: err.message, retryAfter: err.retryAfter };
  if (err.status >= 500) return { message: 'Sign-in is temporarily unavailable. Please try again shortly.' };
  return { message: err.message };
}

/** Countdown to a retry time; returns remaining whole seconds (0 when free to retry). */
function useCountdown(until: number | null) {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!until) return setLeft(0);
    const tick = () => setLeft(Math.max(0, Math.ceil((until - Date.now()) / 1000)));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [until]);
  return left;
}

function RoleSelector({ value, onChange, disabled }: { value: Role; onChange: (r: Role) => void; disabled?: boolean }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  // Standard radiogroup keyboard model: arrows move and select, Tab leaves the group.
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    let next = step !== undefined ? (idx + step + ROLE_OPTIONS.length) % ROLE_OPTIONS.length : -1;
    if (e.key === 'Home') next = 0;
    if (e.key === 'End') next = ROLE_OPTIONS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    onChange(ROLE_OPTIONS[next].role);
    refs.current[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-labelledby="role-label" className="grid grid-cols-2 gap-2.5">
      {ROLE_OPTIONS.map(({ role, label, hint, icon: Icon }, idx) => {
        const active = value === role;
        return (
          <button
            key={role}
            ref={(el) => {
              refs.current[idx] = el;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            aria-describedby={`role-hint-${role}`}
            tabIndex={active ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(role)}
            onKeyDown={(e) => onKeyDown(e, idx)}
            className={clsx(
              'group relative flex min-h-[64px] flex-col items-start gap-2 rounded-xl border p-3 text-left',
              'transition-[background-color,border-color,box-shadow,transform] duration-150 ease-out active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-60',
              'sm:flex-row sm:items-center sm:gap-3',
              active
                ? 'border-forest bg-forest text-white shadow-[0_6px_20px_-8px_rgba(18,62,53,0.55)]'
                : 'border-line bg-white text-ink hover:border-forest-500/35 hover:bg-forest-50/50 hover:shadow-soft',
            )}
          >
            <span
              className={clsx(
                'grid h-9 w-9 shrink-0 place-items-center rounded-lg transition-colors duration-150',
                active ? 'bg-white/10 text-gold' : 'bg-forest-50 text-forest group-hover:bg-forest-100/70',
              )}
            >
              <Icon className="h-[18px] w-[18px]" aria-hidden />
            </span>
            <span className="min-w-0">
              <span className="block text-[14px] font-semibold leading-tight">{label}</span>
              <span id={`role-hint-${role}`} className={clsx('mt-0.5 block text-[12px] leading-snug', active ? 'text-white/70' : 'text-ink-muted')}>
                {hint}
              </span>
            </span>
            <span
              aria-hidden
              className={clsx(
                'absolute right-2 top-2 grid h-4 w-4 place-items-center rounded-full transition-all duration-150',
                active ? 'scale-100 bg-gold text-forest opacity-100' : 'scale-50 opacity-0',
              )}
            >
              <Check className="h-2.5 w-2.5" strokeWidth={3.5} />
            </span>
          </button>
        );
      })}
    </div>
  );
}

function BrandPanel() {
  return (
    <aside className="relative hidden overflow-hidden bg-forest text-ivory lg:block" aria-label={`${APP_NAME} overview`}>
      <div className="pattern-grid absolute inset-0" aria-hidden />
      {/* Soft vignette keeps the grid from competing with the copy */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_30%_100%,rgba(12,44,37,0.85),transparent_60%)]" aria-hidden />
      <div className="relative flex h-full min-h-screen flex-col px-12 py-9 xl:px-16 2xl:px-20">
        <Brand light subtitle="Tuition centre learning portal" />

        <div className="flex flex-1 items-center py-6">
          <LoginIllustration className="w-full max-w-[500px] [max-height:32vh]" />
        </div>

        <div className="max-w-[520px] animate-fade-up">
          <p className="eyebrow !text-gold">For tuition centres</p>
          <h1 className="mt-3 font-display text-[clamp(2rem,min(3.1vw,5.4vh),3rem)] font-medium leading-[1.08] tracking-[-0.015em] text-ivory">
            Teaching that adapts.
            <br />
            <span className="text-gold">Progress</span> you can see.
          </h1>
          <p className="mt-4 max-w-[440px] text-[15px] leading-relaxed text-ivory/70">
            One workspace for your centre: classes, assessments built from your own material, and clear insight into how every learner is doing.
          </p>
        </div>

        <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2 border-t border-ivory/10 pt-5 text-[12.5px] text-ivory/55">
          {['Accounts issued by your institution', 'Role-based access', 'Each centre’s data kept separate'].map((t) => (
            <li key={t} className="flex items-center gap-2">
              <span className="h-1 w-1 rounded-full bg-gold/70" aria-hidden />
              {t}
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}

export function LoginPage() {
  const { user, login, loginWithGoogle } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [forgotOpen, setForgotOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const inFlight = useRef(false);
  const waitLeft = useCountdown(retryAt);

  const config = useQuery({ queryKey: ['auth', 'config'], queryFn: () => api.get<AuthConfig>('/auth/config'), staleTime: Infinity, retry: 1 });

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    getValues,
    setFocus,
    formState: { errors, isSubmitting },
  } = useForm<z.input<typeof loginSchema>, unknown, LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: { role: 'student', username: '', password: '', rememberMe: false },
  });
  const role = watch('role');

  // Clear an expired wait so the error and button reset by themselves. Compare against the
  // clock, not `waitLeft`, which is still 0 on the render right after the wait is set.
  useEffect(() => {
    if (retryAt && Date.now() >= retryAt) {
      setRetryAt(null);
      setFormError(null);
    }
  }, [retryAt, waitLeft]);

  if (user) return <Navigate to={homeFor(user)} replace />;

  const busy = isSubmitting || googleBusy;
  const waiting = retryAt !== null && (waitLeft > 0 || Date.now() < retryAt);
  const selected = ROLE_OPTIONS.find((r) => r.role === role)!;

  const redirectAfterLogin = (u: SessionUser) => {
    const from = (location.state as { from?: string } | null)?.from;
    const target = !u.mustChangePassword && from?.startsWith(`/${u.role}/`) ? from : homeFor(u);
    toast.success(`Welcome back, ${u.fullName.split(' ')[0]}`);
    navigate(target, { replace: true });
  };

  const fail = (err: unknown, fallback?: string) => {
    const { message, retryAfter } = describeError(err);
    setFormError(fallback && !(err instanceof ApiError) ? fallback : message);
    setRetryAt(retryAfter ? Date.now() + retryAfter * 1000 : null);
  };

  const submitValid = handleSubmit(
    async (values) => {
      setFormError(null);
      try {
        redirectAfterLogin(await login(values));
      } catch (err) {
        fail(err);
        if (err instanceof ApiError && err.status === 401) setFocus('password');
      }
    },
    (errs) => setFocus(errs.username ? 'username' : 'password'),
  );

  // The lock is taken synchronously on the submit event, before async validation, so rapid
  // double clicks or Enter presses can never send two login requests.
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (inFlight.current || waiting) return;
    inFlight.current = true;
    try {
      await submitValid(e);
    } finally {
      inFlight.current = false;
    }
  };

  const onGoogle = async (credential?: string) => {
    if (!credential || inFlight.current) return;
    inFlight.current = true;
    setFormError(null);
    setGoogleBusy(true);
    try {
      redirectAfterLogin(await loginWithGoogle({ role, credential, rememberMe: getValues('rememberMe') ?? false }));
    } catch (err) {
      setFormError(errorMessage(err, 'Google sign-in failed. Please try again.'));
    } finally {
      inFlight.current = false;
      setGoogleBusy(false);
    }
  };

  const checkCaps = (e: KeyboardEvent<HTMLInputElement>) => setCapsLock(e.getModifierState?.('CapsLock') ?? false);
  const passwordField = register('password');

  return (
    <div className="min-h-screen bg-ivory lg:grid lg:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)]">
      <BrandPanel />

      <main className="flex min-h-screen flex-col">
        {/* Compact brand header for tablet and mobile */}
        <header className="relative overflow-hidden bg-forest px-5 py-4 text-ivory sm:px-8 sm:py-6 lg:hidden">
          <div className="pattern-grid absolute inset-0 opacity-70" aria-hidden />
          <div className="relative flex items-center justify-between gap-4">
            <Brand light />
            <p className="hidden text-right font-display text-[17px] leading-snug text-ivory/85 md:block">
              Teaching that adapts. <span className="text-gold">Progress</span> you can see.
            </p>
          </div>
        </header>

        <div className="flex flex-1 items-start justify-center px-5 pb-8 pt-8 sm:px-8 sm:pt-14 lg:items-center lg:py-10">
          <div className="w-full max-w-[440px]">
            <div className="animate-fade-up">
              <p className="eyebrow">Welcome back</p>
              <h2 className="mt-1.5 font-display text-[30px] font-semibold leading-tight tracking-[-0.01em] sm:text-[34px]">Sign in to {APP_NAME}</h2>
              <p className="mt-2 text-[14.5px] leading-relaxed text-ink-muted">Choose your account type, then use the credentials your institution gave you.</p>
            </div>

            <form onSubmit={onSubmit} noValidate className="mt-7" aria-busy={busy}>
              <fieldset disabled={busy} className="space-y-5">
                <div>
                  <p id="role-label" className="label">
                    I am signing in as
                  </p>
                  <RoleSelector
                    value={role}
                    disabled={busy}
                    onChange={(r) => {
                      setValue('role', r, { shouldDirty: true });
                      if (!retryAt) setFormError(null);
                    }}
                  />
                </div>

                <div aria-live="assertive" aria-atomic="true">
                  {formError && (
                    <div role="alert" className="flex animate-fade-up gap-2.5 rounded-lg border border-danger/25 bg-danger-50 px-3.5 py-3 text-[14px] text-danger">
                      {waiting ? <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
                      <div>
                        <p>{formError}</p>
                        {waiting && <p className="mt-0.5 text-[13px] text-danger/80 tabular-nums">You can try again in {fmtWait(waitLeft)}.</p>}
                      </div>
                    </div>
                  )}
                </div>

                <Input
                  label="Username"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  leading={<User className="h-4 w-4" />}
                  placeholder={`Your ${selected.label.toLowerCase()} username`}
                  error={errors.username?.message}
                  {...register('username')}
                />
                <div>
                  <PasswordInput
                    label="Password"
                    autoComplete="current-password"
                    leading={<KeyRound className="h-4 w-4" />}
                    placeholder="Enter your password"
                    error={errors.password?.message}
                    {...passwordField}
                    onKeyUp={checkCaps}
                    onKeyDown={checkCaps}
                    onBlur={(e) => {
                      setCapsLock(false);
                      passwordField.onBlur(e);
                    }}
                  />
                  {capsLock && (
                    <p className="mt-1.5 animate-fade-up text-[12.5px] text-warning" role="status">
                      Caps Lock is on
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                  <Checkbox label="Keep me signed in" description="For 30 days on this device" {...register('rememberMe')} />
                  <button type="button" onClick={() => setForgotOpen(true)} className="rounded text-[13.5px] font-medium text-forest underline-offset-4 hover:underline">
                    Forgot password?
                  </button>
                </div>

                <Button type="submit" size="lg" className="group w-full" loading={isSubmitting} disabled={waiting}>
                  {isSubmitting ? (
                    'Signing in…'
                  ) : waiting ? (
                    <span className="tabular-nums">Try again in {fmtWait(waitLeft)}</span>
                  ) : (
                    <>
                      Sign in as {selected.label}
                      <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden />
                    </>
                  )}
                </Button>
              </fieldset>
            </form>

            {config.data?.googleClientId && (
              <div className="mt-6">
                <div className="mb-5 flex items-center gap-3 text-[11.5px] font-medium uppercase tracking-[0.14em] text-ink-muted">
                  <span className="h-px flex-1 bg-line" /> or <span className="h-px flex-1 bg-line" />
                </div>
                <div className={clsx('flex justify-center', busy && 'pointer-events-none opacity-60')} aria-busy={googleBusy}>
                  <GoogleOAuthProvider clientId={config.data.googleClientId}>
                    <GoogleLogin onSuccess={(r) => onGoogle(r.credential)} onError={() => setFormError('Google sign-in was cancelled or failed.')} text="continue_with" shape="rectangular" width="360" theme="outline" />
                  </GoogleOAuthProvider>
                </div>
                <p className="mt-2 text-center text-[12px] text-ink-muted">Works only for email addresses registered by your institution.</p>
              </div>
            )}

            <div className="mt-8 flex gap-3 border-t border-line pt-5 text-[13px] text-ink-muted">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold-600" aria-hidden />
              <p>
                <span className="font-medium text-ink-soft">Public registration is disabled.</span> Student and teacher accounts are created by your institution; new institutions are onboarded by the platform administrator.
              </p>
            </div>
          </div>
        </div>

        <footer className="flex items-center justify-center gap-2 px-5 pb-6 text-[12px] text-ink-muted lg:justify-end lg:px-10">
          <BrandMark className="h-4 w-4" />
          <span>© {new Date().getFullYear()} {APP_NAME}</span>
        </footer>
      </main>

      <ForgotPasswordModal open={forgotOpen} onClose={() => setForgotOpen(false)} emailAvailable={config.data?.passwordResetByEmail ?? false} initialUsername={getValues('username')} />
    </div>
  );
}
