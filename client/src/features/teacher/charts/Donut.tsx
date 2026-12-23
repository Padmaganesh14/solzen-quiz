import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { MOTION, useChartTheme, useReducedMotion, type ChartTheme } from './theme';
import { SeriesKey, TooltipBox } from './ChartPanel';

export interface DonutSlice {
  label: string;
  value: number;
  tone: keyof Pick<ChartTheme, 'primary' | 'highlight' | 'support' | 'strong'>;
  hint?: string;
}

interface DonutProps {
  slices: DonutSlice[];
  /** Big figure in the centre, e.g. "75%". */
  center: string;
  centerLabel: string;
  unit: string;
}

/** Proportion donut for a few (≤4) parts of one whole, with a value legend so colour is never the only cue. */
export function Donut({ slices, center, centerLabel, unit }: DonutProps) {
  const t = useChartTheme();
  const reduced = useReducedMotion();
  const total = slices.reduce((s, x) => s + x.value, 0);
  const share = (v: number) => (total ? `${Math.round((v / total) * 100)}%` : '—');
  const visible = slices.filter((s) => s.value > 0);

  return (
    <div className="flex h-full flex-col items-center justify-center gap-5">
      <div className="relative h-[156px] w-[156px] shrink-0">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={[{ value: 1 }]}
              dataKey="value"
              innerRadius={56}
              outerRadius={74}
              fill={t.track}
              stroke="none"
              isAnimationActive={false}
            />
            <Pie
              data={visible}
              dataKey="value"
              nameKey="label"
              innerRadius={56}
              outerRadius={74}
              startAngle={90}
              endAngle={-270}
              paddingAngle={visible.length > 1 ? 1.5 : 0}
              cornerRadius={3}
              stroke={t.surface}
              strokeWidth={2}
              isAnimationActive={!reduced}
              animationDuration={MOTION.duration + 150}
              animationEasing={MOTION.easing}
            >
              {visible.map((s) => (
                <Cell key={s.label} fill={t[s.tone]} />
              ))}
            </Pie>
            <Tooltip
              isAnimationActive={false}
              content={({ active, payload }) => {
                const s = payload?.[0]?.payload as DonutSlice | undefined;
                if (!active || !s) return null;
                return <TooltipBox title={s.label} subtitle={s.hint} rows={[{ label: unit, value: s.value, color: t[s.tone] }, { label: 'of total', value: share(s.value) }]} />;
              }}
            />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
          <div>
            <p className="text-[26px] font-semibold leading-none tracking-tight text-ink">{center}</p>
            <p className="mt-1.5 text-[11.5px] font-medium uppercase tracking-[0.12em] text-ink-muted">{centerLabel}</p>
          </div>
        </div>
      </div>
      <ul className="w-full min-w-0 max-w-[320px] space-y-2.5">
        {slices.map((s) => (
          <li key={s.label} className="flex items-center gap-2.5 text-[13px]">
            <SeriesKey color={t[s.tone]} className="w-3" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-ink-soft">{s.label}</span>
              {s.hint && <span className="block truncate text-[11.5px] text-ink-muted">{s.hint}</span>}
            </span>
            <span className="font-semibold tabular-nums text-ink">{s.value}</span>
            <span className="w-10 text-right tabular-nums text-ink-muted">{share(s.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
