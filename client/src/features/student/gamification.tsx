import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import {
  Award,
  CalendarCheck,
  CalendarRange,
  CheckCircle2,
  Compass,
  Flame,
  Footprints,
  Layers,
  Lightbulb,
  Lock,
  RefreshCw,
  Rocket,
  Snowflake,
  Sparkles,
  Star,
  Target,
  TrendingUp,
  Trophy,
  XCircle,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { BadgeView, DailyProblemView, GamificationSummary, MissionView, Rewards, XpHistoryItem } from '@portal/shared';
import { Badge, Button, Card, EmptyState, ErrorState, Notice, PageHeader, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatDate, formatRelative, num } from '@/lib/format';

/* ---------------------------------- Data ---------------------------------- */

export const GAMIFICATION_KEY = ['student', 'gamification'];
export const useGamification = () => useQuery({ queryKey: GAMIFICATION_KEY, queryFn: () => api.get<GamificationSummary>('/student/gamification') });

const ICONS: Record<string, LucideIcon> = { Footprints, Star, Flame, Zap, Compass, Trophy, Layers, TrendingUp, Rocket, Lightbulb, CalendarCheck, RefreshCw, Target, CalendarRange };
export const badgeIcon = (name: string) => ICONS[name] ?? Award;

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Reward toasts after a graded quiz or Problem of the Day. Rewards are computed by the server;
 * this only displays them. With reduced motion, the celebratory toasts are combined into one.
 */
export function showRewards(r: Rewards | null | undefined) {
  if (!r) return;
  const streak = r.streak.extended && r.streak.current > 1 ? ` · ${r.streak.current}-day streak${r.streak.freezeUsed ? ' (freeze used)' : ''}` : '';
  const parts: string[] = [];
  if (r.levelUp) parts.push(`Level ${r.levelUp.to} reached`);
  for (const b of r.newBadges) parts.push(`Badge: ${b.name}`);
  for (const m of r.missionsCompleted) parts.push(`Mission complete: ${m.title} (+${m.xp} XP)`);
  if (reducedMotion()) {
    if (r.xpGained > 0 || parts.length) toast.success(`+${num(r.xpGained)} XP${streak}`, { description: parts.join(' · ') || undefined });
    return;
  }
  if (r.xpGained > 0) toast.success(`+${num(r.xpGained)} XP${streak}`, { description: r.capped ? 'You reached today’s XP limit. Come back tomorrow for more.' : undefined });
  else if (r.capped) toast.message('Today’s XP limit reached', { description: 'Your result is saved. XP resumes tomorrow.' });
  if (r.levelUp) toast.success(`Level up! You’re now level ${r.levelUp.to}`, { icon: <Rocket className="h-4 w-4" aria-hidden /> });
  for (const b of r.newBadges) {
    const Icon = badgeIcon(b.icon);
    toast.success(`Badge earned: ${b.name}`, { description: b.description, icon: <Icon className="h-4 w-4" aria-hidden /> });
  }
  for (const m of r.missionsCompleted) toast.success(`Mission complete: ${m.title}`, { description: `+${m.xp} XP` });
}

/* -------------------------------- Pieces --------------------------------- */

function ProgressBar({ value, max, label, tone = 'gold', className }: { value: number; max: number; label: string; tone?: 'gold' | 'forest'; className?: string }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} className={clsx('h-2.5 overflow-hidden rounded-full bg-line/70', className)}>
      <div className={clsx('h-full rounded-full transition-[width] duration-700 ease-out', tone === 'gold' ? 'bg-gold' : 'bg-forest-500')} style={{ width: `${pct}%` }} />
    </div>
  );
}

const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' });

