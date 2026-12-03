import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, LabelList, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowRight, ArrowDownRight, ArrowUpRight, BookOpen, CalendarClock, CheckCircle2, ClipboardList, Clock, Sparkles, Target, Trophy, type LucideIcon } from 'lucide-react';
import { AXIS_TEXT, ChartFrame, ChartTooltip, GRID, SERIES, Segmented } from '@/components/charts';
import { Badge, Button, EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime } from '@/lib/format';
import type { MasteryRow } from '@portal/shared';
import type { Progress } from '@/features/common/ProgressView';
import { MasteryList } from '@/features/common/Mastery';
import { GamificationStrip, MissionsPanel, useGamification } from './gamification';
import { LearningStrip } from './learning';

/* --------------------------------- Data ---------------------------------- */

interface QuizItem { id: string; title: string; subjectName?: string; startAt: string; dueAt: string; questionCount: number; durationMinutes: number | null; status: string; attemptsUsed: number; maxAttempts: number }
interface Overview {
  counts: { assigned: number; pending: number; completed: number; upcoming: number };
  average: number | null;
  deadlines: QuizItem[];
  recent: Array<{ attemptId: string; title?: string; percentage: number; submittedAt: string }>;
  revisionTopics: string[];
}

const DAY = 86_400_000;
const STATUS_COLORS = { completed: SERIES[0], todo: SERIES[1], overdue: '#B4232C' } as const;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const dayKey = (d: Date) => startOfDay(d).toISOString();
const shortDay = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const longToday = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

function relativeDue(iso: string) {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'Overdue';
  const h = Math.round(ms / 3_600_000);
  if (h < 1) return 'Due within the hour';
  if (h < 24) return `Due in ${h} hour${h === 1 ? '' : 's'}`;
  const d = Math.round(ms / DAY);
  return d === 1 ? 'Due tomorrow' : `Due in ${d} days`;
}

/** "3h 20m", "45m" or "0m". */
function formatStudy(seconds: number) {
  const m = Math.round(seconds / 60);
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}

function greeting(now = new Date()) {
  const h = now.getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

type Range = '30' | '90' | 'all';

/** Averages submitted scores per day (short ranges) or per week (long ranges). */
function performanceSeries(timeline: Progress['timeline'], range: Range) {
  const now = Date.now();
  const points = timeline.filter((t) => range === 'all' || new Date(t.date).getTime() >= now - Number(range) * DAY);
  if (!points.length) return { rows: [], unit: 'day' as const };
  const span = (now - new Date(points[0].date).getTime()) / DAY;
  const unit = span > 45 ? ('week' as const) : ('day' as const);
  const buckets = new Map<string, { date: Date; scores: number[] }>();
  for (const p of points) {
    const d = startOfDay(new Date(p.date));
    if (unit === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // Monday
    const key = d.toISOString();
    const b = buckets.get(key) ?? { date: d, scores: [] };
    b.scores.push(p.percentage);
    buckets.set(key, b);
  }
  const rows = [...buckets.values()]
    .sort((a, b) => a.date.getTime() - b.date.getTime())
    .map((b) => ({ t: b.date.getTime(), label: (unit === 'week' ? 'Week of ' : '') + shortDay.format(b.date), short: shortDay.format(b.date), score: Math.round(avg(b.scores)! * 10) / 10, quizzes: b.scores.length }));
  return { rows, unit };
}

/** Average score per subject, best first. */
function subjectSeries(timeline: Progress['timeline']) {
  const by = new Map<string, number[]>();
  for (const t of timeline) by.set(t.subject ?? 'General', [...(by.get(t.subject ?? 'General') ?? []), t.percentage]);
  return [...by.entries()].map(([subject, s]) => ({ subject, score: Math.round(avg(s)! * 10) / 10, quizzes: s.length })).sort((a, b) => b.score - a.score);
}

/** Quizzes submitted on each of the last seven days, ending today. */
function activitySeries(timeline: Progress['timeline']) {
  const today = startOfDay(new Date());
  const counts = new Map<string, number>();
  for (const t of timeline) counts.set(dayKey(new Date(t.date)), (counts.get(dayKey(new Date(t.date))) ?? 0) + 1);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today.getTime() - (6 - i) * DAY);
    return { day: i === 6 ? 'Today' : weekday.format(d), date: shortDay.format(d), quizzes: counts.get(d.toISOString()) ?? 0 };
  });
}

