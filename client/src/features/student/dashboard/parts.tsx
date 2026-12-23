import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ArrowRight, BookOpen, type LucideIcon } from 'lucide-react';

type More = { to: string; label: string };

function MoreLink({ to, label }: More) {
  return (
    <Link to={to} className="s-link inline-flex shrink-0 items-center gap-1 text-[14px]">
      {label} <ArrowRight className="h-3.5 w-3.5" aria-hidden />
    </Link>
  );
}

/** One dashboard section. `featured` frames it, which is reserved for the quizzes. */
export function Section({ id, icon: Icon, title, description, link, featured, children }: { id: string; icon?: LucideIcon; title: string; description?: string; link?: More; featured?: boolean; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className={clsx(featured && 's-frame p-3 sm:p-5')}>
      <header className={clsx('mb-4 flex items-start justify-between gap-2 sm:gap-4', featured && 'px-1 sm:px-0')}>
        <div className="min-w-0">
          <h2 id={id} className={clsx('flex items-center gap-2 font-display font-semibold leading-tight sm:gap-2.5 tracking-[-0.01em]', featured ? 'text-[20px] sm:text-[27px]' : 'text-[20px] sm:text-[22px]')}>
            {Icon && <Icon className={clsx('s-gold shrink-0', featured ? 'h-6 w-6' : 'h-5 w-5')} aria-hidden />}
            {title}
          </h2>
          {description && <p className="s-muted mt-1 hidden text-[14px] sm:block">{description}</p>}
        </div>
        {link && <span className="mt-1.5 flex shrink-0"><MoreLink {...link} /></span>}
      </header>
      {children}
    </section>
  );
}

/** A card with its own heading. Use `level={2}` when the card is a section by itself. */
export function Panel({ icon: Icon, title, note, link, level = 3, children, className }: { icon?: LucideIcon; title: string; note?: ReactNode; link?: More; level?: 2 | 3; children: ReactNode; className?: string }) {
  const H = level === 2 ? 'h2' : 'h3';
  const Root = level === 2 ? 'section' : 'div';
  return (
    <Root aria-label={level === 2 ? title : undefined} className={clsx('s-card flex min-w-0 flex-col p-5', className)}>
      <div className="flex items-start justify-between gap-3">
        <H className={clsx('flex items-center gap-2.5 font-display font-semibold leading-tight', level === 2 ? 'text-[20px]' : 'text-[18px]')}>
          {Icon && <Icon className="s-gold h-5 w-5 shrink-0" aria-hidden />}
          {title}
        </H>
        {link && <MoreLink {...link} />}
      </div>
      {note && <p className="s-muted mt-1 text-[13px]">{note}</p>}
      <div className="mt-4 flex flex-1 flex-col">{children}</div>
    </Root>
  );
}

export function Empty({ title, children, small }: { title: string; children?: ReactNode; small?: boolean }) {
  return (
    <div className={clsx('flex flex-1 flex-col items-center justify-center text-center', small ? 'py-4' : 'px-6 py-8')}>
      <span className="s-chip-icon h-11 w-11"><BookOpen className="h-5 w-5" aria-hidden /></span>
      <p className={clsx('mt-3 font-semibold', small ? 'text-[14px]' : 'text-[16px]')}>{title}</p>
      {children && <p className="s-muted mt-1 max-w-sm text-[14px]">{children}</p>}
    </div>
  );
}

export function Meter({ value, max = 100, label, gold, className }: { value: number; max?: number; label: string; gold?: boolean; className?: string }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={Math.round(Math.min(value, max))} className={clsx('s-track h-2', gold && 's-track-gold', className)}>
      <div style={{ width: `${pct}%` }} />
    </div>
  );
}
