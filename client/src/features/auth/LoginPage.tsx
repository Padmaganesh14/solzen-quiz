import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import type { z } from 'zod';
import { AlertCircle, ArrowRight, Clock, KeyRound, Lock, ShieldCheck, User } from 'lucide-react';
import { loginSchema, ROLE_HOME, type LoginInput, type SessionUser } from '@portal/shared';
import { Button, Input, PasswordInput } from '@/components/ui';
import { Brand, BrandMark, APP_NAME } from '@/components/layout/Brand';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { LoginIllustration } from './LoginIllustration';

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

const SUPPORT = 'Create quizzes, explore ideas and track progress together.';

function BrandPanel() {
  return (
    <aside className="lp-panel relative hidden overflow-hidden lg:sticky lg:top-0 lg:block lg:h-screen" aria-label={`${APP_NAME} overview`}>
      <div className="lp-grid absolute inset-0" aria-hidden />
      <div className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-black/25 to-transparent" aria-hidden />
      <div className="relative flex h-full flex-col px-10 py-8 xl:px-14 2xl:px-20">
        <Brand light subtitle="Learning portal" />

        {/* The book scales with the panel width and is capped by viewport height, so it is
            never cropped and the tagline below always stays on screen. */}
        <div className="flex min-h-0 flex-1 items-center justify-center py-6">
          <LoginIllustration className="h-full w-[84%] max-w-[780px] [max-height:min(52vh,600px)]" />
        </div>

        <div className="mx-auto max-w-[680px] pb-4 text-center animate-fade-up">
          <p className="font-display text-[clamp(2.25rem,min(3.4vw,6.2vh),3.9rem)] font-medium leading-[1.04] tracking-[-0.015em] text-[#F7F3EA]">
            Every lesson opens
            <br />
            <em className="font-medium italic text-gold">a new world.</em>
          </p>
          <p className="mx-auto mt-4 max-w-[460px] text-[clamp(15px,1.1vw,17px)] leading-relaxed text-[#F7F3EA]/72">{SUPPORT}</p>
        </div>
      </div>
    </aside>
  );
}