/** Last-30-days average vs the 30 days before, only when both windows have at least two quizzes. */
function scoreTrend(timeline: Progress['timeline']) {
  const now = Date.now();
  const recent = timeline.filter((t) => new Date(t.date).getTime() >= now - 30 * DAY).map((t) => t.percentage);
  const prior = timeline.filter((t) => {
    const at = new Date(t.date).getTime();
    return at < now - 30 * DAY && at >= now - 60 * DAY;
  }).map((t) => t.percentage);
  if (recent.length < 2 || prior.length < 2) return null;
  return avg(recent)! - avg(prior)!;
}

/* ------------------------------ Components ------------------------------- */

type Tone = 'forest' | 'gold' | 'neutral' | 'danger';
const ICON_TONE: Record<Tone, string> = {
  forest: 'bg-forest-50 text-forest',
  gold: 'bg-gold-50 text-gold-600',
  neutral: 'bg-ivory text-ink-soft',
  danger: 'bg-danger-50 text-danger',
};

function KpiCard({ label, value, icon: Icon, tone, context, trend, loading, to }: { label: string; value: ReactNode; icon: LucideIcon; tone: Tone; context?: ReactNode; trend?: ReactNode; loading?: boolean; to?: string }) {
  const body = (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] font-medium text-ink-muted">{label}</p>
        <span className={clsx('grid h-8 w-8 place-items-center rounded-lg', ICON_TONE[tone])}>
          <Icon className="h-4 w-4" aria-hidden />
        </span>
      </div>
      {loading ? (
        <>
          <Skeleton className="mt-3 h-8 w-16" />
          <Skeleton className="mt-2 h-3.5 w-32" />
        </>
      ) : (
        <>
          <div className="mt-2 flex items-baseline gap-2">
            <p className="text-[30px] font-semibold leading-none tracking-tight tabular-nums text-ink">{value}</p>
            {trend}
          </div>
          {context && <p className="mt-2 truncate text-[12.5px] text-ink-muted">{context}</p>}
        </>
      )}
    </>
  );
  const cls = 'surface block p-4 shadow-card transition-[border-color,box-shadow] duration-150 sm:p-5';
  return to ? (
    <Link to={to} className={clsx(cls, 'hover:border-forest-500/30 hover:shadow-soft')}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

function Trend({ delta }: { delta: number }) {
  const up = delta >= 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={clsx('inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[12px] font-semibold tabular-nums', up ? 'bg-success-50 text-success' : 'bg-danger-50 text-danger')} title="Last 30 days compared with the 30 days before">
      <Icon className="h-3.5 w-3.5" aria-hidden />
      <span className="sr-only">{up ? 'Up' : 'Down'}</span>
      {Math.abs(delta).toFixed(1)} pts
    </span>
  );
}

