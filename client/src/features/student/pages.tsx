import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { BookOpen, CheckCircle2, ClipboardList, Clock, MinusCircle, Trophy, XCircle } from 'lucide-react';
import { AccuracyList, ChartCard } from '@/components/charts';
import { Badge, Button, Card, EmptyState, ErrorState, Notice, PageHeader, Skeleton, type Tone } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { ProgressView, type Progress } from '@/features/common/ProgressView';
import { FeedbackPanel, QuizAttempt, type AttemptQuestion } from './QuizAttempt';

const STATUS: Record<string, { label: string; tone: Tone }> = {
  available: { label: 'To do', tone: 'gold' },
  in_progress: { label: 'In progress', tone: 'warning' },
  retake_available: { label: 'Retake available', tone: 'forest' },
  completed: { label: 'Completed', tone: 'success' },
  upcoming: { label: 'Upcoming', tone: 'neutral' },
  missed: { label: 'Missed', tone: 'danger' },
};

interface QuizItem { id: string; title: string; subjectName?: string; startAt: string; dueAt: string; questionCount: number; durationMinutes: number | null; totalMarks: number; maxAttempts: number; attemptsUsed: number; best: number | null; lastAttemptId?: string; status: string }

export { StudentDashboard } from './StudentDashboard';

/* ---------------------------------- Quizzes -------------------------------- */

export function StudentQuizzesPage() {
  const [filter, setFilter] = useState<'todo' | 'done' | 'all'>('todo');
  const q = useQuery({ queryKey: ['student', 'quizzes'], queryFn: () => api.get<{ items: QuizItem[] }>('/student/quizzes') });
  const items = (q.data?.items ?? []).filter((x) => (filter === 'all' ? true : filter === 'todo' ? ['available', 'in_progress', 'upcoming'].includes(x.status) : ['completed', 'retake_available', 'missed'].includes(x.status)));
  return (
    <>
      <PageHeader title="My quizzes" description="Quizzes your teachers have assigned to you." />
      <div role="tablist" className="mb-4 inline-flex rounded-lg border border-line bg-white p-1">
        {([['todo', 'To do'], ['done', 'Finished'], ['all', 'All']] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={filter === k} onClick={() => setFilter(k)} className={clsx('rounded-md px-4 py-1.5 text-[14px] font-medium', filter === k ? 'bg-forest text-white' : 'text-ink-soft hover:text-forest')}>{l}</button>
        ))}
      </div>
      {q.error ? <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : q.isLoading ? (
        <div className="grid gap-3 md:grid-cols-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-32" />)}</div>
      ) : items.length ? (
        <div className="grid gap-3 md:grid-cols-2">
          {items.map((x) => (
            <Link key={x.id} to={`/student/quizzes/${x.id}`} className="surface group flex flex-col p-4 transition-shadow hover:shadow-soft">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0"><p className="truncate font-semibold group-hover:text-forest">{x.title}</p><p className="text-[12.5px] text-ink-muted">{x.subjectName}</p></div>
                <Badge tone={STATUS[x.status].tone}>{STATUS[x.status].label}</Badge>
              </div>
              <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-muted">
                <span>{x.questionCount} questions</span>
                {x.durationMinutes && <span>{x.durationMinutes} min</span>}
                <span>{x.status === 'upcoming' ? `Opens ${formatDateTime(x.startAt)}` : `Due ${formatDateTime(x.dueAt)}`}</span>
                {x.best !== null && <span className="font-medium text-ink">Best {x.best.toFixed(0)}%</span>}
              </div>
            </Link>
          ))}
        </div>
      ) : <section className="surface"><EmptyState icon={ClipboardList} title={filter === 'todo' ? 'Nothing to do right now' : 'Nothing here yet'} /></section>}
    </>
  );
}

/* ------------------------------ Quiz intro/attempt ------------------------- */

interface QuizInfo {
  quiz: { id: string; title: string; subjectName?: string; startAt: string; dueAt: string; questionCount: number; totalMarks: number; durationMinutes: number | null; maxAttempts: number; negativeMarking: number; immediateFeedback: boolean; showCorrectAnswers: boolean; status: string; canStart: boolean; openAttemptId?: string };
  attempts: Array<{ id: string; attemptNumber: number; status: string; percentage: number | null; submittedAt?: string }>;
}

