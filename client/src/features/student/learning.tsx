import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { ArrowRight, BookOpenCheck, Brain, CalendarDays, CheckCircle2, Layers, Lightbulb, RefreshCw, RotateCcw, Sparkles, Target, XCircle } from 'lucide-react';
import type { Flashcard, MasteryRow, PlanDay, PracticeSessionView, Recommendation, ReviewItemView, Rewards } from '@portal/shared';
import { Badge, Button, Card, EmptyState, ErrorState, Notice, PageHeader, Select, Skeleton } from '@/components/ui';
import { MasteryList } from '@/features/common/Mastery';
import { api, errorMessage } from '@/lib/api';
import { formatDate, formatRelative } from '@/lib/format';
import { showRewards } from './gamification';

/* --------------------------------- Shared --------------------------------- */

function OptionButtons({ options, selected, onSelect, result, disabled, name }: { options: Array<{ id: string; text: string }>; selected: string | null; onSelect: (id: string) => void; result?: { selectedOptionId: string; correctOptionId: string; isCorrect: boolean }; disabled?: boolean; name: string }) {
  return (
    <div role="radiogroup" aria-label="Answer options" className="space-y-2">
      {options.map((o) => {
        const chosen = result ? result.selectedOptionId === o.id : selected === o.id;
        const isAnswer = result?.correctOptionId === o.id;
        return (
          <label
            key={o.id}
            className={clsx(
              'flex items-start gap-3 rounded-lg border px-3 py-2.5 text-[14px]',
              result ? 'cursor-default' : 'cursor-pointer hover:border-forest-500/40 hover:bg-forest-50/50',
              isAnswer ? 'border-success/40 bg-success-50' : chosen && result ? 'border-danger/30 bg-danger-50' : chosen ? 'border-forest-500 bg-forest-50' : 'border-line bg-white',
            )}
          >
            <input type="radio" name={name} checked={chosen} disabled={Boolean(result) || disabled} onChange={() => onSelect(o.id)} className="mt-0.5 h-4 w-4 accent-forest" />
            <span className="font-semibold text-ink-muted">{o.id}.</span>
            <span className="flex-1">{o.text}</span>
            {isAnswer && <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-label="Correct answer" />}
            {chosen && result && !result.isCorrect && <XCircle className="h-4 w-4 shrink-0 text-danger" aria-label="Your answer" />}
          </label>
        );
      })}
    </div>
  );
}

/* ------------------------------ Recommendation ----------------------------- */

export function RecommendationCard({ compact }: { compact?: boolean }) {
  const q = useQuery({ queryKey: ['student', 'recommendations'], queryFn: () => api.get<Recommendation>('/student/recommendations'), staleTime: 10 * 60_000 });
  return (
    <section aria-label="What to work on next" className="surface p-5">
      <div className="flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-gold-600" aria-hidden />
        <h2 className="text-[15px] font-semibold">What to work on next</h2>
        {q.data && <Badge className="ml-auto">{q.data.source === 'ai' ? 'AI suggestion' : 'Suggestion'}</Badge>}
      </div>
      {q.isLoading ? <Skeleton className="mt-3 h-12" /> : q.error ? <p className="mt-2 text-[13.5px] text-ink-muted">Suggestions are unavailable right now.</p> : <p className="mt-2 text-[14px] leading-relaxed text-ink-soft">{q.data?.text}</p>}
      {compact && (
        <Link to="/student/practice" className="mt-3 inline-flex items-center gap-1 text-[13px] font-medium text-forest hover:underline">
          Open Practice <ArrowRight className="h-3.5 w-3.5" aria-hidden />
        </Link>
      )}
    </section>
  );
}

/* --------------------------------- Reviews --------------------------------- */

interface DueResponse { today: string; total: number; upcoming: number; items: ReviewItemView[] }
const useDue = () => useQuery({ queryKey: ['student', 'reviews'], queryFn: () => api.get<DueResponse>('/student/reviews/due') });