function PerformanceChart({ timeline }: { timeline: Progress['timeline'] }) {
  const spanDays = timeline.length ? (Date.now() - new Date(timeline[0].date).getTime()) / DAY : 0;
  const ranges = [
    { value: '30' as const, label: '30 days' },
    ...(spanDays > 30 ? [{ value: '90' as const, label: '90 days' }] : []),
    ...(spanDays > 90 ? [{ value: 'all' as const, label: 'All time' }] : []),
  ];
  const [range, setRange] = useState<Range>(spanDays > 30 ? '90' : 'all');
  const effective = ranges.some((r) => r.value === range) ? range : ranges.length === 1 ? 'all' : range;
  const { rows, unit } = useMemo(() => performanceSeries(timeline, effective), [timeline, effective]);
  return (
    <ChartFrame
      title="Learning performance"
      description={`Average score per ${unit}${rows.length ? `, ${rows.reduce((s, r) => s + r.quizzes, 0)} quizzes` : ''}`}
      controls={ranges.length > 1 ? <Segmented label="Date range" value={effective} options={ranges} onChange={setRange} /> : undefined}
      rows={rows}
      columns={[
        { header: unit === 'week' ? 'Week' : 'Date', cell: (r) => r.label },
        { header: 'Quizzes', cell: (r) => r.quizzes, align: 'right' },
        { header: 'Average', cell: (r) => `${r.score}%`, align: 'right' },
      ]}
      empty={<EmptyState icon={Target} title="No scores yet" description="Your average score will be charted here once you complete a quiz." />}
      className="lg:col-span-2"
    >
      <div className="h-[260px]" role="img" aria-label={`Line chart of your average score by ${unit}. Use the table view for exact values.`}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={rows} margin={{ top: 10, right: 12, bottom: 0, left: -14 }}>
            <defs>
              <linearGradient id="perf-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={SERIES[0]} stopOpacity={0.14} />
                <stop offset="100%" stopColor={SERIES[0]} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke={GRID} />
            {/* A real time scale, so gaps between quizzes are shown at their true length. */}
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={['dataMin', 'dataMax']}
              padding={{ left: 8, right: 8 }}
              tickFormatter={(t: number) => shortDay.format(new Date(t))}
              tick={{ fill: AXIS_TEXT, fontSize: 12 }}
              axisLine={{ stroke: GRID }}
              tickLine={false}
              minTickGap={28}
            />
            <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v) => `${v}%`} tick={{ fill: AXIS_TEXT, fontSize: 12 }} axisLine={false} tickLine={false} />
            <Tooltip cursor={{ stroke: GRID }} content={<ChartTooltip unit="%" formatX={(t) => rows.find((r) => String(r.t) === t)?.label ?? t} />} />
            <Area
              type="monotone"
              dataKey="score"
              name="Average score"
              stroke={SERIES[0]}
              strokeWidth={2}
              fill="url(#perf-fill)"
              dot={{ r: 4, fill: SERIES[0], stroke: '#fff', strokeWidth: 2 }}
              activeDot={{ r: 6, stroke: '#fff', strokeWidth: 2 }}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </ChartFrame>
  );
}

function CompletionDonut({ completion }: { completion: Progress['completion'] }) {
  const todo = completion.pending;
  const segments = [
    { key: 'completed', label: 'Completed', value: completion.completed, color: STATUS_COLORS.completed, icon: CheckCircle2 },
    { key: 'todo', label: 'To do', value: todo, color: STATUS_COLORS.todo, icon: Clock },
    { key: 'overdue', label: 'Missed', value: completion.overdue, color: STATUS_COLORS.overdue, icon: CalendarClock },
  ];
  const total = completion.assigned;
  const pct = total ? Math.round((completion.completed / total) * 100) : 0;
  const nonZero = segments.filter((s) => s.value > 0);
  return (
    <ChartFrame
      title="Completion"
      description="Quizzes that have opened for you"
      rows={total ? segments : []}
      columns={[
        { header: 'Status', cell: (r) => r.label },
        { header: 'Quizzes', cell: (r) => r.value, align: 'right' },
      ]}
      empty={<EmptyState icon={ClipboardList} title="No quizzes yet" description="Assigned quizzes will appear here." />}
    >
      <div className="flex h-full flex-col items-center justify-center gap-4">
        <div className="relative h-[176px] w-[176px]" role="img" aria-label={`${pct}% of opened quizzes completed: ${segments.map((s) => `${s.label} ${s.value}`).join(', ')}`}>
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie data={nonZero} dataKey="value" nameKey="label" innerRadius={60} outerRadius={84} startAngle={90} endAngle={-270} stroke="#fff" strokeWidth={2} isAnimationActive={false}>
                {nonZero.map((s) => (
                  <Cell key={s.key} fill={s.color} />
                ))}
              </Pie>
              <Tooltip content={({ active, payload }) => (active && payload?.[0] ? <div className="rounded-lg border border-line bg-white px-3 py-1.5 text-[12.5px] shadow-soft"><span className="font-medium text-ink">{payload[0].name}</span>: <span className="tabular-nums">{payload[0].value}</span></div> : null)} />
            </PieChart>
          </ResponsiveContainer>
          <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
            <div>
              <p className="text-[26px] font-semibold leading-none tabular-nums text-ink">{pct}%</p>
              <p className="mt-1 text-[11.5px] text-ink-muted">completed</p>
            </div>
          </div>
        </div>
        <ul className="w-full space-y-1.5">
          {segments.map((s) => (
            <li key={s.key} className="flex items-center justify-between text-[13px]">
              <span className="flex items-center gap-2 text-ink-soft">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: s.color }} aria-hidden />
                {s.label}
              </span>
              <span className="font-medium tabular-nums text-ink">{s.value}</span>
            </li>
          ))}
        </ul>
      </div>
    </ChartFrame>
  );
}

