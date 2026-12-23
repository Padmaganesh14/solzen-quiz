import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { CheckCircle2, FileText, Flame, LineChart, Star, Target, type LucideIcon } from 'lucide-react';
import { ErrorState, Skeleton } from '@/components/ui';
import type { Progress } from '@/features/common/ProgressView';
import { errorMessage } from '@/lib/api';
import { formatDate, num } from '@/lib/format';
import { useGamification } from '../gamification';
import { formatStudy, useNow, useProgress, weekActivity } from './data';
import { Empty, Meter, Panel, Section } from './parts';

const GOLD = '#D8B66A';
const TEAL = '#5F9F9C';
const SURFACE = '#142A35';
const GRID = '#29464F';
const AXIS = '#B0B7BF';
const RECENT = 10;
const shortDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const calm = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

function Stat({ icon: Icon, label, value, gold, children }: { icon: LucideIcon; label: string; value: ReactNode; gold?: boolean; children?: ReactNode }) {
  return (
    <div className="s-card flex min-w-0 items-center gap-4 p-4">
      <span className={`s-chip-icon s-chip-round h-12 w-12 ${gold ? 's-chip-gold' : ''}`}><Icon className="h-[22px] w-[22px]" fill="currentColor" fillOpacity={0.25} aria-hidden /></span>
      <div className="min-w-0 flex-1">
        <p className="s-muted text-[13px]">{label}</p>
        <p className="s-gold mt-0.5 text-[24px] font-semibold leading-tight tracking-tight">{value}</p>
        <div className="s-muted mt-1 text-[13px]">{children}</div>
      </div>
    </div>
  );
}

/** Overall progress, XP and level, streak and accuracy. With gamification off, the average score replaces XP and streak. */
export function LearningProgress() {
  const g = useGamification();
  const q = useProgress();
  const p = q.data?.progress;
  const game = g.data?.enabled ? g.data : null;
  const done = p?.completion.assigned ? Math.round((p.completion.completed / p.completion.assigned) * 100) : null;
  const answered = p?.answers ? p.answers.correct + p.answers.incorrect : 0;
  return (
    <Section icon={LineChart} id="learning-progress" title="Learning progress" link={{ to: '/student/progress', label: 'Full progress' }}>
      {g.isLoading || q.isLoading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-busy>{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28" />)}</div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {p && (
            <Stat icon={CheckCircle2} label="Overall progress" value={done === null ? '—' : `${done}%`}>
              {done !== null && <Meter className="mb-1.5 mt-2" value={p.completion.completed} max={p.completion.assigned} label="Quizzes completed" />}
              {done === null ? 'No quizzes opened yet' : `${p.completion.completed} of ${p.completion.assigned} opened quizzes completed`}
            </Stat>
          )}
          {game && (
            <>
              <Stat icon={Star} gold label={`Level ${game.level.level}`} value={`${num(game.level.xpTotal)} XP`}>
                <Meter gold className="mb-1.5 mt-2" value={game.level.xpIntoLevel} max={game.level.xpForNextLevel} label={`XP toward level ${game.level.level + 1}`} />
                <span>{num(game.level.xpIntoLevel)} / {num(game.level.xpForNextLevel)}</span> XP to level {game.level.level + 1}
              </Stat>
              <Stat icon={Flame} gold label="Streak" value={`${game.streak.current} day${game.streak.current === 1 ? '' : 's'}`}>
                {game.streak.activeToday ? 'You practised today' : game.streak.atRisk ? 'Practise today to keep it going' : 'Practise today to start one'}
              </Stat>
            </>
          )}
          {g.error && <div className="s-card sm:col-span-2 xl:col-span-3"><ErrorState message={errorMessage(g.error)} onRetry={() => g.refetch()} /></div>}
          {p ? (
            <>
              <Stat icon={Target} label="Quiz accuracy" value={p.accuracy === null || p.accuracy === undefined ? '—' : `${Math.round(p.accuracy)}%`}>
                {answered ? `${p.answers!.correct} of ${answered} answers correct` : 'Answer some questions to see this'}
              </Stat>
              {g.data && !g.data.enabled && <Stat icon={LineChart} label="Average score" value={p.average === null ? '—' : `${Math.round(p.average)}%`}>Across submitted quizzes</Stat>}
            </>
          ) : (
            <div className="s-card"><ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} /></div>
          )}
        </div>
      )}
      <Charts />
    </Section>
  );
}

