import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { BookOpen, CheckCircle2, ClipboardList, Clock, MinusCircle, Trophy, XCircle } from 'lucide-react';
import { AccuracyList, ChartCard } from '@/components/charts';
import type { ContentLanguage, FeedbackMode, NavigationPolicy, RecoveryPolicy, ViolationPolicy } from '@portal/shared';
import { Badge, Button, Card, Checkbox, EmptyState, ErrorState, Notice, PageHeader, Skeleton, type Tone } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { ProgressView, type Progress } from '@/features/common/ProgressView';
import { FeedbackPanel, QuizAttempt, type AttemptQuestion, type Feedback } from './QuizAttempt';
import { PersonalFeedbackPanel, type PersonalFeedback } from './feedbackUi';
import { enterFullscreen, examApi, exitFullscreen, fullscreenSupported } from './examSession';

const SUBMITTED_HOW: Record<string, string> = { timeout: ' (time limit reached)', violation: ' (ended by examination rules)', recovery_disabled: ' (ended after the page was reopened)' };
const fmtPct = (p: number) => (Number.isInteger(p) ? p.toFixed(0) : p.toFixed(1));
function fmtDuration(sec: number) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const r = sec % 60;
  return h ? `${h} h ${m} min` : m ? `${m} min ${r} s` : `${r} s`;
}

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
  quiz: {
    id: string; title: string; subjectName?: string; startAt: string; dueAt: string; questionCount: number; totalMarks: number; marksPerQuestion: number; uniformMarks: boolean;
    durationMinutes: number | null; maxAttempts: number; attemptsUsed: number; negativeMarking: number; immediateFeedback: boolean; showCorrectAnswers: boolean;
    passingPercentage: number | null; passingMarks: number | null; navigationPolicy: NavigationPolicy; requireFullscreen: boolean; violationPolicy: ViolationPolicy; violationLimit: number; recoveryPolicy: RecoveryPolicy; feedbackMode: FeedbackMode;
    status: string; canStart: boolean; openAttemptId?: string; openAttemptDeadlineAt?: string;
  };
  attempts: Array<{ id: string; attemptNumber: number; status: string; percentage: number | null; submittedAt?: string }>;
}

const FEEDBACK_TEXT: Record<FeedbackMode, string> = {
  INSTANT: 'Instant feedback: check each answer to see whether it is right. Checked answers can’t be changed.',
  END_OF_QUIZ: 'Answers and explanations are shown after you submit.',
  SCORE_ONLY: 'You’ll see your score after you submit. Correct answers and explanations are not shown.',
};

