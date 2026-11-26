import clsx from 'clsx';

export const APP_NAME = (import.meta.env.VITE_APP_NAME as string | undefined) || 'Solzen';

export function BrandMark({ className, light }: { className?: string; light?: boolean }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden className={clsx('shrink-0', className ?? 'h-9 w-9')}>
      <rect width="64" height="64" rx="14" fill={light ? '#F8F7F2' : '#123E35'} />
      <path d="M32 14 12 24l20 10 16-8v12h4V24L32 14Z" fill="#C5A15B" />
      <path d="M20 32v8c0 4 6 8 12 8s12-4 12-8v-8l-12 6-12-6Z" fill={light ? '#123E35' : '#F8F7F2'} />
    </svg>
  );
}

export function Brand({ light, subtitle }: { light?: boolean; subtitle?: string }) {
  return (
    <div className="flex items-center gap-3">
      <BrandMark light={light} />
      <div className="leading-tight">
        <p className={clsx('font-display text-[19px] font-semibold tracking-tight', light ? 'text-ivory' : 'text-forest')}>{APP_NAME}</p>
        {subtitle && <p className={clsx('text-[12px]', light ? 'text-ivory/60' : 'text-ink-muted')}>{subtitle}</p>}
      </div>
    </div>
  );
}