export function StudentQuizPage() {
  const { id } = useParams<{ id: string }>();
  const [params, setParams] = useSearchParams();
  const attemptId = params.get('attempt');
  const q = useQuery({ queryKey: ['student', 'quiz', id], queryFn: () => api.get<QuizInfo>(`/student/quizzes/${id}`), enabled: !attemptId });
  const start = useMutation({
    mutationFn: () => api.post<{ attemptId: string; resumed: boolean }>(`/student/quizzes/${id}/start`),
    onSuccess: (r) => { if (r.resumed) toast.message('Resuming your saved attempt'); setParams({ attempt: r.attemptId }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (attemptId) return <QuizAttempt attemptId={attemptId} />;
  if (q.error) return <ErrorState message={errorMessage(q.error)} />;
  if (!q.data) return <Skeleton className="h-80" />;
  const { quiz, attempts } = q.data;
  const s = STATUS[quiz.status];
  const remaining = quiz.maxAttempts - attempts.length;
  return (
    <div className="mx-auto max-w-2xl">
      <Link to="/student/quizzes" className="text-[13.5px] text-ink-muted hover:text-forest">← My quizzes</Link>
      <div className="surface mt-3 p-6 sm:p-8">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="eyebrow">{quiz.subjectName}</p>
            <h1 className="mt-1 font-display text-[28px] font-semibold leading-tight">{quiz.title}</h1>
          </div>
          <Badge tone={s.tone}>{s.label}</Badge>
        </div>
        <dl className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3">
          {[
            ['Questions', quiz.questionCount],
            ['Total marks', quiz.totalMarks],
            ['Time limit', quiz.durationMinutes ? `${quiz.durationMinutes} min` : 'None'],
            ['Attempts', `${attempts.length} of ${quiz.maxAttempts} used`],
            ['Opens', formatDateTime(quiz.startAt)],
            ['Due', formatDateTime(quiz.dueAt)],
          ].map(([k, v]) => (
            <div key={k as string} className="rounded-lg bg-ivory px-3 py-2.5"><dt className="text-[12px] text-ink-muted">{k}</dt><dd className="mt-0.5 font-medium">{v}</dd></div>
          ))}
        </dl>
        <ul className="mt-5 space-y-1.5 text-[14px] text-ink-soft">
          <li>• {quiz.immediateFeedback ? 'You’ll see feedback after checking each answer.' : 'You’ll see your results after you submit.'}</li>
          {quiz.negativeMarking > 0 && <li>• Wrong answers lose {quiz.negativeMarking} mark{quiz.negativeMarking === 1 ? '' : 's'}; unanswered questions score zero.</li>}
          {quiz.durationMinutes && <li>• The timer starts when you begin and keeps running if you leave. Your answers are submitted automatically when time runs out.</li>}
          <li>• Your answers are saved as you go.</li>
        </ul>
        <div className="mt-7 flex flex-wrap items-center gap-3">
          {quiz.canStart ? (
            <Button size="lg" loading={start.isPending} onClick={() => start.mutate()}>
              {quiz.openAttemptId ? 'Resume quiz' : attempts.length ? `Start attempt ${attempts.length + 1}` : 'Start quiz'}
            </Button>
          ) : (
            <Notice tone={quiz.status === 'missed' ? 'danger' : 'forest'}>
              {quiz.status === 'upcoming' ? `This quiz opens ${formatDateTime(quiz.startAt)}.` : quiz.status === 'missed' ? 'The deadline has passed.' : remaining <= 0 ? 'You’ve used all your attempts.' : 'This quiz is closed.'}
            </Notice>
          )}
        </div>
      </div>
      {attempts.some((a) => a.status === 'submitted') && (
        <Card title="Your attempts" className="mt-5">
          <ul className="divide-y divide-line">
            {attempts.filter((a) => a.status === 'submitted').map((a) => (
              <li key={a.id} className="flex items-center justify-between py-2.5 text-[14px]">
                <span>Attempt {a.attemptNumber} · {formatDateTime(a.submittedAt)}</span>
                <Link to={`/student/results/${a.id}`} className="font-medium text-forest hover:underline">{a.percentage?.toFixed(0)}% · View</Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

/* ---------------------------------- Results -------------------------------- */

interface ResultView {
  attempt: { id: string; assignmentId: string; title: string; subjectName?: string; attemptNumber: number; submittedAt: string; autoSubmitted: boolean; score: number; maxScore: number; percentage: number; correctCount: number; incorrectCount: number; unansweredCount: number; negativeMarking: number; showCorrectAnswers: boolean };
  topics: Array<{ name: string; accuracy: number; correct: number; total: number }>;
  strengths: string[];
  revisionTopics: string[];
  previousAttempts: Array<{ id: string; attemptNumber: number; percentage: number; submittedAt: string }>;
  questions: AttemptQuestion[];
}

export function StudentResultPage() {
  const { attemptId } = useParams<{ attemptId: string }>();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['student', 'result', attemptId], queryFn: () => api.get<ResultView>(`/student/attempts/${attemptId}/result`) });
  if (q.error) return <ErrorState message={errorMessage(q.error)} />;
  if (!q.data) return <Skeleton className="h-96" />;
  const { attempt: a, topics, strengths, revisionTopics, previousAttempts, questions } = q.data;
  const grade = a.percentage >= 75 ? 'Excellent work' : a.percentage >= 50 ? 'Good effort' : 'Keep practising';
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <section className="surface overflow-hidden">
        <div className="relative bg-forest px-6 py-8 text-ivory sm:px-8">
          <div className="pattern-grid absolute inset-0 opacity-60" aria-hidden />
          <div className="relative flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="eyebrow !text-gold">{a.subjectName} · Attempt {a.attemptNumber}</p>
              <h1 className="mt-1 font-display text-[28px] font-semibold text-ivory">{a.title}</h1>
              <p className="mt-1 text-[14px] text-ivory/70">{grade}. Submitted {formatDateTime(a.submittedAt)}{a.autoSubmitted ? ' (time limit reached)' : ''}</p>
            </div>
            <div className="text-left sm:text-right">
              <p className="font-display text-[52px] font-semibold leading-none text-gold tabular-nums">{a.percentage.toFixed(0)}%</p>
              <p className="mt-1 text-[14px] text-ivory/80 tabular-nums">{a.score} / {a.maxScore} marks</p>
            </div>
          </div>
        </div>
        <div className="grid grid-cols-3 divide-x divide-line">
          {[[CheckCircle2, 'Correct', a.correctCount, 'text-success'], [XCircle, 'Incorrect', a.incorrectCount, 'text-danger'], [MinusCircle, 'Unanswered', a.unansweredCount, 'text-ink-muted']].map(([Icon, label, v, cls]) => {
            const I = Icon as typeof CheckCircle2;
            return (
              <div key={label as string} className="flex items-center justify-center gap-2 py-4">
                <I className={clsx('h-5 w-5', cls as string)} aria-hidden />
                <span className="text-[20px] font-semibold tabular-nums">{v as number}</span>
                <span className="text-[13px] text-ink-muted">{label as string}</span>
              </div>
            );
          })}
        </div>
      </section>

      <div className="grid gap-6 md:grid-cols-2">
        <Card title="Topic breakdown"><AccuracyList items={topics.map((t) => ({ name: t.name, accuracy: t.accuracy, detail: `${t.correct}/${t.total}` }))} /></Card>
        <Card title="What to focus on">
          <div className="space-y-4 text-[14px]">
            <div><p className="mb-1.5 flex items-center gap-1.5 font-medium"><Trophy className="h-4 w-4 text-gold-600" /> Strengths</p>{strengths.length ? <div className="flex flex-wrap gap-1.5">{strengths.map((s) => <Badge key={s} tone="success">{s}</Badge>)}</div> : <p className="text-ink-muted">Score 75% or more on a topic to list it here.</p>}</div>
            <div><p className="mb-1.5 flex items-center gap-1.5 font-medium"><BookOpen className="h-4 w-4 text-warning" /> Revise</p>{revisionTopics.length ? <div className="flex flex-wrap gap-1.5">{revisionTopics.map((s) => <Badge key={s} tone="warning">{s}</Badge>)}</div> : <p className="text-ink-muted">No weak topics in this attempt.</p>}</div>
          </div>
        </Card>
      </div>

      {previousAttempts.length > 1 && (
        <ChartCard title="Your attempts" kind="bar" data={previousAttempts.map((p) => ({ label: `Attempt ${p.attemptNumber}`, score: Math.round(p.percentage) }))} xKey="label" series={[{ key: 'score', label: 'Score' }]} yUnit="%" yMax={100} />
      )}

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-[22px] font-semibold">Review</h2>
          {!a.showCorrectAnswers && <Badge>Correct answers hidden by your teacher</Badge>}
        </div>
        <ol className="space-y-3">
          {questions.map((qq, i) => (
            <li key={qq.qid} className="surface p-5">
              <p className="text-[12.5px] text-ink-muted">Question {i + 1} · {qq.topic}</p>
              <p className="mt-1 font-medium">{qq.question}</p>
              <ul className="mt-3 space-y-1.5">
                {qq.options.map((o) => {
                  const mine = qq.selectedOptionId === o.id;
                  const correct = qq.feedback?.correctOptionId === o.id;
                  return (
                    <li key={o.id} className={clsx('flex items-center gap-2 rounded-lg px-3 py-2 text-[14px]', correct ? 'bg-success-50 text-success' : mine && qq.feedback?.isCorrect === false ? 'bg-danger-50 text-danger' : mine ? 'bg-success-50 text-success' : 'bg-ivory text-ink-soft')}>
                      <span className="font-semibold">{o.id}.</span> {o.text}
                      {mine && <span className="ml-auto text-[12px] font-medium">Your answer</span>}
                    </li>
                  );
                })}
              </ul>
              {qq.feedback && <FeedbackPanel q={qq} feedback={qq.feedback} />}
            </li>
          ))}
        </ol>
      </section>
      <div className="flex flex-wrap gap-3">
        <Button variant="secondary" onClick={() => navigate(`/student/quizzes/${a.assignmentId}`)}>Back to quiz</Button>
        <Link to="/student/progress"><Button variant="ghost">View my progress</Button></Link>
      </div>
    </div>
  );
}

/* --------------------------------- Progress -------------------------------- */

export function StudentProgressPage() {
  const q = useQuery({ queryKey: ['student', 'progress'], queryFn: () => api.get<{ progress: Progress }>('/student/progress') });
  return (
    <>
      <PageHeader title="My progress" description="How your scores are developing across subjects and topics." />
      {q.error ? <ErrorState message={errorMessage(q.error)} /> : q.data ? <ProgressView progress={q.data.progress} resultLink={(id) => `/student/results/${id}`} /> : <Skeleton className="h-96" />}
    </>
  );
}

export function StudentProfilePage() {
  const q = useQuery({ queryKey: ['student', 'profile'], queryFn: () => api.get<{ user: { fullName: string; username: string; email?: string; lastLoginAt?: string }; classes: string[]; subjects: string[] }>('/student/profile') });
  const d = q.data;
  return (
    <>
      <PageHeader title="Profile" description="Your details are managed by your institution. Contact them to make changes." actions={<Link to="/change-password"><Button variant="secondary">Change password</Button></Link>} />
      {q.error ? <ErrorState message={errorMessage(q.error)} /> : !d ? <Skeleton className="h-48" /> : (
        <Card>
          <dl className="grid gap-5 sm:grid-cols-2">
            {[['Full name', d.user.fullName], ['Username', d.user.username], ['Email', d.user.email ?? 'Not on file'], ['Last sign-in', d.user.lastLoginAt ? formatDateTime(d.user.lastLoginAt) : '—'], ['Classes', d.classes.join(', ') || '—'], ['Subjects', d.subjects.join(', ') || '—']].map(([k, v]) => (
              <div key={k}><dt className="text-[12.5px] text-ink-muted">{k}</dt><dd className="mt-0.5 font-medium">{v}</dd></div>
            ))}
          </dl>
        </Card>
      )}
      <p className="mt-4 flex items-center gap-2 text-[13px] text-ink-muted"><Clock className="h-3.5 w-3.5" /> Only you, your teachers and your institution can see your results.</p>
    </>
  );
}