/** Pre-examination page: every value comes from the published quiz configuration. Nothing starts until the student enters. */
export function StudentQuizPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const attemptId = params.get('attempt');
  const [accepted, setAccepted] = useState(false);
  const q = useQuery({ queryKey: ['student', 'quiz', id], queryFn: () => api.get<QuizInfo>(`/student/quizzes/${id}`), enabled: !attemptId });
  const start = useMutation({
    mutationFn: () => examApi.start(id!, accepted),
    onSuccess: (r) => {
      if (r.status !== 'in_progress') {
        exitFullscreen();
        if (r.terminated) toast.error(r.reason ? `Your examination was ended: ${r.reason}` : 'Your examination was ended.');
        return navigate(`/student/results/${r.attemptId}`);
      }
      if (r.resumed) toast.message('Resuming your examination. The timer kept running.');
      setParams({ attempt: r.attemptId });
    },
    onError: (e) => {
      exitFullscreen();
      toast.error(errorMessage(e));
    },
  });
  if (attemptId) return <QuizAttempt attemptId={attemptId} />;
  if (q.error) return <ErrorState message={errorMessage(q.error)} />;
  if (!q.data) return <Skeleton className="h-80" />;
  const { quiz, attempts } = q.data;
  const s = STATUS[quiz.status];
  const remaining = quiz.maxAttempts - attempts.length;
  const resuming = Boolean(quiz.openAttemptId);
  const strictRecovery = quiz.recoveryPolicy === 'TERMINATE_ON_REFRESH';
  const enter = async () => {
    if (start.isPending || !accepted) return;
    // Must run inside the click: browsers only allow full screen from a user gesture.
    if (quiz.requireFullscreen && fullscreenSupported() && !(await enterFullscreen())) toast.warning('Full screen could not be started. You’ll be asked again in the examination.');
    start.mutate();
  };
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const details: Array<[string, string | number]> = [
    ['Subject', quiz.subjectName ?? '—'],
    ['Questions', quiz.questionCount],
    ['Total marks', quiz.totalMarks],
    ['Marks per question', quiz.uniformMarks ? quiz.marksPerQuestion : 'Varies by question'],
    ['Negative marking', quiz.negativeMarking > 0 ? `−${quiz.negativeMarking} per wrong answer` : 'None'],
    ['Pass mark', quiz.passingPercentage === null ? 'None' : `${quiz.passingPercentage}% (${quiz.passingMarks} marks)`],
    ['Duration', quiz.durationMinutes ? `${quiz.durationMinutes} min` : 'Until the closing time'],
    ['Attempts', `${quiz.attemptsUsed} of ${quiz.maxAttempts} used`],
    ['Opens', formatDateTime(quiz.startAt)],
    ['Closes', formatDateTime(quiz.dueAt)],
  ];
  return (
    <div className="mx-auto max-w-3xl">
      <Link to="/student/quizzes" className="text-[13.5px] text-ink-muted hover:text-forest">← My quizzes</Link>
      <div className="surface mt-3 p-6 sm:p-8">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="eyebrow">Examination instructions</p>
            <h1 className="mt-1 font-display text-[28px] font-semibold leading-tight">{quiz.title}</h1>
          </div>
          <Badge tone={s.tone}>{s.label}</Badge>
        </div>
        <dl className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {details.map(([k, v]) => (
            <div key={k} className="rounded-lg bg-ivory px-3 py-2.5"><dt className="text-[12px] text-ink-muted">{k}</dt><dd className="mt-0.5 font-medium">{v}</dd></div>
          ))}
        </dl>

        <h2 className="mt-7 text-[15px] font-semibold">Feedback</h2>
        <p className="mt-1 text-[14px] text-ink-soft">{FEEDBACK_TEXT[quiz.feedbackMode]}</p>

        <h2 className="mt-6 text-[15px] font-semibold">Important instructions</h2>
        <ul className="mt-2 space-y-1.5 text-[14px] text-ink-soft">
          <li>• The timer starts only when you choose <strong>Enter examination</strong>. It is kept by the server and keeps running if you leave the page.</li>
          <li>• When time runs out, your saved answers are submitted automatically.</li>
          <li>• Answers are saved as you select them. If the connection drops, they are kept and saved again when it returns.</li>
          {quiz.negativeMarking > 0 && <li>• Wrong answers lose {plural(quiz.negativeMarking, 'mark')}; unanswered questions score zero.</li>}
          <li>• {quiz.navigationPolicy === 'sequential' ? 'Questions are answered in order. Once you move on, you can’t return to an earlier question.' : 'You can move between questions and mark them for review before submitting.'}</li>
          {quiz.requireFullscreen && <li>• The examination runs in full screen. Leaving full screen is recorded.</li>}
          <li>• Switching tabs or windows, leaving the page and using the browser’s Back button are recorded with the time.</li>
          <li>• {quiz.violationPolicy === 'TERMINATE_ATTEMPT' ? `After ${plural(quiz.violationLimit, 'violation')} the examination ends and your saved answers are submitted.` : 'Violations are reported to your teacher; they do not end the examination.'}</li>
          <li>• {strictRecovery ? 'Do not reload or close the page: reopening this examination ends your attempt and submits your saved answers.' : 'If the page reloads or your connection drops, reopen this quiz to continue where you left off. The timer is not reset.'}</li>
          <li>• Use one window only. Opening the examination in another tab moves it there.</li>
        </ul>

        {quiz.canStart ? (
          <div className="mt-7 space-y-4">
            {resuming && (
              <Notice tone={strictRecovery ? 'danger' : 'warning'} title="You have an examination in progress">
                {strictRecovery ? 'This examination does not allow recovery. Reopening it will end your attempt and submit the answers you saved.' : `You can continue where you left off${quiz.openAttemptDeadlineAt ? `; time runs out at ${formatDateTime(quiz.openAttemptDeadlineAt)}` : ''}.`}
              </Notice>
            )}
            <Checkbox checked={accepted} onChange={(e) => setAccepted(e.target.checked)} label="I have read and accept these examination instructions." />
            <Button size="lg" disabled={!accepted} loading={start.isPending} onClick={enter}>
              {resuming ? (strictRecovery ? 'Reopen and submit' : 'Resume examination') : attempts.length ? `Enter examination (attempt ${attempts.length + 1})` : 'Enter examination'}
            </Button>
          </div>
        ) : (
          <div className="mt-7">
            <Notice tone={quiz.status === 'missed' ? 'danger' : 'forest'}>
              {quiz.status === 'upcoming' ? `This quiz opens ${formatDateTime(quiz.startAt)}.` : quiz.status === 'missed' ? 'The deadline has passed.' : remaining <= 0 ? 'You’ve used all your attempts.' : 'This quiz is closed.'}
            </Notice>
          </div>
        )}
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
  attempt: {
    id: string; assignmentId: string; title: string; subjectName?: string; attemptNumber: number; startedAt?: string; submittedAt: string; timeTakenSeconds: number | null; autoSubmitted: boolean;
    submissionReason: 'manual' | 'timeout' | 'violation' | 'recovery_disabled'; terminated: boolean; terminationReason: string | null; violationCount: number;
    score: number; maxScore: number; percentage: number; passingPercentage: number | null; passed: boolean | null; correctCount: number; incorrectCount: number; unansweredCount: number; negativeMarking: number; showCorrectAnswers: boolean; feedbackMode: FeedbackMode;
  };
  topics: Array<{ name: string; accuracy: number; correct: number; total: number }>;
  strengths: string[];
  revisionTopics: string[];
  previousAttempts: Array<{ id: string; attemptNumber: number; percentage: number; submittedAt: string }>;
  feedbackLanguage?: ContentLanguage;
  /** `personal` is the personalised feedback (Phase 1); absent when answers are hidden or the question was not answered. */
  questions: Array<AttemptQuestion & { feedback?: Feedback & { personal?: PersonalFeedback | null } }>;
}