function ReviewRunner({ items, onDone }: { items: ReviewItemView[]; onDone: () => void }) {
  const qc = useQueryClient();
  const [i, setI] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [result, setResult] = useState<{ isCorrect: boolean; correctOptionId: string; explanation: string; nextDueDay: string } | null>(null);
  const item = items[i];
  const answer = useMutation({
    mutationFn: () => api.post<{ isCorrect: boolean; correctOptionId: string; explanation: string; nextDueDay: string }>(`/student/reviews/${item.id}/answer`, { selectedOptionId: selected }),
    onSuccess: setResult,
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!item) return null;
  const next = () => {
    setResult(null);
    setSelected(null);
    if (i + 1 >= items.length) {
      qc.invalidateQueries({ queryKey: ['student', 'reviews'] });
      onDone();
    } else setI(i + 1);
  };
  return (
    <div>
      <p className="mb-2 text-[12.5px] text-ink-muted">Review {i + 1} of {items.length} · {item.topic}</p>
      <p className="mb-3 text-[15px] font-medium">{item.question}</p>
      <OptionButtons name={`review-${item.id}`} options={item.options} selected={selected} onSelect={setSelected} result={result && selected ? { ...result, selectedOptionId: selected } : undefined} />
      {result ? (
        <div className="mt-3 space-y-3">
          <Notice tone={result.isCorrect ? 'success' : 'forest'} title={result.isCorrect ? 'Correct!' : 'Not quite'}>
            {result.explanation} <span className="block text-[12.5px] text-ink-muted">Next review: {formatDate(`${result.nextDueDay}T12:00:00`)}</span>
          </Notice>
          <Button onClick={next}>{i + 1 >= items.length ? 'Finish' : 'Next review'}</Button>
        </div>
      ) : (
        <Button className="mt-3" variant="gold" disabled={!selected} loading={answer.isPending} onClick={() => answer.mutate()}>Check answer</Button>
      )}
    </div>
  );
}

function ReviewsCard() {
  const due = useDue();
  const [running, setRunning] = useState(false);
  return (
    <Card title={<span className="inline-flex items-center gap-2"><RotateCcw className="h-4 w-4 text-forest" aria-hidden /> Due reviews</span>} description="Questions you missed come back at growing intervals (spaced repetition).">
      {due.isLoading ? (
        <Skeleton className="h-24" />
      ) : due.error ? (
        <ErrorState message={errorMessage(due.error)} onRetry={() => due.refetch()} />
      ) : running && due.data?.items.length ? (
        <ReviewRunner items={due.data.items} onDone={() => setRunning(false)} />
      ) : due.data?.total ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[14px]"><span className="text-[22px] font-semibold tabular-nums">{due.data.total}</span> due today{due.data.upcoming ? ` · ${due.data.upcoming} more this week` : ''}</p>
          <Button variant="gold" onClick={() => setRunning(true)}>Start reviews</Button>
        </div>
      ) : (
        <p className="text-[14px] text-ink-muted">Nothing due today.{due.data?.upcoming ? ` ${due.data.upcoming} review${due.data.upcoming === 1 ? '' : 's'} coming up this week.` : ''}</p>
      )}
    </Card>
  );
}

/* -------------------------------- Flashcards ------------------------------- */

