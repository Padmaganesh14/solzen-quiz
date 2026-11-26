import { useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Table2, BarChart3 } from 'lucide-react';
import { EmptyState } from './ui';

/**
 * Categorical chart palette, validated (light surface) for lightness band, chroma,
 * CVD separation and 3:1 contrast. Assign in this fixed order; never cycle.
 */
export const SERIES = ['#00876A', '#B8741A'] as const;
export const GRID = '#ECEAE4';
export const AXIS_TEXT = '#66716D';

export interface SeriesDef {
  key: string;
  label: string;
}

interface ChartCardProps<T> {
  title: string;
  description?: string;
  data: T[];
  series: SeriesDef[];
  xKey: keyof T & string;
  kind: 'bar' | 'line';
  yUnit?: '%' | '';
  yMax?: number;
  height?: number;
  formatX?: (v: string) => string;
  emptyText?: string;
  action?: ReactNode;
}

export function ChartTooltip({ active, payload, label, unit, formatX }: { active?: boolean; payload?: Array<{ name: string; value: number; color: string }>; label?: string; unit: string; formatX?: (v: string) => string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-line bg-white px-3 py-2 text-[12.5px] shadow-soft">
      <p className="mb-1 font-medium text-ink">{formatX ? formatX(String(label)) : label}</p>
      {payload.map((p) => (
        <p key={p.name} className="flex items-center gap-2 text-ink-soft">
          <span className="h-2 w-2 rounded-full" style={{ background: p.color }} aria-hidden />
          {p.name}: <span className="font-medium tabular-nums text-ink">{typeof p.value === 'number' ? (Number.isInteger(p.value) ? p.value : p.value.toFixed(1)) : p.value}{unit}</span>
        </p>
      ))}
    </div>
  );
}