function ScoreTrend({ timeline }: { timeline: Progress['timeline'] }) {
  const rows = timeline.slice(-RECENT).map((t, i) => ({ i, title: t.title, date: t.date, score: Math.round(t.percentage) }));
  return (
    <Panel title="Score trend" note={rows.length ? `Your last ${rows.length} submitted attempt${rows.length === 1 ? '' : 's'}, oldest to newest` : undefined} className="md:col-span-2 xl:col-span-1">
      {!rows.length ? (
        <Empty small title="No scores yet">Your scores will be charted after your first quiz.</Empty>
      ) : (
        <>
          <div className="h-[220px]" aria-hidden>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={rows} margin={{ top: 10, right: 10, bottom: 0, left: -14 }} accessibilityLayer={false}>
                <defs>
                  <linearGradient id="s-score" x1="0" y1="0" x2="0" y2="1"><stop stopColor={GOLD} stopOpacity={0.24} /><stop offset="1" stopColor={GOLD} stopOpacity={0} /></linearGradient>
                </defs>
                <CartesianGrid vertical={false} stroke={GRID} />
                <XAxis dataKey="i" tickFormatter={(i: number) => (rows[i] ? shortDate.format(new Date(rows[i].date)) : '')} tick={{ fill: AXIS, fontSize: 12 }} axisLine={{ stroke: GRID }} tickLine={false} minTickGap={24} padding={{ left: 10, right: 10 }} />
                <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v: number) => `${v}%`} tick={{ fill: AXIS, fontSize: 12 }} axisLine={false} tickLine={false} />
                <Tooltip
                  cursor={{ stroke: '#5F93A0' }}
                  content={({ active, payload }) => {
                    const r = active ? (payload?.[0]?.payload as (typeof rows)[number] | undefined) : undefined;
                    return r ? (
                      <div className="s-tip px-3 py-2 text-[13px]"><p className="max-w-[220px] font-medium">{r.title}</p><p className="s-muted">{formatDate(r.date)}</p><p className="mt-0.5 font-semibold">{r.score}%</p></div>
                    ) : null;
                  }}
                />
                <Area dataKey="score" stroke={GOLD} strokeWidth={2.5} fill="url(#s-score)" dot={{ r: 4, fill: GOLD, stroke: SURFACE, strokeWidth: 2, fillOpacity: 1 }} activeDot={{ r: 6, stroke: SURFACE, strokeWidth: 2 }} isAnimationActive={!calm()} animationDuration={500} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <ol className="sr-only">{rows.map((r) => <li key={r.i}>{r.title}, {formatDate(r.date)}: {r.score}%</li>)}</ol>
        </>
      )}
    </Panel>
  );
}

function Subjects({ subjects }: { subjects: Progress['subjects'] }) {
  const rows = [...subjects].sort((a, b) => b.accuracy - a.accuracy);
  return (
    <Panel title="Subject performance" note="Share of all questions answered correctly">
      {!rows.length ? (
        <Empty small title="No subjects yet">Each subject appears after its first quiz.</Empty>
      ) : (
        <>
          <ul className="space-y-3">
            {rows.slice(0, 5).map((s) => (
              <li key={s.name}>
                <div className="mb-1.5 flex justify-between gap-3 text-[14px]"><span className="truncate">{s.name}</span><span className="font-semibold tabular-nums">{Math.round(s.accuracy)}%</span></div>
                <Meter value={s.accuracy} label={`${s.name} accuracy`} />
              </li>
            ))}
          </ul>
          {rows.length > 5 && <Link to="/student/progress" className="s-link mt-4 text-[13.5px]">All {rows.length} subjects</Link>}
        </>
      )}
    </Panel>
  );
}

function Week({ p }: { p: Progress }) {
  const days = weekActivity(p.timeline, useNow());
  const max = Math.max(1, ...days.map((d) => d.count));
  const total = days.reduce((s, d) => s + d.count, 0);
  return (
    <Panel title="Recent learning activity" note={total ? `${total} quiz${total === 1 ? '' : 'zes'} submitted in 7 days${p.studySecondsWeek ? `, ${formatStudy(p.studySecondsWeek)} in total` : ''}` : 'Quizzes submitted in the last 7 days'}>
      {!total ? (
        <Empty small title="A quiet week so far">Finish a quiz to start filling this in.</Empty>
      ) : (
        <ol className="mt-auto grid h-[200px] grid-cols-7 gap-2">
          {days.map((d) => (
            <li key={d.date} title={`${d.date}: ${d.count} submitted`} className="flex min-w-0 flex-col items-center justify-end">
              <span className="sr-only">{d.date}: {d.count} submitted</span>
              <span aria-hidden className="text-[13px] font-semibold">{d.count || ''}</span>
              <span aria-hidden className="s-bar mt-1 w-full max-w-[30px]" style={{ height: d.count ? `${(d.count / max) * 140}px` : 3, background: d.count ? TEAL : GRID }} />
              <span aria-hidden className="s-muted mt-2 text-[12px]">{d.label}</span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

/** Charts for the learning-progress section. The figures above already report a failed load. */
function Charts() {
  const q = useProgress();
  const p = q.data?.progress;
  if (q.isLoading) return <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-busy>{[0, 1, 2].map((i) => <Skeleton key={i} className="h-[320px]" />)}</div>;
  if (!p) return null;
  return (
    <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
      <ScoreTrend timeline={p.timeline} />
      <Subjects subjects={p.subjects} />
      <Week p={p} />
    </div>
  );
}

export function RecentResults() {
  const q = useProgress();
  const rows = [...(q.data?.progress.timeline ?? [])].reverse().slice(0, 5);
  return (
    <Panel level={2} icon={FileText} title="Recent results" link={rows.length ? { to: '/student/progress', label: 'View all' } : undefined}>
      {q.isLoading ? <Skeleton className="h-48" /> : q.error ? <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : !rows.length ? (
        <Empty small title="No results yet">Your marks appear here after each quiz.</Empty>
      ) : (
        <ul className="s-rows -mx-2">
          {rows.map((r) => (
            <li key={r.attemptId}>
              <Link to={`/student/results/${r.attemptId}`} className="s-row flex items-center justify-between gap-3 px-2 py-2.5">
                <span className="min-w-0"><span className="block truncate text-[14.5px] font-medium">{r.title}</span><span className="s-muted block truncate text-[12.5px]">{r.subject ? `${r.subject} · ` : ''}{formatDate(r.date)}</span></span>
                <span className={`s-tag tabular-nums ${r.percentage >= 75 ? 's-tag-teal' : r.percentage < 50 ? 's-tag-amber' : ''}`}>{Math.round(r.percentage)}%</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
