import { useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { BarChart3, Table2, type LucideIcon } from 'lucide-react';

/** Series key for legends and tooltips: a short stroke of the series colour, never a filled box. */
/** Series swatch; `dashed` matches a dashed line, so the two series differ by more than colour. */
export function SeriesKey({ color, className, dashed }: { color: string; className?: string; dashed?: boolean }) {
  return <span aria-hidden className={clsx('inline-block h-[3px] w-3.5 shrink-0 rounded-full', className)} style={{ background: dashed ? `repeating-linear-gradient(90deg, ${color} 0 4px, transparent 4px 7px)` : color }} />;
}

export function Legend({ items }: { items: Array<{ label: string; color: string; value?: ReactNode; dashed?: boolean }> }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12.5px] text-ink-soft">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-2">
          <SeriesKey color={i.color} dashed={i.dashed} />
          <span>{i.label}</span>
          {i.value !== undefined && <span className="font-semibold text-ink">{i.value}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Tooltip shell shared by every teacher chart: values lead, labels follow. */
export function TooltipBox({ title, subtitle, rows }: { title: ReactNode; subtitle?: ReactNode; rows: Array<{ label: string; value: ReactNode; color?: string }> }) {
  return (
    <div className="min-w-[180px] rounded-xl border border-line bg-white px-3.5 py-3 text-[12.5px] shadow-lift">
      <p className="font-semibold leading-snug text-ink">{title}</p>
      {subtitle && <p className="mt-0.5 text-[11.5px] text-ink-muted">{subtitle}</p>}
      <dl className="mt-2 space-y-1.5">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center gap-2">
            {r.color && <SeriesKey color={r.color} />}
            <dd className="font-semibold tabular-nums text-ink">{r.value}</dd>
            <dt className="text-ink-muted">{r.label}</dt>
          </div>
        ))}
      </dl>
    </div>
  );
}

interface ChartPanelProps {
  title: string;
  description?: ReactNode;
  /** Plot height in px; loading and empty states keep it, so nothing shifts when data arrives. */
  height: number;
  loading?: boolean;
  empty?: { icon?: LucideIcon; title: string; description?: string } | null;
  legend?: ReactNode;
  /** A key figure shown under the title (for example the latest value and its change). */
  headline?: ReactNode;
  footer?: ReactNode;
  /** Accessible table of the same values; offered through a Chart/Table switch. */
  table?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function ChartPanel({ title, description, height, loading, empty, legend, headline, footer, table, className, children }: ChartPanelProps) {
  const [showTable, setShowTable] = useState(false);
  const canTable = !!table && !loading && !empty;
  return (
    <section className={clsx('t-chart-card flex min-w-0 flex-col overflow-hidden rounded-2xl', className)}>
      <header className="flex items-start justify-between gap-3 px-5 pb-1 pt-4">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
          {description && <p className="mt-0.5 text-[12.5px] text-ink-muted">{description}</p>}
        </div>
        {canTable && (
          <button
            type="button"
            onClick={() => setShowTable((v) => !v)}
            aria-pressed={showTable}
            title={showTable ? 'Show chart' : 'Show as table'}
            aria-label={showTable ? `Show ${title} as chart` : `Show ${title} as table`}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-muted transition-colors hover:bg-ink/[0.05] hover:text-ink"
          >
            {showTable ? <BarChart3 className="h-4 w-4" aria-hidden /> : <Table2 className="h-4 w-4" aria-hidden />}
          </button>
        )}
      </header>
      {headline && !loading && !empty && <div className="px-5 pt-3">{headline}</div>}
      {legend && !loading && !empty && !showTable && <div className="px-5 pt-3">{legend}</div>}
      <div className="flex-1 px-3 pb-3 pt-2 sm:px-4" style={{ minHeight: height }}>
        {loading ? (
          <ChartSkeleton height={height} />
        ) : empty ? (
          <div className="grid place-items-center text-center" style={{ height }}>
            <div className="max-w-xs px-4">
              {empty.icon && (
                <span className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-full bg-forest-50 text-forest">
                  <empty.icon className="h-5 w-5" aria-hidden />
                </span>
              )}
              <p className="text-[14px] font-medium text-ink">{empty.title}</p>
              {empty.description && <p className="mt-1 text-[13px] text-ink-muted">{empty.description}</p>}
            </div>
          </div>
        ) : showTable ? (
          <div className="overflow-auto px-1" style={{ maxHeight: height }}>
            {table}
          </div>
        ) : (
          <div className="t-chart-in" style={{ height }}>
            {children}
          </div>
        )}
      </div>
      {footer && !loading && <div className="border-t border-line px-5 py-3 text-[12.5px] text-ink-muted">{footer}</div>}
    </section>
  );
}

/** Quiet placeholder shaped like a chart: baseline, gridlines and soft bars. */
export function ChartSkeleton({ height }: { height: number }) {
  return (
    <div aria-hidden className="relative animate-pulse px-2" style={{ height }}>
      {[0.2, 0.45, 0.7].map((t) => (
        <div key={t} className="absolute inset-x-2 h-px bg-line" style={{ top: `${t * 100}%` }} />
      ))}
      <div className="absolute inset-x-2 bottom-6 flex h-[60%] items-end justify-around gap-3">
        {[45, 70, 55, 85, 62, 40].map((h, i) => (
          <div key={i} className="w-full max-w-[40px] rounded-t-[4px] bg-line/80" style={{ height: `${h}%` }} />
        ))}
      </div>
      <div className="absolute inset-x-2 bottom-6 h-px bg-line" />
    </div>
  );
}

export function DataTableMini({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <table className="w-full text-left text-[13px]">
      <thead>
        <tr>
          {head.map((h, i) => (
            <th key={h} scope="col" className={clsx('border-b border-line px-2 py-2 text-[11.5px] font-semibold uppercase tracking-wide text-ink-muted', i > 0 && 'text-right')}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            {r.map((c, j) => (
              <td key={j} className={clsx('border-b border-line/70 px-2 py-2 text-ink', j > 0 && 'text-right tabular-nums')}>
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
