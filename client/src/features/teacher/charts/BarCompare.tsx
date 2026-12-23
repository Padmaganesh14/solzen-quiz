import { Bar, BarChart, CartesianGrid, Cell, LabelList, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { MOTION, useChartTheme, useReducedMotion } from './theme';
import { TooltipBox } from './ChartPanel';

export interface BarDatum {
  label: string;
  /** Percent, or null when there is no data (drawn as "No results", never as a 0 bar). */
  value: number | null;
  detail?: string;
}

interface BarCompareProps {
  data: BarDatum[];
  valueLabel: string;
  /** Label of the highlighted bar (drawn in gold). */
  selected?: string;
  onSelect?: (label: string) => void;
  /** A labelled horizontal guide, such as the 50% support line. */
  reference?: { y: number; label: string };
}

/** Vertical comparison bars on a 0–100% axis. Clicking a bar selects it. */
export function BarCompare({ data, valueLabel, selected, onSelect, reference }: BarCompareProps) {
  const t = useChartTheme();
  const reduced = useReducedMotion();
  const rows = data.map((d) => ({ ...d, plot: d.value ?? 0 }));

  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={rows} margin={{ top: 24, right: 12, bottom: 0, left: 0 }} barCategoryGap="28%" accessibilityLayer>
        <CartesianGrid vertical={false} stroke={t.grid} />
        <XAxis dataKey="label" tick={{ fill: t.axis, fontSize: 12 }} tickLine={false} axisLine={{ stroke: t.grid }} interval={0} />
        <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v) => `${v}%`} tick={{ fill: t.axis, fontSize: 12 }} tickLine={false} axisLine={false} width={48} />
        {reference && <ReferenceLine y={reference.y} stroke={t.support} strokeDasharray="2 4" strokeWidth={1.5} label={{ value: reference.label, position: 'insideBottomRight', fill: t.axis, fontSize: 11, dy: -4 }} />}
        <Tooltip
          cursor={{ fill: t.cursor }}
          isAnimationActive={false}
          content={({ active, payload }) => {
            const row = payload?.[0]?.payload as (BarDatum & { plot: number }) | undefined;
            if (!active || !row) return null;
            return (
              <TooltipBox
                title={row.label}
                subtitle={row.detail}
                rows={[{ label: valueLabel, value: row.value === null ? 'No results yet' : `${row.value.toFixed(0)}%`, color: row.label === selected ? t.highlight : t.primary }]}
              />
            );
          }}
        />
        <Bar
          dataKey="plot"
          name={valueLabel}
          radius={[4, 4, 0, 0]}
          maxBarSize={48}
          isAnimationActive={!reduced}
          animationDuration={MOTION.duration}
          animationEasing={MOTION.easing}
          onClick={(d: { label?: string }) => d?.label && onSelect?.(d.label)}
          style={{ cursor: onSelect ? 'pointer' : undefined }}
        >
          {rows.map((r) => (
            <Cell key={r.label} fill={r.label === selected ? t.highlight : t.primary} />
          ))}
          <LabelList
            dataKey="value"
            content={(props) => {
              const { x, y, width, value } = props as { x: number; y: number; width: number; value: number | null };
              const cx = Number(x) + Number(width) / 2;
              return (
                <text x={cx} y={Number(y) - 8} textAnchor="middle" fill={value === null ? t.axis : t.strong} fontSize={12} fontWeight={value === null ? 400 : 600}>
                  {value === null ? 'No results' : `${Math.round(value)}%`}
                </text>
              );
            }}
          />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
