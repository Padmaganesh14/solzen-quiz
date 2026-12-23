import { useId } from 'react';
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { MOTION, useChartTheme, useReducedMotion } from './theme';
import { TooltipBox } from './ChartPanel';

export interface TrendSeries<T> {
  key: keyof T & string;
  label: string;
  /** `primary` is drawn as a line with a faint area; `strong` as a plain line. */
  tone: 'primary' | 'strong';
}

interface TrendChartProps<T> {
  data: T[];
  /** Unique key per point (two assessments can share a date). */
  idKey: keyof T & string;
  series: TrendSeries<T>[];
  xLabel: (row: T) => string;
  tooltipTitle: (row: T) => string;
  tooltipSubtitle?: (row: T) => string;
  tooltipExtra?: (row: T) => Array<{ label: string; value: string }>;
  /** Values are percentages on a fixed 0–100 axis. */
  onSelect?: (row: T) => void;
  /** A labelled horizontal guide, such as the 50% support line. */
  reference?: { y: number; label: string };
}

/** Percent-over-time chart with one shared axis (never a second y-scale), crosshair and full readout. */
export function TrendChart<T extends object>({ data, idKey, series, xLabel, tooltipTitle, tooltipSubtitle, tooltipExtra, onSelect, reference }: TrendChartProps<T>) {
  const t = useChartTheme();
  const reduced = useReducedMotion();
  const gradientId = useId().replace(/:/g, '');
  const colorOf = (tone: TrendSeries<T>['tone']) => (tone === 'primary' ? t.primary : t.strong);
  const byId = new Map(data.map((d) => [String(d[idKey]), d]));
  const single = data.length === 1;

  return (
    <ResponsiveContainer width="100%" height="100%">
      <ComposedChart
        data={data}
        margin={{ top: 12, right: 16, bottom: 0, left: 0 }}
        accessibilityLayer
        onClick={(e) => {
          const row = e?.activePayload?.[0]?.payload as T | undefined;
          if (row && onSelect) onSelect(row);
        }}
        style={{ cursor: onSelect ? 'pointer' : undefined }}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={t.primary} stopOpacity={0.18} />
            <stop offset="100%" stopColor={t.primary} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke={t.grid} />
        <XAxis
          dataKey={idKey}
          tickFormatter={(id) => {
            const row = byId.get(String(id));
            return row ? xLabel(row) : '';
          }}
          tick={{ fill: t.axis, fontSize: 12 }}
          tickLine={false}
          axisLine={{ stroke: t.grid }}
          interval="preserveStartEnd"
          minTickGap={24}
          padding={single ? { left: 40, right: 40 } : { left: 8, right: 8 }}
        />
        <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v) => `${v}%`} tick={{ fill: t.axis, fontSize: 12 }} tickLine={false} axisLine={false} width={48} />
        {reference && (
          <ReferenceLine
            y={reference.y}
            stroke={t.support}
            strokeDasharray="2 4"
            strokeWidth={1.5}
            ifOverflow="extendDomain"
            label={{ value: reference.label, position: 'insideBottomRight', fill: t.axis, fontSize: 11, dy: -4 }}
          />
        )}
        <Tooltip
          cursor={{ stroke: t.axis, strokeOpacity: 0.35, strokeWidth: 1 }}
          isAnimationActive={false}
          content={({ active, payload }) => {
            const row = payload?.[0]?.payload as T | undefined;
            if (!active || !row) return null;
            return (
              <TooltipBox
                title={tooltipTitle(row)}
                subtitle={tooltipSubtitle?.(row)}
                rows={[
                  ...series.map((s) => ({ label: s.label, value: `${Number(row[s.key]).toFixed(0)}%`, color: colorOf(s.tone) })),
                  ...(tooltipExtra?.(row) ?? []),
                ]}
              />
            );
          }}
        />
        {series.map((s) =>
          s.tone === 'primary' ? (
            <Area
              key={s.key}
              type="monotone"
              dataKey={s.key}
              name={s.label}
              stroke={t.primary}
              strokeWidth={2}
              fill={`url(#${gradientId})`}
              dot={{ r: 4, fill: t.primary, stroke: t.surface, strokeWidth: 2 }}
              activeDot={{ r: 6, fill: t.primary, stroke: t.surface, strokeWidth: 2 }}
              isAnimationActive={!reduced}
              animationDuration={MOTION.duration}
              animationEasing={MOTION.easing}
            />
          ) : (
            <Line
              key={s.key}
              type="monotone"
              dataKey={s.key}
              name={s.label}
              stroke={t.strong}
              strokeWidth={2}
              strokeDasharray="6 4"
              strokeOpacity={0.85}
              dot={{ r: 3.5, fill: t.surface, stroke: t.strong, strokeWidth: 2, strokeDasharray: '0' }}
              activeDot={{ r: 6, fill: t.strong, stroke: t.surface, strokeWidth: 2, strokeDasharray: '0' }}
              isAnimationActive={!reduced}
              animationDuration={MOTION.duration}
              animationEasing={MOTION.easing}
            />
          ),
        )}
      </ComposedChart>
    </ResponsiveContainer>
  );
}
