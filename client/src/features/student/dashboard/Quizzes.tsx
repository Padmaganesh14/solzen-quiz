import { useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { AlarmClock, ArrowRight, Atom, Binary, BookOpen, Calculator, CalendarClock, CalendarDays, CheckCircle2, CircleAlert, Clock, Code2, Cpu, Database, Globe, Leaf, ListChecks, Network, Repeat2, type LucideIcon } from 'lucide-react';
import { ErrorState, Skeleton } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';
import { countdown, dueLabel, groupQuizzes, isUrgent, submittedDates, useNow, useProgress, useQuizzes, type QuizGroups, type QuizItem, type QuizStatus } from './data';
import { Empty, Section } from './parts';

const STATUS: Record<QuizStatus, { label: string; tone: string }> = {
  available: { label: 'Not started', tone: 's-tag-teal' },
  in_progress: { label: 'In progress', tone: 's-tag-amber' },
  retake_available: { label: 'Completed, retake open', tone: 's-tag-teal' },
  completed: { label: 'Completed', tone: 's-tag-teal' },
  upcoming: { label: 'Not open yet', tone: '' },
  missed: { label: 'Missed', tone: 's-tag-red' },
};

const TABS: Array<{ key: keyof QuizGroups; label: string; empty: string; hint: string }> = [
  { key: 'due', label: 'To do', empty: 'You’re all caught up', hint: 'New quizzes from your teachers will appear here.' },
  { key: 'upcoming', label: 'Opening later', empty: 'Nothing scheduled', hint: 'Quizzes that open later will be listed here.' },
  { key: 'completed', label: 'Recently completed', empty: 'No finished quizzes yet', hint: 'Your results will be kept here.' },
  { key: 'missed', label: 'Missed', empty: 'No missed quizzes', hint: 'Keep it up.' },
];
/** The dashboard shows the most relevant few; My Quizzes has the full list. */
const LIMIT = 6;

function Fact({ icon: Icon, children }: { icon: LucideIcon; children: React.ReactNode }) {
  return (
    <li className="inline-flex items-center gap-1.5">
      <Icon className="h-4 w-4 shrink-0 opacity-70" aria-hidden /> {children}
    </li>
  );
}

/** A decorative icon picked from the subject's name; a book when nothing matches. */
const SUBJECT_ICONS: Array<[RegExp, LucideIcon]> = [
  [/data ?base|dbms|sql/i, Database],
  [/network/i, Network],
  [/operating|hardware|architecture/i, Cpu],
  [/data structure|algorithm/i, Binary],
  [/web|internet/i, Globe],
  [/program|software|python|java|coding|computer|c\+\+/i, Code2],
  [/math|algebra|geometry|statistic/i, Calculator],
  [/physic|science|chemis/i, Atom],
  [/bio|botany|zoology/i, Leaf],
];

function Side({ label, value, detail, tone }: { label: string; value: string; detail?: string; tone?: string }) {
  return (
    <div className="shrink-0 text-right">
      <p className="s-muted text-[13px]">{label}</p>
      <p className={clsx('whitespace-nowrap font-display text-[24px] font-semibold leading-tight tabular-nums sm:text-[27px]', tone)}>{value}</p>
      {detail && <p className="s-muted mt-0.5 text-[13px]">{detail}</p>}
    </div>
  );
}

function QuizCard({ q, now, submitted }: { q: QuizItem; now: number; submitted?: string }) {
  const open = q.status === 'available' || q.status === 'in_progress';
  const urgent = isUrgent(q, now);
  const warning = open ? dueLabel(q.dueAt, now) : null;
  const to = `/student/quizzes/${q.id}`;
  const action = q.status === 'in_progress' ? 'Continue' : q.status === 'available' ? 'Start' : q.status === 'retake_available' ? 'Retake' : null;
  const finished = q.status === 'completed' || q.status === 'retake_available';
  const Icon = SUBJECT_ICONS.find(([re]) => re.test(q.subjectName ?? ''))?.[1] ?? BookOpen;

  return (
    <article className={clsx('s-quiz s-lift flex min-w-0 flex-col p-4 sm:p-5', urgent && 's-quiz-urgent')}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3.5">
          <span className={clsx('s-chip-icon s-chip-lit hidden h-12 w-12 sm:grid', urgent && 's-chip-gold')}><Icon className="h-[22px] w-[22px]" aria-hidden /></span>
          <div className="min-w-0">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              {warning && <span className={clsx('s-tag', urgent ? 's-tag-gold' : 's-tag-amber')}><AlarmClock className="h-3.5 w-3.5" aria-hidden /> {warning}</span>}
              <span className={clsx('s-tag', STATUS[q.status].tone)}>{STATUS[q.status].label}</span>
            </div>
            <h3 className="line-clamp-3 font-display text-[18px] font-semibold leading-snug sm:line-clamp-2 sm:text-[20px]">
              <Link to={to} className="hover:underline hover:underline-offset-4">{q.title}</Link>
            </h3>
            {q.subjectName && <p className="s-muted mt-0.5 text-[14px]">{q.subjectName}</p>}
            {q.status === 'retake_available' && <p className="s-muted mt-1 text-[13.5px]">Retake open until {formatDateTime(q.dueAt)}</p>}
            {q.status === 'upcoming' && <p className="mt-1.5 flex items-center gap-1.5 text-[14.5px] font-semibold"><CalendarClock className="h-4 w-4 shrink-0" aria-hidden /> Opens {formatDateTime(q.startAt)}</p>}
            {q.status === 'upcoming' && <p className="s-muted text-[13.5px]">Due {formatDateTime(q.dueAt)}</p>}
            {q.status === 'missed' && <p className="s-red mt-1.5 flex items-center gap-1.5 text-[14px] font-medium"><CircleAlert className="h-4 w-4 shrink-0" aria-hidden /> Closed {formatDateTime(q.dueAt)}</p>}
          </div>
        </div>
        {open ? <Side label="Due in" value={countdown(q.dueAt, now)} detail={formatDateTime(q.dueAt)} tone={urgent ? 's-gold' : undefined} />
          : finished && q.best !== null ? <Side label="Best score" value={`${Math.round(q.best)}%`} detail={submitted ? formatDate(submitted) : undefined} tone="s-teal" /> : null}
      </div>

      <div className="mt-auto">
        <ul className="s-foot s-soft mb-4 mt-4 flex flex-wrap justify-between gap-x-4 gap-y-1.5 pt-3.5 text-[13.5px]">
          <Fact icon={ListChecks}>{q.questionCount} question{q.questionCount === 1 ? '' : 's'}</Fact>
          <Fact icon={Clock}>{q.durationMinutes ? `${q.durationMinutes} min` : 'No time limit'}</Fact>
          <Fact icon={Repeat2}>{q.attemptsUsed} of {q.maxAttempts} attempt{q.maxAttempts === 1 ? '' : 's'} used</Fact>
        </ul>
        <div className="flex flex-wrap items-center gap-3">
          {action && (
            <Link to={to} aria-label={`${action} quiz: ${q.title}`} className={clsx('s-btn flex-1', open ? 's-btn-gold' : 's-btn-quiet')}>
              {action} quiz <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
          )}
          {finished && q.lastAttemptId && <Link to={`/student/results/${q.lastAttemptId}`} aria-label={`Review quiz: ${q.title}`} className="s-btn s-btn-quiet flex-1">Review</Link>}
          {!action && !finished && <Link to={to} aria-label={`View details: ${q.title}`} className="s-btn s-btn-quiet flex-1">View details</Link>}
        </div>
      </div>
    </article>
  );
}

export function UpcomingQuizzes() {
  const now = useNow();
  const q = useQuizzes();
  const progress = useProgress();
  const [tab, setTab] = useState<keyof QuizGroups>('due');
  const tabs = useRef<HTMLDivElement>(null);
  const submitted = submittedDates(progress.data?.progress);
  const groups = groupQuizzes(q.data?.items ?? [], submitted);
  const active = TABS.find((t) => t.key === tab)!;
  const list = groups[tab];

  const onKey = (e: KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.key === tab);
    const to = e.key === 'ArrowRight' ? (i + 1) % TABS.length : e.key === 'ArrowLeft' ? (i + TABS.length - 1) % TABS.length : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setTab(TABS[to].key);
    tabs.current?.querySelectorAll('button')[to]?.focus();
  };

  return (
    <Section featured icon={CalendarDays} id="upcoming-quizzes" title="Upcoming quizzes" description="From your teachers, nearest deadline first." link={{ to: '/student/quizzes', label: 'All quizzes' }}>
      {q.isLoading ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" aria-busy>
          {[0, 1].map((i) => <Skeleton key={i} className="h-72" />)}
        </div>
      ) : q.error ? (
        <div className="s-quiz"><ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} /></div>
      ) : !q.data?.items.length ? (
        <div className="s-quiz"><Empty title="No quizzes assigned yet">When a teacher assigns you a quiz, it will appear here with its deadline.</Empty></div>
      ) : (
        <>
          <div ref={tabs} role="tablist" aria-label="Quiz groups" onKeyDown={onKey} className="s-tabs mb-5">
            {TABS.map((t) => (
              <button key={t.key} type="button" role="tab" id={`quiz-tab-${t.key}`} aria-controls="quiz-panel" aria-selected={tab === t.key} tabIndex={tab === t.key ? 0 : -1} onClick={() => setTab(t.key)}>
                {t.label} <span className={clsx('s-count', t.key === 'missed' && groups.missed.length > 0 && 's-count-red')}>{groups[t.key].length}</span>
              </button>
            ))}
          </div>
          <div role="tabpanel" id="quiz-panel" aria-labelledby={`quiz-tab-${tab}`}>
            {list.length ? (
              <>
                <div className={clsx('grid grid-cols-1 gap-4', list.length > 1 && 'lg:grid-cols-2')}>
                  {list.slice(0, LIMIT).map((x) => (
                    <QuizCard key={x.id} q={x} now={now} submitted={submitted.get(x.lastAttemptId ?? '')} />
                  ))}
                </div>
                {list.length > LIMIT && (
                  <p className="s-muted mt-4 text-[14px]">Showing {LIMIT} of {list.length}. <Link to="/student/quizzes" className="s-link">See all in My Quizzes</Link></p>
                )}
              </>
            ) : (
              <div className="s-quiz">
                {tab === 'missed' ? (
                  <p className="flex items-center justify-center gap-2 py-9 text-[15px] font-medium"><CheckCircle2 className="s-teal h-5 w-5" aria-hidden /> {active.empty}. {active.hint}</p>
                ) : (
                  <Empty title={active.empty}>{active.hint}</Empty>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </Section>
  );
}