export function LoginPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [formError, setFormError] = useState<string | null>(null);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [capsLock, setCapsLock] = useState(false);
  const inFlight = useRef(false);
  const waitLeft = useCountdown(retryAt);

  const {
    register,
    handleSubmit,
    setFocus,
    formState: { errors, isSubmitting },
  } = useForm<z.input<typeof loginSchema>, unknown, LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: { username: '', password: '' },
  });

  // Clear an expired wait so the error and button reset by themselves. Compare against the
  // clock, not `waitLeft`, which is still 0 on the render right after the wait is set.
  useEffect(() => {
    if (retryAt && Date.now() >= retryAt) {
      setRetryAt(null);
      setFormError(null);
    }
  }, [retryAt, waitLeft]);

  if (user) return <Navigate to={homeFor(user)} replace />;

  const waiting = retryAt !== null && (waitLeft > 0 || Date.now() < retryAt);

  // `u.role` is the role the server returned for the signed-in account.
  const redirectAfterLogin = (u: SessionUser) => {
    const from = (location.state as { from?: string } | null)?.from;
    const target = !u.mustChangePassword && from?.startsWith(`/${u.role}/`) ? from : homeFor(u);
    toast.success(`Welcome back, ${u.fullName.split(' ')[0]}`);
    navigate(target, { replace: true });
  };

  const fail = (err: unknown) => {
    const { message, retryAfter } = describeError(err);
    setFormError(message);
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

  const checkCaps = (e: KeyboardEvent<HTMLInputElement>) => setCapsLock(e.getModifierState?.('CapsLock') ?? false);
  const passwordField = register('password');

  return (
    <div className="login-premium min-h-screen lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <BrandPanel />

      <main className="lp-paper relative flex min-h-screen flex-col">
        {/* Stacked layout below 1024px: the green section, with the whole book, sits above the card */}
        <header className="lp-panel relative overflow-hidden px-5 pb-16 pt-5 sm:px-8 sm:pb-20 sm:pt-7 lg:hidden">
          <div className="lp-grid absolute inset-0" aria-hidden />
          <div className="relative mx-auto max-w-[560px]">
            <Brand light subtitle="Learning portal" />
            <div className="mt-2 flex justify-center">
              <LoginIllustration className="h-auto w-[88%] max-w-[440px] [max-height:34vh]" />
            </div>
            <div className="mt-1 text-center">
              <p className="font-display text-[24px] font-medium leading-[1.1] tracking-[-0.01em] text-[#F7F3EA] sm:text-[30px]">
                Every lesson opens <em className="whitespace-nowrap italic text-gold">a new world.</em>
              </p>
              <p className="mx-auto mt-2 max-w-[420px] text-[13.5px] leading-relaxed text-[#F7F3EA]/70 sm:text-[14.5px]">{SUPPORT}</p>
            </div>
          </div>
        </header>

        <div className="relative -mt-10 flex flex-1 items-start justify-center px-3.5 pb-8 min-[380px]:px-4 sm:-mt-12 sm:px-8 lg:mt-0 lg:items-center lg:px-5 lg:py-8 xl:px-6 2xl:px-10">
          <div className="lp-card relative w-full max-w-[480px] overflow-hidden rounded-2xl px-4 pb-6 pt-7 animate-fade-up min-[380px]:px-5 sm:px-8 sm:pb-7 sm:pt-8 lg:max-w-[460px] lg:px-5 xl:px-7">
            <div className="lp-card-accent absolute inset-x-8 top-0 h-[2px]" aria-hidden />

            <div>
              <p className="inline-flex items-center gap-2 rounded-full border border-forest/15 bg-forest-50 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-forest-700">
                <span className="h-1.5 w-1.5 rounded-full bg-gold" aria-hidden />
                Learning Portal
              </p>
              <h1 className="mt-4 font-display text-[30px] font-semibold leading-[1.1] tracking-[-0.015em] text-ink sm:text-[34px]">Welcome back</h1>
              <p className="mt-2 text-[14.5px] leading-relaxed text-ink-muted">Sign in with the username and password your institution gave you.</p>
            </div>

            <form onSubmit={onSubmit} noValidate className="mt-6 sm:mt-7" aria-busy={isSubmitting}>
              <fieldset disabled={isSubmitting} className="space-y-[18px]">
                <div aria-live="assertive" aria-atomic="true" className={formError ? undefined : '-mb-[18px]'}>
                  {formError && (
                    <div role="alert" className="flex animate-fade-up gap-2.5 rounded-xl border border-danger/25 bg-danger-50 px-3.5 py-3 text-[14px] text-danger">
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
                  placeholder="Enter your username"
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

                <Button type="submit" size="lg" className="lp-submit group w-full rounded-xl" loading={isSubmitting} disabled={waiting}>
                  {isSubmitting ? (
                    'Signing in…'
                  ) : waiting ? (
                    <span className="tabular-nums">Try again in {fmtWait(waitLeft)}</span>
                  ) : (
                    <>
                      Login
                      <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden />
                    </>
                  )}
                </Button>
              </fieldset>
            </form>

            <div className="mt-6 flex gap-3 rounded-xl border border-gold/30 bg-[#FBF6EA] px-4 py-3.5 text-[13px] leading-relaxed text-ink-soft">
              <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-white text-gold-600 shadow-[0_1px_2px_rgba(6,45,41,0.08)]">
                <Lock className="h-3.5 w-3.5" aria-hidden />
              </span>
              <p>
                <span className="block font-semibold text-ink">Institution access only</span>
                Student and teacher accounts are created by your institution. New institutions are onboarded by the platform administrator.
              </p>
            </div>
          </div>
        </div>

        <footer className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 px-5 pb-6 text-[12px] text-ink-muted lg:justify-between lg:px-10">
          <span className="flex items-center gap-2">
            <BrandMark className="h-4 w-4" />© {new Date().getFullYear()} {APP_NAME}
          </span>
          <span className="flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-forest" aria-hidden />
            Secure, role-based sign-in
          </span>
        </footer>
      </main>
    </div>
  );
}