/** Chart with a built-in table view, so values are never conveyed by colour alone. */
export function ChartCard<T extends object>({ title, description, data, series, xKey, kind, yUnit = '', yMax, height = 260, formatX, emptyText = 'No data yet', action }: ChartCardProps<T>) {
  const [table, setTable] = useState(false);
  const multi = series.length > 1;
  const fmtTick = (v: number) => `${v}${yUnit}`;
  return (
    <section className="surface">
      <header className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div>
          <h2 className="text-[15px] font-semibold">{title}</h2>
          {description && <p className="mt-0.5 text-[13px] text-ink-muted">{description}</p>}
        </div>
        <div className="flex items-center gap-2">
          {action}
          {data.length > 0 && (
            <button onClick={() => setTable((t) => !t)} className="rounded-md p-1.5 text-ink-muted hover:bg-forest-50 hover:text-forest" aria-label={table ? 'Show chart' : 'Show as table'} title={table ? 'Show chart' : 'Show as table'}>
              {table ? <BarChart3 className="h-4 w-4" /> : <Table2 className="h-4 w-4" />}
            </button>
          )}
        </div>
      </header>
      <div className="p-4">
        {data.length === 0 ? (
          <EmptyState title={emptyText} />
        ) : table ? (
          <div className="max-h-[300px] overflow-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className="table-head">{xKey}</th>
                  {series.map((s) => (
                    <th key={s.key} className="table-head text-right">{s.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.map((row, i) => (
                  <tr key={i}>
                    <td className="table-cell">{formatX ? formatX(String(row[xKey])) : String(row[xKey])}</td>
                    {series.map((s) => {
                      const v = (row as Record<string, unknown>)[s.key];
                      return <td key={s.key} className="table-cell text-right tabular-nums">{typeof v === 'number' ? `${Number.isInteger(v) ? v : v.toFixed(1)}${yUnit}` : '—'}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div style={{ height }} role="img" aria-label={`${title} chart. Use the table view for exact values.`}>
            <ResponsiveContainer width="100%" height="100%">
              {kind === 'bar' ? (
                <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -12 }} barGap={2} barCategoryGap="28%">
                  <CartesianGrid vertical={false} stroke={GRID} />
                  <XAxis dataKey={xKey} tickFormatter={formatX} tick={{ fill: AXIS_TEXT, fontSize: 12 }} axisLine={{ stroke: GRID }} tickLine={false} interval="preserveStartEnd" />
                  <YAxis tickFormatter={fmtTick} domain={[0, yMax ?? 'auto']} allowDecimals={false} tick={{ fill: AXIS_TEXT, fontSize: 12 }} axisLine={false} tickLine={false} />
                  <Tooltip cursor={{ fill: 'rgba(18,62,53,0.04)' }} content={<ChartTooltip unit={yUnit} formatX={formatX} />} />
                  {multi && <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12.5, color: '#56635D' }} />}
                  {series.map((s, i) => (
                    <Bar key={s.key} dataKey={s.key} name={s.label} fill={SERIES[i]} maxBarSize={24} radius={[4, 4, 0, 0]} />
                  ))}
                </BarChart>
              ) : (
                <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: -12 }}>
                  <CartesianGrid vertical={false} stroke={GRID} />
                  <XAxis dataKey={xKey} tickFormatter={formatX} tick={{ fill: AXIS_TEXT, fontSize: 12 }} axisLine={{ stroke: GRID }} tickLine={false} interval="preserveStartEnd" />
                  <YAxis tickFormatter={fmtTick} domain={[0, yMax ?? 'auto']} allowDecimals={false} tick={{ fill: AXIS_TEXT, fontSize: 12 }} axisLine={false} tickLine={false} />
                  <Tooltip cursor={{ stroke: GRID, strokeWidth: 1 }} content={<ChartTooltip unit={yUnit} formatX={formatX} />} />
                  {multi && <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12.5, color: '#56635D' }} />}
                  {series.map((s, i) => (
                    <Line
                      key={s.key}
                      dataKey={s.key}
                      name={s.label}
                      stroke={SERIES[i]}
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      dot={{ r: 4, fill: SERIES[i], stroke: '#fff', strokeWidth: 2 }}
                      activeDot={{ r: 6, stroke: '#fff', strokeWidth: 2 }}
                      connectNulls
                      isAnimationActive={false}
                    />
                  ))}
                </LineChart>
              )}
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </section>
  );
}

/** Horizontal accuracy meter list: a compact alternative to a bar chart for ranked topics. */
export function AccuracyList({ items, empty = 'No answers recorded yet' }: { items: Array<{ name: string; accuracy: number; detail?: string }>; empty?: string }) {
  if (!items.length) return <EmptyState title={empty} />;
  return (
    <ul className="space-y-3">
      {items.map((t) => (
        <li key={t.name}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-[13.5px]">
            <span className="truncate font-medium text-ink">{t.name}</span>
            <span className="shrink-0 tabular-nums text-ink-soft">
              {t.accuracy.toFixed(0)}%{t.detail && <span className="ml-1.5 text-ink-muted">{t.detail}</span>}
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-line/70" aria-hidden>
            <div className="h-full rounded-full" style={{ width: `${Math.max(2, Math.min(100, t.accuracy))}%`, background: SERIES[0] }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export interface TableColumn<T> {
  header: string;
  cell: (row: T) => ReactNode;
  align?: 'right';
}

/**
 * Card wrapper for custom charts: title, optional controls and a chart/table toggle so
 * every value is also available as text (never colour alone).
 */
export function ChartFrame<T>({
  title,
  description,
  controls,
  rows,
  columns,
  empty,
  children,
  className,
}: {
  title: string;
  description?: ReactNode;
  controls?: ReactNode;
  rows: T[];
  columns: TableColumn<T>[];
  empty?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const [table, setTable] = useState(false);
  return (
    <section className={clsx('surface flex flex-col shadow-card', className)}>
      <header className="flex flex-wrap items-start justify-between gap-3 px-5 pb-1 pt-4">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
          {description && <p className="mt-0.5 text-[13px] text-ink-muted">{description}</p>}
        </div>
        <div className="flex items-center gap-1.5">
          {controls}
          {rows.length > 0 && (
            <button
              onClick={() => setTable((t) => !t)}
              className="rounded-md p-1.5 text-ink-muted transition-colors hover:bg-forest-50 hover:text-forest"
              aria-label={table ? `Show ${title} as chart` : `Show ${title} as table`}
              aria-pressed={table}
              title={table ? 'Show chart' : 'Show as table'}
            >
              {table ? <BarChart3 className="h-4 w-4" /> : <Table2 className="h-4 w-4" />}
            </button>
          )}
        </div>
      </header>
      <div className="flex-1 px-5 pb-5 pt-3">
        {rows.length === 0 ? (
          empty ?? <EmptyState title="No data yet" />
        ) : table ? (
          <div className="max-h-[300px] overflow-auto">
            <table className="w-full">
              <thead>
                <tr>{columns.map((c) => <th key={c.header} className={clsx('table-head', c.align === 'right' && 'text-right')}>{c.header}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>{columns.map((c) => <td key={c.header} className={clsx('table-cell tabular-nums', c.align === 'right' && 'text-right')}>{c.cell(r)}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          children
        )}
      </div>
    </section>
  );
}

/** Small segmented control for chart ranges. */
export function Segmented<V extends string>({ value, options, onChange, label }: { value: V; options: Array<{ value: V; label: string }>; onChange: (v: V) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border border-line bg-ivory/70 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={clsx('rounded-md px-2.5 py-1 text-[12.5px] font-medium transition-colors', value === o.value ? 'bg-white text-ink shadow-card' : 'text-ink-muted hover:text-ink')}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