function SubjectChart({ timeline }: { timeline: Progress['timeline'] }) {
  const rows = useMemo(() => subjectSeries(timeline), [timeline]);
  const height = Math.max(120, rows.length * 44 + 24);
  return (
    <ChartFrame
      title="Subject performance"
      description="Average score by subject, highest first"
      rows={rows}
      columns={[
        { header: 'Subject', cell: (r) => r.subject },
        { header: 'Quizzes', cell: (r) => r.quizzes, align: 'right' },
        { header: 'Average', cell: (r) => `${r.score}%`, align: 'right' },
      ]}
      empty={<EmptyState icon={BookOpen} title="No subject scores yet" />}
    >
      <div style={{ height }} role="img" aria-label="Bar chart of average score per subject. Use the table view for exact values.">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 44, bottom: 0, left: 0 }} barCategoryGap={12}>
            <CartesianGrid horizontal={false} stroke={GRID} />
            <XAxis type="number" domain={[0, 100]} ticks={[0, 50, 100]} tickFormatter={(v) => `${v}%`} tick={{ fill: AXIS_TEXT, fontSize: 12 }} axisLine={false} tickLine={false} />
            <YAxis type="category" dataKey="subject" width={104} tick={{ fill: '#4E5A56', fontSize: 13 }} axisLine={false} tickLine={false} />
            <Tooltip cursor={{ fill: 'rgba(16,63,53,0.04)' }} content={<ChartTooltip unit="%" />} />
            <Bar dataKey="score" name="Average score" fill={SERIES[0]} maxBarSize={20} radius={[0, 4, 4, 0]} isAnimationActive={false}>
              <LabelList dataKey="score" position="right" formatter={(v: unknown) => `${Math.round(Number(v))}%`} style={{ fill: '#182B27', fontSize: 12.5, fontWeight: 600 }} />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </ChartFrame>
  );
}

function ActivityChart({ timeline }: { timeline: Progress['timeline'] }) {
  const rows = useMemo(() => activitySeries(timeline), [timeline]);
  const total = rows.reduce((s, r) => s + r.quizzes, 0);
  return (
    <ChartFrame
      title="This week’s activity"
      description={total ? `${total} quiz${total === 1 ? '' : 'zes'} completed in the last 7 days` : 'No quizzes completed in the last 7 days'}
      rows={rows}
      columns={[
        { header: 'Day', cell: (r) => `${r.day} (${r.date})` },
        { header: 'Quizzes', cell: (r) => r.quizzes, align: 'right' },
      ]}
    >
      <div className="h-[200px]" role="img" aria-label="Bar chart of quizzes completed per day over the last seven days. Use the table view for exact values.">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 16, right: 4, bottom: 0, left: -24 }} barCategoryGap="30%">
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis dataKey="day" tick={{ fill: AXIS_TEXT, fontSize: 12 }} axisLine={{ stroke: GRID }} tickLine={false} />
            <YAxis allowDecimals={false} domain={[0, (max: number) => Math.max(2, max)]} tick={{ fill: AXIS_TEXT, fontSize: 12 }} axisLine={false} tickLine={false} />
            <Tooltip cursor={{ fill: 'rgba(16,63,53,0.04)' }} content={<ChartTooltip unit="" formatX={(d) => `${d} · ${rows.find((r) => r.day === d)?.date ?? ''}`} />} />
            <Bar dataKey="quizzes" name="Quizzes" fill={SERIES[0]} maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false}>
              <LabelList dataKey="quizzes" position="top" formatter={(v: unknown) => (Number(v) > 0 ? String(v) : '')} style={{ fill: '#182B27', fontSize: 12, fontWeight: 600 }} />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </ChartFrame>
  );
}