export function StudentResultPage() {
  const { attemptId } = useParams<{ attemptId: string }>();
  const navigate = useNavigate();
  const [lang, setLang] = useState<ContentLanguage>('en');
  const q = useQuery({ queryKey: ['student', 'result', attemptId, lang], queryFn: () => api.get<ResultView>(`/student/attempts/${attemptId}/result?lang=${lang}`), 
    // Keeps the page in place while switching language, but never shows one attempt's result under another's address.
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === attemptId ? prev : undefined),
  });
  if (q.error) return <ErrorState message={errorMessage(q.error)} />;
  if (!q.data) return <Skeleton className="h-96" />;
  const { attempt: a, topics, strengths, revisionTopics, previousAttempts, questions } = q.data;
  const grade = a.percentage >= 75 ? 'Excellent work' : a.percentage >= 50 ? 'Good effort' : 'Keep practising';
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      {a.terminated && (
        <Notice tone="danger" title="This examination was ended early">
          {a.terminationReason ?? 'The examination security policy ended this attempt.'} The answers you had saved were graded.
        </Notice>
      )}
      <section className="surface overflow-hidden">
        <div className="relative bg-forest px-6 py-8 text-ivory sm:px-8">
          <div className="pattern-grid absolute inset-0 opacity-60" aria-hidden />
          <div className="relative flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="eyebrow !text-gold">{a.subjectName} · Attempt {a.attemptNumber}</p>
              <h1 className="mt-1 font-display text-[28px] font-semibold text-ivory">{a.title}</h1>
              <p className="mt-1 text-[14px] text-ivory/70">{grade}. Submitted {formatDateTime(a.submittedAt)}{SUBMITTED_HOW[a.submissionReason] ?? ''}</p>
              {a.timeTakenSeconds !== null && <p className="mt-0.5 text-[13px] text-ivory/60">Time taken: {fmtDuration(a.timeTakenSeconds)}</p>}
            </div>
            <div className="text-left sm:text-right">
              <p className="font-display text-[52px] font-semibold leading-none text-gold tabular-nums">{fmtPct(a.percentage)}%</p>
              <p className="mt-1 text-[14px] text-ivory/80 tabular-nums">{a.score} / {a.maxScore} marks</p>
              {a.passed !== null && <span className={clsx('mt-2 inline-block rounded-md px-2.5 py-0.5 text-[13px] font-semibold', a.passed ? 'bg-success-50 text-success' : 'bg-danger-50 text-danger')}>{a.passed ? 'Passed' : 'Not passed'} · pass mark {a.passingPercentage}%</span>}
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
          {a.feedbackMode === 'SCORE_ONLY' ? (
            <Badge>Correct answers and explanations hidden by your teacher</Badge>
          ) : (
            <div role="group" aria-label="Feedback language" className="inline-flex rounded-lg border border-line bg-white p-0.5">
              {(['en', 'ta'] as const).map((l) => (
                <button key={l} type="button" aria-pressed={lang === l} onClick={() => setLang(l)} className={clsx('min-h-[36px] rounded-md px-3 text-[13px] font-medium transition-colors duration-150', lang === l ? 'bg-forest text-white' : 'text-ink-soft hover:text-forest')}>
                  {l === 'en' ? 'English' : <span lang="ta">தமிழ்</span>}
                </button>
              ))}
            </div>
          )}
        </div>
        <ol className="space-y-3">
          {questions.map((qq, i) => (
            <li key={qq.qid} className="surface p-5">
              <p className="text-[12.5px] text-ink-muted">Question {i + 1} · {qq.topic}</p>
              <p className="mt-1 font-medium">{qq.question}</p>
              {qq.numeric && (
                <p className={clsx('mt-3 rounded-lg px-3 py-2 text-[14px]', qq.feedback?.isCorrect ? 'bg-success-50 text-success' : qq.selectedOptionId ? 'bg-danger-50 text-danger' : 'bg-ivory text-ink-soft')}>
                  Your answer: <strong>{qq.selectedOptionId ?? 'none'}</strong>
                </p>
              )}
              <ul className="mt-3 space-y-1.5 empty:hidden">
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
              {qq.feedback?.personal ? <PersonalFeedbackPanel fb={qq.feedback.personal} attemptId={a.id} qid={qq.qid} marksAwarded={qq.feedback.marksAwarded} requested={q.data.feedbackLanguage} /> : qq.feedback && <FeedbackPanel q={qq} feedback={qq.feedback} />}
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
