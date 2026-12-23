import { Link } from 'react-router-dom';
import { ArrowRight, ClipboardList, Compass, RotateCcw, Sparkles, Sun, Target, Trophy, type LucideIcon } from 'lucide-react';
import type { PlanDay } from '@portal/shared';
import { ErrorState, Skeleton } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { formatDate, num } from '@/lib/format';
import { badgeIcon, DailyProblemCard, MissionsPanel, useGamification } from '../gamification';
import { nextMilestones, planSteps, useBadges, useDueReviews, useRecommendation, useStudyPlan } from './data';
import { Empty, Meter, Panel, Section } from './parts';

/** Latest badges and the closest milestones. Hidden when the institution turns gamification off. */
export function Achievements() {
  const g = useGamification();
  const badges = useBadges(Boolean(g.data?.enabled));
  if (g.data && !g.data.enabled) return null;
  const milestones = nextMilestones(badges.data?.items ?? []);
  return (
    <Panel level={2} icon={Trophy} title="Achievements" note={g.data ? `${g.data.badgeCounts.earned} of ${g.data.badgeCounts.total} badges earned` : undefined} link={{ to: '/student/achievements', label: 'View all' }}>
      {g.isLoading ? <Skeleton className="h-48" /> : g.error || !g.data ? <ErrorState message={errorMessage(g.error)} onRetry={() => g.refetch()} /> : (
        <>
          {g.data.latestBadges.length ? (
            <ul className="grid grid-cols-3 gap-2 text-center">
              {g.data.latestBadges.slice(0, 3).map((b) => {
                const Icon = badgeIcon(b.icon);
                return (
                  <li key={b.key} className="flex min-w-0 flex-col items-center">
                    <span className="s-hex"><Icon className="h-6 w-6" aria-hidden /></span>
                    <span className="mt-2 text-[13.5px] font-semibold leading-snug">{b.name}</span>
                    {b.earnedAt && <span className="s-muted mt-0.5 text-[12px]">{formatDate(b.earnedAt)}</span>}
                  </li>
                );
              })}
            </ul>
          ) : (
            <Empty small title="Your first badge is waiting">Complete a quiz to earn it.</Empty>
          )}
          <div className="s-foot mt-5 pt-4">
            <h3 className="mb-3 text-[14px] font-semibold">Closest milestones</h3>
            {badges.isLoading ? <Skeleton className="h-20" /> : badges.error ? <p className="s-muted text-[13.5px]">Milestones couldn’t load.</p> : milestones.length ? (
              <ul className="space-y-3">
                {milestones.map((b) => (
                  <li key={b.key} title={b.description}>
                    <div className="mb-1.5 flex justify-between gap-3 text-[13.5px]"><span className="truncate">{b.name}</span><span className="s-muted shrink-0 tabular-nums">{num(b.progress)} / {num(b.target)}</span></div>
                    <Meter gold className="!h-1.5" value={b.progress} max={b.target} label={`${b.name} progress`} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="s-muted text-[13.5px]">Milestones will appear here as you earn badges.</p>
            )}
          </div>
        </>
      )}
    </Panel>
  );
}

const STEP_ICON: Record<PlanDay['items'][number]['kind'], LucideIcon> = { assignment: ClipboardList, review: RotateCcw, practice: Target, revision: RotateCcw };

/** The server's suggestion and the first items of its study plan. Nothing is made up here. */
export function NextSteps() {
  const rec = useRecommendation();
  const plan = useStudyPlan();
  const due = useDueReviews().data?.total;
  // The plan also counts reviews that are still locked; show the number Practice will actually offer.
  const steps = planSteps(plan.data?.days ?? []).map((s) => (s.kind === 'review' && due ? { ...s, title: `${due} review${due === 1 ? '' : 's'} due` } : s));
  return (
    <Panel level={2} icon={Compass} title="Recommended next steps" className="md:col-span-2 xl:col-span-1">
      {rec.isLoading ? <Skeleton className="h-16" /> : rec.data ? (
        <p className="s-advice flex gap-2.5 p-3.5 text-[14px]"><Sparkles className="s-gold mt-0.5 h-4 w-4 shrink-0" aria-hidden /> <span>{rec.data.text}</span></p>
      ) : (
        <p className="s-muted text-[13.5px]">Suggestions are unavailable right now.</p>
      )}
      <div className="mt-3">
        {plan.isLoading ? <Skeleton className="h-32" /> : plan.error ? <ErrorState message={errorMessage(plan.error)} onRetry={() => plan.refetch()} /> : (
          <ul className="space-y-2">
            {steps.map((s) => {
              const Icon = STEP_ICON[s.kind];
              return (
                <li key={s.link + s.title}>
                  <Link to={s.link} className="s-row s-row-raised flex items-center gap-3 px-3 py-2.5">
                    <Icon className="s-teal h-[18px] w-[18px] shrink-0" aria-hidden />
                    <span className="min-w-0 flex-1"><span className="block truncate text-[14.5px] font-medium">{s.title}</span><span className="s-muted block truncate text-[12.5px]">{s.detail}</span></span>
                    <ArrowRight className="s-muted h-4 w-4 shrink-0" aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Panel>
  );
}

/** Problem of the Day and weekly missions: the existing cards, with their logic unchanged. */
export function DailyChallenge() {
  const g = useGamification();
  // Loading and errors for this query are already shown above.
  if (!g.data?.enabled) return null;
  return (
    <Section icon={Sun} id="daily-challenge" title="Daily challenge">
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <DailyProblemCard item={g.data.dailyProblem} />
        {g.data.missions.length > 0 && <MissionsPanel missions={g.data.missions} />}
      </div>
    </Section>
  );
}