const STATUS_BADGE: Record<string, { label: string; tone: 'gold' | 'warning' | 'forest' }> = {
  available: { label: 'To do', tone: 'gold' },
  in_progress: { label: 'In progress', tone: 'warning' },
};

function DeadlineList({ items, upcoming }: { items: QuizItem[]; upcoming: QuizItem[] }) {
  return (
    <section className="surface shadow-card lg:col-span-2">
      <header className="flex items-center justify-between px-5 pb-2 pt-4">
        <div>
          <h2 className="text-[15px] font-semibold">Upcoming deadlines</h2>
          <p className="mt-0.5 text-[13px] text-ink-muted">Quizzes you can take now, soonest first</p>
        </div>
        <Link to="/student/quizzes" className="text-[13px] font-medium text-forest hover:underline">
          All quizzes
        </Link>
      </header>
      {items.length ? (
        <ul className="divide-y divide-line px-2 pb-2">
          {items.map((q) => {
            const soon = new Date(q.dueAt).getTime() - Date.now() < 2 * DAY;
            const badge = STATUS_BADGE[q.status] ?? { label: q.status, tone: 'forest' as const };
            return (
              <li key={q.id}>
                <Link to={`/student/quizzes/${q.id}`} className="group flex items-center gap-4 rounded-lg px-3 py-3 transition-colors hover:bg-forest-50/60">
                  <span className={clsx('grid h-10 w-10 shrink-0 place-items-center rounded-lg', soon ? 'bg-gold-50 text-gold-600' : 'bg-forest-50 text-forest')}>
                    <ClipboardList className="h-[18px] w-[18px]" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-ink">{q.title}</p>
                    <p className="truncate text-[12.5px] text-ink-muted">
                      {q.subjectName} · {q.questionCount} questions{q.durationMinutes ? ` · ${q.durationMinutes} min` : ''}
                    </p>
                    {/* On narrow screens the due date moves under the title instead of disappearing. */}
                    <p className={clsx('truncate text-[12.5px] font-medium sm:hidden', soon ? 'text-gold-600' : 'text-ink-soft')}>{relativeDue(q.dueAt)} · {formatDateTime(q.dueAt)}</p>
                  </div>
                  <div className="hidden shrink-0 text-right sm:block">
                    <p className={clsx('text-[13px] font-medium', soon ? 'text-gold-600' : 'text-ink-soft')}>{relativeDue(q.dueAt)}</p>
                    <p className="text-[12px] text-ink-muted">{formatDateTime(q.dueAt)}</p>
                  </div>
                  <Badge tone={badge.tone}>{badge.label}</Badge>
                  <ArrowRight className="hidden h-4 w-4 shrink-0 text-ink-muted transition-transform group-hover:translate-x-0.5 sm:block" aria-hidden />
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState icon={CheckCircle2} title="You’re all caught up" description="New quizzes from your teachers will appear here." />
      )}
      {upcoming.length > 0 && (
        <div className="border-t border-line px-5 py-3">
          <p className="mb-1.5 text-[13px] font-semibold text-ink">Opening soon</p>
          <ul className="space-y-1">
            {upcoming.slice(0, 3).map((q) => (
              <li key={q.id}>
                <Link to={`/student/quizzes/${q.id}`} className="flex items-center justify-between gap-3 rounded-md py-1 text-[13px] hover:text-forest">
                  <span className="min-w-0 truncate text-ink-soft">{q.title}{q.durationMinutes ? ` · ${q.durationMinutes} min` : ''}</span>
                  <span className="shrink-0 tabular-nums text-ink-muted">Opens {formatDateTime(q.startAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** Topic mastery from graded quizzes: the topics that most need work first. */
function MasteryCard({ className }: { className?: string }) {
  const q = useQuery({ queryKey: ['student', 'mastery'], queryFn: () => api.get<{ items: MasteryRow[]; weakTopics: MasteryRow[] }>('/student/mastery') });
  const rows = q.data?.items.filter((r) => r.answered > 0) ?? [];
  const mastered = rows.filter((r) => r.level === 'mastered').length;
  const focus = [...rows].sort((a, b) => a.mastery - b.mastery).slice(0, 4);
  return (
    <section className={clsx('surface flex flex-col shadow-card', className)}>
      <header className="flex items-start justify-between gap-3 px-5 pb-2 pt-4">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold">Topic mastery</h2>
          <p className="mt-0.5 text-[13px] text-ink-muted">
            {rows.length ? `${mastered} of ${rows.length} topics mastered · weakest first` : 'From your graded quizzes'}
          </p>
        </div>
        <Link to="/student/progress" className="shrink-0 text-[13px] font-medium text-forest hover:underline">Progress</Link>
      </header>
      <div className="px-5 pb-4">
        {q.isLoading ? <Skeleton className="h-40" /> : q.error ? (
          <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} />
        ) : (
          <MasteryList rows={focus} />
        )}
      </div>
    </section>
  );
}

function RecentResults({ recent, revisionTopics }: { recent: Overview['recent']; revisionTopics: string[] }) {
  return (
    <section className="surface flex flex-col shadow-card">
      <header className="px-5 pb-2 pt-4">
        <h2 className="text-[15px] font-semibold">Recent results</h2>
      </header>
      {recent.length ? (
        <ul className="divide-y divide-line px-2">
          {recent.slice(0, 4).map((r) => (
            <li key={r.attemptId}>
              <Link to={`/student/results/${r.attemptId}`} className="flex items-center justify-between gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-forest-50/60">
                <div className="min-w-0">
                  <p className="truncate text-[14px] font-medium text-ink">{r.title}</p>
                  <p className="text-[12px] text-ink-muted">{formatDate(r.submittedAt)}</p>
                </div>
                <span className={clsx('shrink-0 rounded-md px-2 py-0.5 text-[13px] font-semibold tabular-nums', r.percentage >= 75 ? 'bg-success-50 text-success' : r.percentage >= 50 ? 'bg-ivory text-ink' : 'bg-gold-50 text-gold-600')}>
                  {Math.round(r.percentage)}%
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState icon={Trophy} title="No results yet" />
      )}
      <div className="mt-auto border-t border-line px-5 py-4">
        <p className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-ink">
          <Sparkles className="h-3.5 w-3.5 text-gold-600" aria-hidden /> Suggested revision
        </p>
        {revisionTopics.length ? (
          <div className="flex flex-wrap gap-1.5">
            {revisionTopics.map((t) => (
              <Badge key={t} tone="gold">
                {t}
              </Badge>
            ))}
          </div>
        ) : (
          <p className="text-[12.5px] text-ink-muted">Topics where you score below 60% will appear here.</p>
        )}
      </div>
    </section>
  );
}

/* --------------------------------- Page ---------------------------------- */

export function StudentDashboard() {
  const { user } = useAuth();
  const overview = useQuery({ queryKey: ['student', 'overview'], queryFn: () => api.get<Overview>('/student/overview') });
  const progressQ = useQuery({ queryKey: ['student', 'progress'], queryFn: () => api.get<{ progress: Progress }>('/student/progress') });
  // Same query as My quizzes; used for the quizzes that have not opened yet.
  const quizzesQ = useQuery({ queryKey: ['student', 'quizzes'], queryFn: () => api.get<{ items: QuizItem[] }>('/student/quizzes') });
  const gamification = useGamification();
  const upcoming = (quizzesQ.data?.items ?? []).filter((q) => q.status === 'upcoming').sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime());
  const missions = gamification.data?.enabled ? gamification.data.missions : [];
  const o = overview.data;
  const p = progressQ.data?.progress;
  const loading = overview.isLoading || progressQ.isLoading;
  const error = overview.error ?? progressQ.error;

  const firstName = user?.fullName.split(' ')[0] ?? '';
  const next = o?.deadlines[0];
  const completionPct = p && p.completion.assigned ? Math.round((p.completion.completed / p.completion.assigned) * 100) : null;
  const trend = p ? scoreTrend(p.timeline) : null;

  const summary = !o
    ? ''
    : o.counts.pending === 0
      ? 'You’re all caught up. Nice work.'
      : `You have ${o.counts.pending} quiz${o.counts.pending === 1 ? '' : 'zes'} to do${next ? `; the next is ${relativeDue(next.dueAt).toLowerCase()}` : ''}.`;

  return (
    <div className="min-w-0 space-y-6">
      <section className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-ink-muted">
            {longToday.format(new Date())}
            {user?.institutionName ? ` · ${user.institutionName}` : ''}
          </p>
          <h1 className="mt-1 font-display text-[28px] font-semibold leading-tight tracking-[-0.01em] sm:text-[32px]">
            {greeting()}, {firstName}
          </h1>
          <p className="mt-1.5 text-[14.5px] text-ink-soft">{loading ? <Skeleton className="h-4 w-72" /> : summary}</p>
        </div>
        {next && (
          <Link to={`/student/quizzes/${next.id}`} className="min-w-0 shrink-0 sm:max-w-[45%]">
            <Button size="lg" className="group w-full min-w-0">
              <span className="truncate">{next.status === 'in_progress' ? 'Resume' : 'Start'} {next.title.length > 28 ? 'next quiz' : next.title}</span>
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
            </Button>
          </Link>
        )}
      </section>

      {error ? (
        <ErrorState message={errorMessage(error)} onRetry={() => { overview.refetch(); progressQ.refetch(); }} />
      ) : (
        <>
          <GamificationStrip />
          <LearningStrip />
          <section aria-label="Mastery and missions" className={clsx('grid items-stretch gap-4 [&>*]:min-w-0', missions.length > 0 && 'lg:grid-cols-2')}>
            <MasteryCard />
            {missions.length > 0 && <MissionsPanel missions={missions} />}
          </section>
          <section aria-label="Summary" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4 [&>*]:min-w-0">
            <KpiCard
              label="Quizzes completed"
              value={p?.completion.completed ?? 0}
              icon={CheckCircle2}
              tone="forest"
              loading={loading}
              to="/student/quizzes"
              context={p && p.completion.assigned ? `${completionPct}% of ${p.completion.assigned} opened · ${o?.counts.pending ?? 0} to do` : 'No quizzes opened yet'}
            />
            <KpiCard
              label="Average score"
              value={p?.average !== null && p?.average !== undefined ? `${Math.round(p.average)}%` : '—'}
              icon={Target}
              tone="forest"
              loading={loading}
              trend={trend !== null ? <Trend delta={trend} /> : undefined}
              context={p?.timeline.length ? `Across ${p.timeline.length} submitted attempt${p.timeline.length === 1 ? '' : 's'}` : 'Complete a quiz to see your average'}
            />
            <KpiCard
              label="Accuracy"
              value={p?.accuracy !== null && p?.accuracy !== undefined ? `${Math.round(p.accuracy)}%` : '—'}
              icon={CheckCircle2}
              tone="gold"
              loading={loading}
              context={p?.answers && p.answers.correct + p.answers.incorrect ? `${p.answers.correct} of ${p.answers.correct + p.answers.incorrect} answers correct` : 'Answer some questions to see it'}
            />
            <KpiCard
              label="Study time"
              value={formatStudy(p?.studySeconds ?? 0)}
              icon={Clock}
              tone="neutral"
              loading={loading}
              context={p?.studySecondsWeek ? `${formatStudy(p.studySecondsWeek)} this week, in quizzes` : 'Time spent in quizzes'}
            />
          </section>

          {loading || !p || !o ? (
            <div className="grid gap-4 lg:grid-cols-3">
              <Skeleton className="h-[340px] lg:col-span-2" />
              <Skeleton className="h-[340px]" />
            </div>
          ) : (
            <>
              <section aria-label="Analytics" className="grid gap-4 lg:grid-cols-3 [&>*]:min-w-0">
                <PerformanceChart timeline={p.timeline} />
                <CompletionDonut completion={p.completion} />
              </section>
              <section className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
                <SubjectChart timeline={p.timeline} />
                <ActivityChart timeline={p.timeline} />
              </section>
              <section className="grid items-start gap-4 lg:grid-cols-3 [&>*]:min-w-0">
                <DeadlineList items={o.deadlines} upcoming={upcoming} />
                <RecentResults recent={o.recent} revisionTopics={o.revisionTopics} />
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
}
