import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import clsx from 'clsx';
import { Loader2, type LucideIcon } from 'lucide-react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'gold';
type Size = 'sm' | 'md' | 'lg';

const variants: Record<Variant, string> = {
  primary: 'bg-forest text-white hover:bg-forest-700 active:bg-forest-600 disabled:bg-forest/50',
  secondary: 'border border-line bg-white text-ink hover:border-forest-500/40 hover:bg-forest-50 disabled:text-ink-muted',
  ghost: 'text-ink-soft hover:bg-forest-50 hover:text-forest disabled:text-ink-muted',
  danger: 'bg-danger text-white hover:bg-danger/90 disabled:bg-danger/50',
  gold: 'bg-gold text-forest hover:bg-gold-600 hover:text-white disabled:bg-gold/50',
};
const sizes: Record<Size, string> = {
  sm: 'h-8 px-3 text-[13px] gap-1.5',
  md: 'h-10 px-4 text-[14px] gap-2',
  lg: 'h-12 px-5 text-[15px] gap-2',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: LucideIcon;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', loading, icon: Icon, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={clsx(
        'inline-flex shrink-0 items-center justify-center rounded-lg font-medium transition-colors disabled:cursor-not-allowed',
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : Icon ? <Icon className="h-4 w-4" aria-hidden /> : null}
      {children}
    </button>
  );
});

export function Spinner({ className, label = 'Loading' }: { className?: string; label?: string }) {
  return (
    <span role="status" className={clsx('inline-flex items-center gap-2 text-ink-muted', className)}>
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
      <span className="sr-only">{label}</span>
    </span>
  );
}

const tones = {
  neutral: 'bg-ivory text-ink-soft ring-line',
  forest: 'bg-forest-50 text-forest ring-forest-100',
  gold: 'bg-gold-50 text-gold-600 ring-gold-100',
  success: 'bg-success-50 text-success ring-success/15',
  danger: 'bg-danger-50 text-danger ring-danger/15',
  warning: 'bg-warning-50 text-warning ring-warning/15',
} as const;
export type Tone = keyof typeof tones;

export function Badge({ tone = 'neutral', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={clsx('inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[12px] font-medium ring-1 ring-inset', tones[tone], className)}>
      {children}
    </span>
  );
}

const STATUS_TONES: Record<string, Tone> = {
  active: 'success',
  published: 'success',
  completed: 'forest',
  submitted: 'forest',
  ready: 'success',
  succeeded: 'success',
  scheduled: 'gold',
  invited: 'gold',
  draft: 'neutral',
  in_progress: 'warning',
  generating: 'warning',
  processing: 'warning',
  uploaded: 'warning',
  queued: 'warning',
  pending: 'warning',
  needs_ocr: 'warning',
  suspended: 'danger',
  failed: 'danger',
  closed: 'neutral',
  expired: 'neutral',
  archived: 'neutral',
  invalidated: 'neutral',
};

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  return <Badge tone={STATUS_TONES[status] ?? 'neutral'}>{label ?? status.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())}</Badge>;
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={clsx('animate-pulse rounded-md bg-line/70', className)} />;
}

export function Card({ children, className, title, action, description }: { children: ReactNode; className?: string; title?: ReactNode; action?: ReactNode; description?: ReactNode }) {
  return (
    <section className={clsx('surface', className)}>
      {(title || action) && (
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div>
            {title && <h2 className="text-[15px] font-semibold">{title}</h2>}
            {description && <p className="mt-0.5 text-[13px] text-ink-muted">{description}</p>}
          </div>
          {action}
        </header>
      )}
      <div className={clsx(title || action ? 'p-5' : 'p-5')}>{children}</div>
    </section>
  );
}

export function EmptyState({ icon: Icon, title, description, action }: { icon?: LucideIcon; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      {Icon && (
        <div className="mb-4 grid h-11 w-11 place-items-center rounded-full bg-forest-50 text-forest">
          <Icon className="h-5 w-5" aria-hidden />
        </div>
      )}
      <p className="font-medium text-ink">{title}</p>
      {description && <p className="mt-1 max-w-sm text-[14px] text-ink-muted">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center px-6 py-10 text-center">
      <p className="font-medium text-danger">Couldn’t load this section</p>
      <p className="mt-1 text-[14px] text-ink-muted">{message}</p>
      {onRetry && (
        <Button variant="secondary" size="sm" className="mt-4" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function PageHeader({ title, description, actions, eyebrow }: { title: string; description?: string; actions?: ReactNode; eyebrow?: string }) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow && <p className="eyebrow mb-1">{eyebrow}</p>}
        <h1 className="font-display text-[26px] font-semibold leading-tight tracking-tight sm:text-[30px]">{title}</h1>
        {description && <p className="mt-1.5 max-w-2xl text-[14px] text-ink-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function StatCard({ label, value, hint, icon: Icon, loading, tone = 'forest' }: { label: string; value: ReactNode; hint?: ReactNode; icon?: LucideIcon; loading?: boolean; tone?: 'forest' | 'gold' | 'danger' }) {
  return (
    <div className="surface flex items-start justify-between gap-3 p-4">
      <div className="min-w-0">
        <p className="text-[13px] text-ink-muted">{label}</p>
        {loading ? <Skeleton className="mt-2 h-7 w-20" /> : <p className="mt-1 text-[24px] font-semibold tabular-nums tracking-tight">{value}</p>}
        {hint && !loading && <p className="mt-0.5 text-[12px] text-ink-muted">{hint}</p>}
      </div>
      {Icon && (
        <div
          className={clsx(
            'grid h-9 w-9 shrink-0 place-items-center rounded-lg',
            tone === 'gold' ? 'bg-gold-50 text-gold-600' : tone === 'danger' ? 'bg-danger-50 text-danger' : 'bg-forest-50 text-forest',
          )}
        >
          <Icon className="h-[18px] w-[18px]" aria-hidden />
        </div>
      )}
    </div>
  );
}

export function Notice({ tone = 'warning', title, children }: { tone?: 'warning' | 'danger' | 'success' | 'forest'; title?: string; children: ReactNode }) {
  const map = {
    warning: 'border-warning/25 bg-warning-50 text-warning',
    danger: 'border-danger/25 bg-danger-50 text-danger',
    success: 'border-success/25 bg-success-50 text-success',
    forest: 'border-forest-100 bg-forest-50 text-forest',
  };
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={clsx('rounded-lg border px-4 py-3 text-[14px]', map[tone])}>
      {title && <p className="font-semibold">{title}</p>}
      <div className={clsx(title && 'mt-0.5', 'text-ink-soft')}>{children}</div>
    </div>
  );
}