/** XP earned on each of the last seven days, from the server's XP ledger. */
function WeekXpChart({ days }: { days: Array<{ day: string; xp: number }> }) {
  const max = Math.max(1, ...days.map((d) => d.xp));
  const total = days.reduce((s, d) => s + d.xp, 0);
  return (
    <div className="mt-auto pt-4">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <p className="text-[12.5px] font-medium text-ink-soft">Last 7 days</p>
        <p className="text-[12.5px] text-ink-muted"><span className="font-semibold tabular-nums text-ink">{num(total)}</span> XP</p>
      </div>
      <ol className="grid h-[72px] grid-cols-7 items-end gap-1.5" aria-label={`XP per day for the last 7 days: ${days.map((d) => `${weekdayFmt.format(new Date(`${d.day}T00:00:00Z`))} ${d.xp}`).join(', ')}`}>
        {days.map((d, i) => (
          <li key={d.day} className="flex h-full flex-col items-center justify-end gap-1" title={`${d.day}: ${d.xp} XP`}>
            <div className={clsx('w-full max-w-[28px] rounded-t-md', d.xp ? (i === days.length - 1 ? 'bg-gold' : 'bg-forest-500/70') : 'bg-line')} style={{ height: d.xp ? `${Math.max(8, (d.xp / max) * 52)}px` : '3px' }} />
            <span className={clsx('text-[11px]', i === days.length - 1 ? 'font-semibold text-ink' : 'text-ink-muted')}>{i === days.length - 1 ? 'Today' : weekdayFmt.format(new Date(`${d.day}T00:00:00Z`)).slice(0, 2)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function StreakFlame({ days, active }: { days: number; active: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <span className={clsx('grid h-11 w-11 place-items-center rounded-full', days > 0 ? 'bg-gold-50 text-gold-600' : 'bg-ivory text-ink-muted')}>
        <Flame className={clsx('h-6 w-6', active && 'fill-gold/40')} aria-hidden />
      </span>
      <div>
        <p className="text-[22px] font-semibold leading-none tabular-nums">{days}</p>
        <p className="text-[12px] text-ink-muted">day streak</p>
      </div>
    </div>
  );
}

/** The dashboard card from the pitch deck: level, XP bar, streak. */
export function LevelCard({ g, compact, className }: { g: GamificationSummary; compact?: boolean; className?: string }) {
  const { level, streak } = g;
  return (
    <section aria-label="Your level and streak" className={clsx('surface flex flex-col p-5', className)}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <p className="eyebrow">SOLZEN XP</p>
          <p className="mt-1 font-display text-[26px] font-semibold leading-tight">Level {level.level}</p>
          <div className="mt-3 max-w-md">
            <ProgressBar value={level.xpIntoLevel} max={level.xpForNextLevel} label={`XP toward level ${level.level + 1}`} />
            <p className="mt-1.5 text-[13px] text-ink-muted">
              <span className="font-medium tabular-nums text-ink">
                {num(level.xpIntoLevel)} / {num(level.xpForNextLevel)}
              </span>{' '}
              XP to level {level.level + 1} · {num(level.xpTotal)} XP total
            </p>
          </div>
        </div>
        <StreakFlame days={streak.current} active={streak.activeToday} />
      </div>
      {!compact && (
        <div className="mt-4 flex flex-wrap items-center gap-2 text-[12.5px]">
          {streak.activeToday ? (
            <Badge tone="success"><CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> Practised today</Badge>
          ) : streak.atRisk ? (
            <Badge tone="gold"><Flame className="h-3.5 w-3.5" aria-hidden /> Practise today to keep your streak</Badge>
          ) : (
            <Badge>Complete a quiz or the Problem of the Day to start a streak</Badge>
          )}
          <Badge tone="forest"><Snowflake className="h-3.5 w-3.5" aria-hidden /> {streak.freezesAvailable} streak freeze{streak.freezesAvailable === 1 ? '' : 's'} this week</Badge>
          {streak.weeklyStreak > 0 && <Badge tone="forest"><CalendarRange className="h-3.5 w-3.5" aria-hidden /> {streak.weeklyStreak}-week habit</Badge>}
          <span className="text-ink-muted">
            {num(g.xpToday)} / {num(g.dailyCap)} XP today
          </span>
        </div>
      )}
      {!compact && g.weekXp && <WeekXpChart days={g.weekXp} />}
    </section>
  );
}

function DailyProblemItem({ item }: { item: DailyProblemView }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  // Set synchronously on the first click: a fast double click fires before the button re-renders as disabled.
  const sent = useRef(false);
  const answer = useMutation({
    mutationFn: () => api.post<{ alreadyAnswered: boolean; problem: DailyProblemView; rewards: Rewards | null }>('/student/daily-problem', { dailyProblemId: item.id, selectedOptionId: selected }),
    onSuccess: (res) => {
      if (res.alreadyAnswered) toast.message('You’ve already answered today’s problem');
      else showRewards(res.rewards);
      qc.invalidateQueries({ queryKey: GAMIFICATION_KEY });
      qc.invalidateQueries({ queryKey: ['student', 'achievements'] });
      qc.invalidateQueries({ queryKey: ['notifications'] });
    },
    onError: (e) => {
      sent.current = false; // allow a retry after a failure
      toast.error(errorMessage(e, 'Your answer could not be saved'));
    },
  });
  const submit = () => {
    if (sent.current || !selected) return;
    sent.current = true;
    answer.mutate();
  };
  if (!item.available) {
    return <EmptyState icon={Lightbulb} title="No problem today" description="Your teachers haven’t published questions for this class yet. Check back tomorrow." />;
  }
  const result = item.result;
  const name = `potd-${item.id}`;
  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-1.5">
        {item.subjectName && <Badge tone="forest">{item.subjectName}</Badge>}
        {item.topic && <Badge>{item.topic}</Badge>}
        {item.difficulty && <Badge tone="gold">{item.difficulty}</Badge>}
      </div>
      <p id={`${name}-q`} className="text-[15px] font-medium leading-snug">{item.question}</p>
      <div role="radiogroup" aria-labelledby={`${name}-q`} className="mt-3 space-y-2">
        {item.options?.map((o) => {
          const chosen = result ? result.selectedOptionId === o.id : selected === o.id;
          const isAnswer = result && result.correctOptionId === o.id;
          return (
            <label
              key={o.id}
              className={clsx(
                'flex items-start gap-3 rounded-lg border px-3 py-2.5 text-[14px] transition-colors',
                result ? 'cursor-default' : 'cursor-pointer hover:border-forest-500/40 hover:bg-forest-50/50',
                isAnswer ? 'border-success/40 bg-success-50' : chosen && result ? 'border-danger/30 bg-danger-50' : chosen ? 'border-forest-500 bg-forest-50' : 'border-line bg-white',
              )}
            >
              <input type="radio" name={name} value={o.id} checked={chosen} disabled={Boolean(result) || answer.isPending} onChange={() => setSelected(o.id)} className="mt-0.5 h-4 w-4 accent-forest" />
              <span className="font-semibold text-ink-muted">{o.id}.</span>
              <span className="flex-1">{o.text}</span>
              {isAnswer && <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-label="Correct answer" />}
              {chosen && result && !result.isCorrect && <XCircle className="h-4 w-4 shrink-0 text-danger" aria-label="Your answer" />}
            </label>
          );
        })}
      </div>
      {result ? (
        <div className="mt-3">
          <Notice tone={result.isCorrect ? 'success' : 'forest'} title={`${result.isCorrect ? 'Correct!' : 'Not quite'}${result.xpEarned ? ` +${num(result.xpEarned)} XP` : ''}`}>
            {!result.isCorrect && (
              <span className="mb-1 block font-medium text-ink">
                Correct answer: {result.correctOptionId}. {item.options?.find((o) => o.id === result.correctOptionId)?.text}
              </span>
            )}
            {result.explanation}
          </Notice>
        </div>
      ) : (
        <div className="mt-3 flex items-center justify-between gap-3">
          <p className="text-[12.5px] text-ink-muted">One attempt. The answer is revealed after you submit.</p>
          <Button size="sm" variant="gold" disabled={!selected} loading={answer.isPending} onClick={submit}>
            Submit answer
          </Button>
        </div>
      )}
    </div>
  );
}

export function DailyProblemCard({ item, className }: { item: DailyProblemView | null; className?: string }) {
  return (
    <Card
      className={className}
      title={<span className="inline-flex items-center gap-2"><Lightbulb className="h-4 w-4 text-gold-600" aria-hidden /> Problem of the Day</span>}
      action={item ? <span className="text-[12.5px] text-ink-muted">{item.className}</span> : null}
    >
      {item ? <DailyProblemItem key={item.classId + item.id} item={item} /> : <EmptyState icon={Lightbulb} title="No problem today" description="You’re not in a class yet." />}
    </Card>
  );
}

export function MissionsPanel({ missions }: { missions: MissionView[] }) {
  return (
    <Card title={<span className="inline-flex items-center gap-2"><Target className="h-4 w-4 text-forest" aria-hidden /> This week’s missions</span>} description="New missions every Monday.">
      {missions.length === 0 ? (
        <p className="text-[14px] text-ink-muted">No missions yet.</p>
      ) : (
        <ul className="space-y-4">
          {missions.map((m) => (
            <li key={m.id}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className={clsx('text-[14px] font-medium', m.completedAt && 'text-ink-muted line-through decoration-forest/40')}>{m.title}</p>
                  <p className="text-[12.5px] text-ink-muted">{m.description}</p>
                </div>
                {m.completedAt ? <Badge tone="success"><CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> +{m.xpReward} XP</Badge> : <Badge tone="gold">+{m.xpReward} XP</Badge>}
              </div>
              <div className="mt-2 flex items-center gap-2">
                <ProgressBar value={m.progress} max={m.target} label={`${m.title}: ${m.progress} of ${m.target}`} tone="forest" className="flex-1" />
                <span className="w-12 text-right text-[12px] tabular-nums text-ink-muted">{m.progress}/{m.target}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function BadgeTile({ b }: { b: BadgeView }) {
  const Icon = badgeIcon(b.icon);
  return (
    <li className={clsx('surface flex gap-3 p-4', !b.earned && 'bg-ivory/60')}>
      <span className={clsx('grid h-11 w-11 shrink-0 place-items-center rounded-full', b.earned ? 'bg-gold-50 text-gold-600' : 'bg-line/60 text-ink-muted')}>
        {b.earned ? <Icon className="h-5 w-5" aria-hidden /> : <Lock className="h-4 w-4" aria-hidden />}
      </span>
      <div className="min-w-0 flex-1">
        <p className={clsx('text-[14px] font-semibold', !b.earned && 'text-ink-soft')}>{b.name}</p>
        <p className="text-[12.5px] text-ink-muted">{b.description}</p>
        {b.earned ? (
          <p className="mt-1 text-[12px] text-success">Earned {b.earnedAt ? formatDate(b.earnedAt) : ''}</p>
        ) : (
          <div className="mt-2 flex items-center gap-2">
            <ProgressBar value={b.progress} max={b.target} label={`${b.name} progress`} tone="forest" className="h-1.5 flex-1" />
            <span className="text-[11.5px] tabular-nums text-ink-muted">{b.progress}/{b.target}</span>
          </div>
        )}
      </div>
    </li>
  );
}

/** Dashboard strip: level card, Problem of the Day and missions. Renders nothing when gamification is off. */
export function GamificationStrip() {
  const g = useGamification();
  if (g.isLoading) {
    return (
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-[180px]" />
        <Skeleton className="h-[180px]" />
      </div>
    );
  }
  if (g.error) return <ErrorState message={errorMessage(g.error)} onRetry={() => g.refetch()} />;
  if (!g.data?.enabled) return null;
  const { latestBadges, badgeCounts } = g.data;
  return (
    // Both columns stretch to the same height, so the XP card lines up with the Problem of the Day.
    <section aria-label="SOLZEN XP" className="grid items-stretch gap-4 lg:grid-cols-2 [&>*]:min-w-0">
      <div className="flex min-w-0 flex-col gap-4">
        <LevelCard g={g.data} className="flex-1" />
        <div className="surface flex min-w-0 items-center gap-3 px-5 py-3">
          <span className="shrink-0 text-[13px] text-ink-muted">
            <span className="font-semibold tabular-nums text-ink">{badgeCounts.earned}</span> of {badgeCounts.total} badges
          </span>
          {latestBadges.length > 0 ? (
            <div className="flex min-w-0 flex-1 gap-1.5 overflow-hidden" aria-label="Latest badges">
              {latestBadges.slice(0, 3).map((b) => {
                const Icon = badgeIcon(b.icon);
                return (
                  <Badge key={b.key} tone="gold" className="min-w-0 shrink">
                    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden /> <span className="truncate">{b.name}</span>
                  </Badge>
                );
              })}
            </div>
          ) : (
            <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-muted">Complete a quiz to earn your first badge</span>
          )}
          <Link to="/student/achievements" className="shrink-0 text-[13px] font-medium text-forest hover:underline">All achievements</Link>
        </div>
      </div>
      <DailyProblemCard item={g.data.dailyProblem} className="h-full" />
    </section>
  );
}

/* --------------------------------- Page ---------------------------------- */

const formatSeconds = (s: number | null) => (s === null ? '—' : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);

export function AchievementsPage() {
  const g = useGamification();
  const badges = useQuery({ queryKey: ['student', 'achievements', 'badges'], queryFn: () => api.get<{ enabled: boolean; items: BadgeView[] }>('/student/badges') });
  const [page, setPage] = useState(1);
  const history = useQuery({
    queryKey: ['student', 'achievements', 'xp', page],
    queryFn: () => api.get<{ enabled: boolean; items: XpHistoryItem[]; total: number; page: number; pageSize: number }>('/student/xp-history', { page, pageSize: 15 }),
  });

  if (g.data && !g.data.enabled) {
    return (
      <>
        <PageHeader title="Achievements" />
        <EmptyState icon={Trophy} title="Achievements are turned off" description="Your institution has turned off XP, streaks and badges." />
      </>
    );
  }
  const earned = badges.data?.items.filter((b) => b.earned) ?? [];
  const locked = badges.data?.items.filter((b) => !b.earned).sort((a, b) => b.progress / b.target - a.progress / a.target) ?? [];
  const pages = history.data ? Math.max(1, Math.ceil(history.data.total / history.data.pageSize)) : 1;

  return (
    <div className="space-y-6">
      <PageHeader title="Achievements" description="XP rewards effort and consistency. It never changes your quiz scores or grades." />
      {g.isLoading ? <Skeleton className="h-[160px]" /> : g.error ? <ErrorState message={errorMessage(g.error)} onRetry={() => g.refetch()} /> : g.data && <LevelCard g={g.data} />}

      {g.data && (
        <section aria-label="Personal bests" className="grid gap-3 sm:grid-cols-3">
          {[
            { label: 'Best score', value: g.data.personalBests.bestScorePct === null ? '—' : `${Math.round(g.data.personalBests.bestScorePct)}%`, icon: Star },
            { label: 'Fastest perfect quiz', value: formatSeconds(g.data.personalBests.fastestPerfectSeconds), icon: Zap },
            { label: 'Most XP in a day', value: num(g.data.personalBests.mostXpInADay), icon: Sparkles },
          ].map((s) => (
            <div key={s.label} className="surface flex items-center gap-3 p-4">
              <span className="grid h-9 w-9 place-items-center rounded-lg bg-gold-50 text-gold-600"><s.icon className="h-[18px] w-[18px]" aria-hidden /></span>
              <div>
                <p className="text-[12.5px] text-ink-muted">{s.label}</p>
                <p className="text-[18px] font-semibold tabular-nums">{s.value}</p>
              </div>
            </div>
          ))}
        </section>
      )}

      <div className="grid items-start gap-4 lg:grid-cols-3 [&>*]:min-w-0">
        <div className="space-y-4 lg:col-span-2">
          <Card title={`Badges${badges.data ? ` · ${earned.length} of ${badges.data.items.length}` : ''}`}>
            {badges.isLoading ? (
              <Skeleton className="h-40" />
            ) : badges.error ? (
              <ErrorState message={errorMessage(badges.error)} onRetry={() => badges.refetch()} />
            ) : (
              <div className="space-y-5">
                {earned.length > 0 && (
                  <div>
                    <h3 className="mb-2 text-[13px] font-semibold text-ink-soft">Earned</h3>
                    <ul className="grid gap-3 sm:grid-cols-2">{earned.map((b) => <BadgeTile key={b.key} b={b} />)}</ul>
                  </div>
                )}
                <div>
                  <h3 className="mb-2 text-[13px] font-semibold text-ink-soft">Still to earn</h3>
                  <ul className="grid gap-3 sm:grid-cols-2">{locked.map((b) => <BadgeTile key={b.key} b={b} />)}</ul>
                </div>
              </div>
            )}
          </Card>
        </div>
        <div className="space-y-4">
          {g.data && <MissionsPanel missions={g.data.missions} />}
          <Card title="XP history">
            {history.isLoading ? (
              <Skeleton className="h-40" />
            ) : history.error ? (
              <ErrorState message={errorMessage(history.error)} onRetry={() => history.refetch()} />
            ) : !history.data?.items.length ? (
              <p className="text-[14px] text-ink-muted">Complete a quiz or a Problem of the Day to earn your first XP.</p>
            ) : (
              <>
                <ul className="divide-y divide-line">
                  {history.data.items.map((x) => (
                    <li key={x.id} className="flex items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <p className="truncate text-[13.5px]">{x.label}</p>
                        <p className="text-[12px] text-ink-muted">{formatRelative(x.createdAt)}</p>
                      </div>
                      <span className="shrink-0 text-[13.5px] font-semibold tabular-nums text-gold-600">+{num(x.amount)}</span>
                    </li>
                  ))}
                </ul>
                {pages > 1 && (
                  <div className="mt-3 flex items-center justify-between">
                    <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Newer</Button>
                    <span className="text-[12px] text-ink-muted">Page {page} of {pages}</span>
                    <Button size="sm" variant="ghost" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Older</Button>
                  </div>
                )}
              </>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