function FlashcardsCard({ subjects }: { subjects: string[] }) {
  const qc = useQueryClient();
  const [subject, setSubject] = useState('');
  const [i, setI] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const q = useQuery({ queryKey: ['student', 'flashcards', subject], queryFn: () => api.get<{ items: Flashcard[] }>('/student/flashcards', { subjectName: subject || undefined, limit: 20 }) });
  const grade = useMutation({
    mutationFn: (known: boolean) => api.post(`/student/flashcards/${q.data!.items[i].id}/grade`, { known }),
    onSuccess: (_d, known) => {
      if (!known) toast.message('Added to your reviews');
      setFlipped(false);
      setI((n) => n + 1);
      qc.invalidateQueries({ queryKey: ['student', 'reviews'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const cards = q.data?.items ?? [];
  const card = cards[i];
  return (
    <Card
      title={<span className="inline-flex items-center gap-2"><Layers className="h-4 w-4 text-forest" aria-hidden /> Flashcards</span>}
      action={subjects.length > 1 ? (
        <Select aria-label="Subject" value={subject} onChange={(e) => { setSubject(e.target.value); setI(0); setFlipped(false); }} className="w-[170px]">
          <option value="">All subjects</option>
          {subjects.map((s) => <option key={s} value={s}>{s}</option>)}
        </Select>
      ) : undefined}
    >
      {q.isLoading ? (
        <Skeleton className="h-40" />
      ) : q.error ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : !card ? (
        <EmptyState icon={Layers} title={cards.length ? 'Deck finished' : 'No flashcards yet'} description={cards.length ? 'Nice work. Shuffle again any time.' : 'Cards appear once your teachers’ quizzes have closed.'} action={cards.length ? <Button variant="secondary" icon={RefreshCw} onClick={() => { setI(0); q.refetch(); }}>Start again</Button> : undefined} />
      ) : (
        <div>
          <p className="mb-2 text-[12.5px] text-ink-muted">Card {i + 1} of {cards.length} · {card.topic}{card.scheduled ? ' · in your reviews' : ''}</p>
          <button
            type="button"
            onClick={() => setFlipped((f) => !f)}
            aria-label={flipped ? 'Show question' : 'Show answer'}
            className="block min-h-[140px] w-full rounded-xl border border-line bg-ivory/50 p-5 text-left transition-colors hover:border-forest-500/40"
          >
            {flipped ? (
              <>
                <p className="eyebrow mb-1">Answer</p>
                <p className="text-[16px] font-semibold">{card.back}</p>
                <p className="mt-2 text-[13.5px] text-ink-soft">{card.explanation}</p>
              </>
            ) : (
              <>
                <p className="eyebrow mb-1">Question</p>
                <p className="text-[15.5px] font-medium">{card.front}</p>
                <p className="mt-3 text-[12.5px] text-ink-muted">Think of the answer, then tap to flip.</p>
              </>
            )}
          </button>
          {flipped && (
            <div className="mt-3 flex gap-2">
              <Button variant="secondary" icon={XCircle} loading={grade.isPending && grade.variables === false} onClick={() => grade.mutate(false)}>Don’t know</Button>
              <Button icon={CheckCircle2} loading={grade.isPending && grade.variables === true} onClick={() => grade.mutate(true)}>Know</Button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

/* -------------------------------- Study plan ------------------------------- */

const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

function StudyPlanCard() {
  const q = useQuery({ queryKey: ['student', 'study-plan'], queryFn: () => api.get<{ today: string; days: PlanDay[] }>('/student/study-plan') });
  return (
    <Card title={<span className="inline-flex items-center gap-2"><CalendarDays className="h-4 w-4 text-forest" aria-hidden /> This week’s plan</span>} description="Built from your deadlines, due reviews and weak topics.">
      {q.isLoading ? (
        <Skeleton className="h-48" />
      ) : q.error ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : (
        <ol className="space-y-3">
          {q.data!.days.map((d, n) => (
            <li key={d.day} className="flex gap-3">
              <span className={clsx('w-[92px] shrink-0 pt-0.5 text-[12.5px]', n === 0 ? 'font-semibold text-forest' : 'text-ink-muted')}>{n === 0 ? 'Today' : weekday.format(new Date(`${d.day}T12:00:00`))}</span>
              {d.items.length ? (
                <ul className="flex-1 space-y-1">
                  {d.items.map((it, k) => (
                    <li key={k}>
                      <Link to={it.link} className="block rounded-md px-2 py-1 text-[13.5px] hover:bg-forest-50">
                        <span className="font-medium">{it.title}</span> <span className="text-ink-muted">· {it.detail}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="text-[13px] text-ink-muted">Free day</span>
              )}
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

/* ------------------------------- Practice hub ------------------------------ */

interface PracticeHome {
  sessions: Array<{ id: string; kind: 'adaptive' | 'revision'; title: string; status: string; answered: number; targetCount: number; correct: number; createdAt: string }>;
  weakTopics: MasteryRow[];
}

export function PracticePage() {
  const navigate = useNavigate();
  const home = useQuery({ queryKey: ['student', 'practice'], queryFn: () => api.get<PracticeHome>('/student/practice') });
  const mastery = useQuery({ queryKey: ['student', 'mastery'], queryFn: () => api.get<{ items: MasteryRow[]; weakTopics: MasteryRow[] }>('/student/mastery') });
  const [subject, setSubject] = useState('');
  const start = useMutation({
    mutationFn: (kind: 'practice' | 'revision') => api.post<{ id: string }>(`/student/${kind}`, kind === 'practice' ? { subjectName: subject || undefined } : {}),
    onSuccess: (r) => navigate(`/student/practice/${r.id}`),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const subjects = [...new Set((mastery.data?.items ?? []).map((m) => m.subjectName))].sort();
  const open = home.data?.sessions.filter((s) => s.status === 'in_progress') ?? [];
  return (
    <div className="space-y-6">
      <PageHeader title="Practice" description="Practice and reviews build understanding and earn XP. They never change your quiz scores or grades." />
      <RecommendationCard />
      <div className="grid items-start gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card title={<span className="inline-flex items-center gap-2"><Target className="h-4 w-4 text-forest" aria-hidden /> Practise my weak topics</span>} description="Questions adapt to you: harder after a right answer, easier after a wrong one.">
          {home.isLoading ? <Skeleton className="h-24" /> : (
            <div className="space-y-3">
              {home.data?.weakTopics.length ? (
                <div className="flex flex-wrap gap-1.5">{home.data.weakTopics.map((t) => <Badge key={t.topic} tone="danger">{t.topic} · {Math.round(t.mastery)}%</Badge>)}</div>
              ) : (
                <p className="text-[13.5px] text-ink-muted">No weak topics yet. Practice still mixes in every topic you study.</p>
              )}
              <div className="flex flex-wrap items-end gap-2">
                {subjects.length > 1 && (
                  <Select label="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} className="w-[190px]">
                    <option value="">All my subjects</option>
                    {subjects.map((s) => <option key={s} value={s}>{s}</option>)}
                  </Select>
                )}
                <Button variant="gold" icon={Brain} loading={start.isPending && start.variables === 'practice'} onClick={() => start.mutate('practice')}>Start practice</Button>
                <Button variant="secondary" icon={RotateCcw} loading={start.isPending && start.variables === 'revision'} onClick={() => start.mutate('revision')}>Revise my mistakes</Button>
              </div>
              {open.map((s) => (
                <Link key={s.id} to={`/student/practice/${s.id}`} className="flex items-center justify-between rounded-lg border border-gold/40 bg-gold-50/50 px-3 py-2 text-[13.5px] hover:bg-gold-50">
                  <span>Continue “{s.title}” · {s.answered}/{s.targetCount}</span>
                  <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
              ))}
            </div>
          )}
        </Card>
        <ReviewsCard />
        <FlashcardsCard subjects={subjects} />
        <StudyPlanCard />
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card title={<span className="inline-flex items-center gap-2"><BookOpenCheck className="h-4 w-4 text-forest" aria-hidden /> Topic mastery</span>} description="From your graded quizzes only, weakest first.">
          {mastery.isLoading ? <Skeleton className="h-40" /> : mastery.error ? <ErrorState message={errorMessage(mastery.error)} /> : <MasteryList rows={mastery.data!.items} />}
        </Card>
        <Card title="Recent practice">
          {!home.data?.sessions.length ? (
            <p className="text-[14px] text-ink-muted">No practice sessions yet.</p>
          ) : (
            <ul className="divide-y divide-line">
              {home.data.sessions.map((s) => (
                <li key={s.id}>
                  <Link to={`/student/practice/${s.id}`} className="flex items-center justify-between gap-3 py-2.5 hover:text-forest">
                    <div className="min-w-0">
                      <p className="truncate text-[14px] font-medium">{s.title}</p>
                      <p className="text-[12px] text-ink-muted">{formatRelative(s.createdAt)} · {s.correct}/{s.answered} correct</p>
                    </div>
                    <Badge tone={s.status === 'completed' ? 'success' : 'gold'}>{s.status === 'completed' ? 'Done' : `${s.answered}/${s.targetCount}`}</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

/* ------------------------------ Session player ----------------------------- */

export function PracticeSessionPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['student', 'practice', id], queryFn: () => api.get<{ session: PracticeSessionView }>(`/student/practice/${id}`) });
  const [selected, setSelected] = useState<string | null>(null);
  const [lastIndex, setLastIndex] = useState<number | null>(null);
  const answer = useMutation({
    mutationFn: (index: number) => api.post<{ session: PracticeSessionView; rewards: Rewards | null }>(`/student/practice/${id}/answer`, { index, selectedOptionId: selected }),
    onSuccess: (res, index) => {
      qc.setQueryData(['student', 'practice', id], { session: res.session });
      setLastIndex(index);
      setSelected(null);
      if (res.session.status === 'completed') {
        showRewards(res.rewards);
        qc.invalidateQueries({ queryKey: ['student'] });
        qc.invalidateQueries({ queryKey: ['notifications'] });
      }
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (q.isLoading) return <Skeleton className="h-80" />;
  if (q.error) return <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  const s = q.data!.session;
  const current = s.items.find((i) => !i.result);
  const shown = lastIndex !== null && s.items[lastIndex]?.result ? s.items[lastIndex] : current;
  const showingResult = Boolean(shown?.result);
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <PageHeader title={s.title} description={s.kind === 'adaptive' ? 'Adaptive practice: difficulty follows your answers.' : 'Questions you missed recently, plus similar ones.'} />
      {s.warnings.map((w) => <Notice key={w} tone="warning">{w}</Notice>)}
      <div className="flex items-center gap-3">
        <div role="progressbar" aria-label="Session progress" aria-valuemin={0} aria-valuemax={s.targetCount} aria-valuenow={s.answered} className="h-2 flex-1 overflow-hidden rounded-full bg-line/70">
          <div className="h-full rounded-full bg-forest-500 transition-[width]" style={{ width: `${(s.answered / Math.max(1, s.targetCount)) * 100}%` }} />
        </div>
        <span className="text-[13px] tabular-nums text-ink-muted">{s.answered}/{s.targetCount}</span>
        {s.kind === 'adaptive' && <Badge tone="gold">{s.currentDifficulty}</Badge>}
      </div>
      {s.status === 'completed' && !showingResult ? (
        <Card>
          <EmptyState icon={CheckCircle2} title="Practice complete" description={`You answered ${s.correct} of ${s.answered} correctly. Missed questions were added to your reviews.`} action={<Link to="/student/practice"><Button>Back to Practice</Button></Link>} />
        </Card>
      ) : shown ? (
        <Card>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {shown.subjectName && <Badge tone="forest">{shown.subjectName}</Badge>}
            <Badge>{shown.topic}</Badge>
            <Badge tone="gold">{shown.difficulty}</Badge>
          </div>
          <p className="mb-3 text-[15.5px] font-medium">{shown.question}</p>
          <OptionButtons name={`p-${s.id}-${shown.index}`} options={shown.options} selected={selected} onSelect={setSelected} result={shown.result} disabled={answer.isPending} />
          {shown.result ? (
            <div className="mt-3 space-y-3">
              <Notice tone={shown.result.isCorrect ? 'success' : 'forest'} title={shown.result.isCorrect ? 'Correct!' : 'Not quite'}>{shown.result.explanation}</Notice>
              <Button onClick={() => setLastIndex(null)} icon={s.status === 'completed' ? CheckCircle2 : ArrowRight}>{s.status === 'completed' ? 'See summary' : 'Next question'}</Button>
            </div>
          ) : (
            <Button className="mt-3" variant="gold" disabled={!selected} loading={answer.isPending} onClick={() => answer.mutate(shown.index)}>Check answer</Button>
          )}
        </Card>
      ) : null}
    </div>
  );
}

/* ----------------------------- Dashboard strip ----------------------------- */

/** Dashboard: due reviews and the "what to work on next" suggestion. */
export function LearningStrip() {
  const due = useDue();
  return (
    <section aria-label="Reviews and suggestions" className="grid items-stretch gap-4 lg:grid-cols-2 [&>*]:min-w-0">
      <div className="surface flex items-center justify-between gap-4 p-5">
        <div className="flex items-center gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-full bg-forest-50 text-forest"><Lightbulb className="h-5 w-5" aria-hidden /></span>
          <div>
            <p className="text-[13px] text-ink-muted">Due today</p>
            {due.isLoading ? <Skeleton className="mt-1 h-6 w-24" /> : due.error ? (
              <p className="text-[13.5px] text-danger">Reviews couldn’t load. <button type="button" className="font-medium underline" onClick={() => void due.refetch()}>Retry</button></p>
            ) : <p className="text-[20px] font-semibold tabular-nums">{due.data?.total ?? 0} review{due.data?.total === 1 ? '' : 's'}</p>}
          </div>
        </div>
        <Link to="/student/practice"><Button variant={due.data?.total ? 'gold' : 'secondary'}>{due.data?.total ? 'Review now' : 'Practice'}</Button></Link>
      </div>
      <RecommendationCard compact />
    </section>
  );
}
