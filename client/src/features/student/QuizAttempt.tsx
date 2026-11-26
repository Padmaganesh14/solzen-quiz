import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBlocker, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { CheckCircle2, ChevronLeft, ChevronRight, Clock, Loader2, XCircle } from 'lucide-react';
import { Button, ConfirmDialog, ErrorState, Notice, Skeleton } from '@/components/ui';
import type { Rewards } from '@portal/shared';
import { ApiError, api, errorMessage } from '@/lib/api';
import { showRewards } from './gamification';

export interface Feedback {
  isCorrect: boolean | null;
  marksAwarded: number;
  correctOptionId?: string;
  explanation?: string;
}
export interface AttemptQuestion {
  qid: string;
  question: string;
  options: Array<{ id: string; text: string }>;
  topic: string;
  marks: number;
  selectedOptionId: string | null;
  locked: boolean;
  feedback?: Feedback;
}
interface AttemptView {
  attemptId: string;
  status: 'in_progress' | 'submitted';
  title: string;
  subjectName: string;
  attemptNumber: number;
  maxAttempts: number;
  deadlineAt: string;
  serverNow: string;
  durationMinutes: number | null;
  displayMode: 'one' | 'list';
  immediateFeedback: boolean;
  negativeMarking: number;
  totalMarks: number;
  questions: AttemptQuestion[];
}

export function FeedbackPanel({ q, feedback }: { q: AttemptQuestion; feedback: Feedback }) {
  if (feedback.isCorrect === null) return <div className="mt-4 rounded-lg border border-line bg-ivory px-4 py-3 text-[14px] text-ink-muted">Not answered.</div>;
  const correctText = feedback.correctOptionId ? q.options.find((o) => o.id === feedback.correctOptionId)?.text : undefined;
  return (
    <div role="status" className={clsx('mt-4 rounded-lg border px-4 py-3 text-[14px]', feedback.isCorrect ? 'border-success/30 bg-success-50' : 'border-danger/25 bg-danger-50')}>
      <p className={clsx('flex items-center gap-2 font-semibold', feedback.isCorrect ? 'text-success' : 'text-danger')}>
        {feedback.isCorrect ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
        {feedback.isCorrect ? `Correct, +${feedback.marksAwarded} mark${feedback.marksAwarded === 1 ? '' : 's'}` : feedback.marksAwarded < 0 ? `Incorrect, ${feedback.marksAwarded} mark${feedback.marksAwarded === -1 ? '' : 's'}` : 'Incorrect'}
      </p>
      {!feedback.isCorrect && feedback.correctOptionId && (
        <p className="mt-1 text-ink">
          Correct answer: <strong>{feedback.correctOptionId}. {correctText}</strong>
        </p>
      )}
      {feedback.explanation && <p className="mt-1.5 text-ink-soft">{feedback.explanation}</p>}
    </div>
  );
}

function OptionList({ q, onSelect, disabled, name }: { q: AttemptQuestion; onSelect: (id: string) => void; disabled: boolean; name: string }) {
  return (
    <div role="radiogroup" aria-label="Answer options" className="mt-4 space-y-2">
      {q.options.map((o) => {
        const selected = q.selectedOptionId === o.id;
        const isCorrect = q.feedback?.correctOptionId === o.id;
        const isWrongPick = selected && q.feedback?.isCorrect === false;
        return (
          <label
            key={o.id}
            className={clsx(
              'flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-3 transition-colors',
              disabled && 'cursor-default',
              isCorrect ? 'border-success/50 bg-success-50' : isWrongPick ? 'border-danger/40 bg-danger-50' : selected ? 'border-forest bg-forest-50' : 'border-line bg-white hover:border-forest-500/40',
            )}
          >
            <input type="radio" name={name} className="mt-1 h-4 w-4 accent-forest" checked={selected} disabled={disabled} onChange={() => onSelect(o.id)} />
            <span className={clsx('grid h-6 w-6 shrink-0 place-items-center rounded-md text-[12.5px] font-semibold', selected ? 'bg-forest text-white' : 'bg-ivory text-ink-soft')}>{o.id}</span>
            <span className="text-[15px] leading-snug">{o.text}</span>
          </label>
        );
      })}
    </div>
  );
}

function useCountdown(deadline: string | undefined, serverNow: string | undefined) {
  // Correct for clock skew between the device and the server.
  const offset = useMemo(() => (serverNow ? new Date(serverNow).getTime() - Date.now() : 0), [serverNow]);
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    if (!deadline) return;
    const tick = () => setLeft(Math.max(0, new Date(deadline).getTime() - (Date.now() + offset)));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [deadline, offset]);
  return left;
}

const fmtTime = (ms: number) => {
  const s = Math.ceil(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
};

export function QuizAttempt({ attemptId }: { attemptId: string }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['student', 'attempt', attemptId], queryFn: () => api.get<AttemptView>(`/student/attempts/${attemptId}`), refetchOnWindowFocus: false, staleTime: Infinity });
  const [questions, setQuestions] = useState<AttemptQuestion[]>([]);
  const [index, setIndex] = useState(0);
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [checking, setChecking] = useState(false);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const finished = useRef(false);
  const view = q.data;

  useEffect(() => {
    if (view?.status === 'submitted') navigate(`/student/results/${attemptId}`, { replace: true });
    if (view?.questions) setQuestions(view.questions);
  }, [view, attemptId, navigate]);

  const left = useCountdown(view?.deadlineAt, view?.serverNow);
  const timed = Boolean(view?.durationMinutes) || (left !== null && left < 24 * 3600_000);

  const goToResult = useCallback(() => {
    finished.current = true;
    qc.invalidateQueries({ queryKey: ['student'] });
    qc.invalidateQueries({ queryKey: ['notifications'] }); // badge / level-up notifications
    navigate(`/student/results/${attemptId}`, { replace: true });
  }, [attemptId, navigate, qc]);

  const submit = useCallback(async () => {
    if (finished.current) return;
    setSubmitting(true);
    try {
      const res = await api.post<{ rewards?: Rewards | null }>(`/student/attempts/${attemptId}/submit`);
      // Rewards are computed by the server from the graded attempt; the client only displays them.
      showRewards(res?.rewards);
      goToResult();
    } catch (e) {
      toast.error(`${errorMessage(e, 'Submission failed')}. Your answers are saved; please try again.`);
    } finally {
      setSubmitting(false);
      setConfirmSubmit(false);
    }
  }, [attemptId, goToResult]);

  useEffect(() => {
    if (left === 0 && view?.status === 'in_progress' && !finished.current) {
      toast.message('Time is up. Submitting your answers.');
      submit();
    }
  }, [left, view?.status, submit]);

  const blocker = useBlocker(({ currentLocation, nextLocation }) => !finished.current && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (!finished.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  const saveAnswer = async (qid: string, selectedOptionId: string | null, lock = false) => {
    setSaving((s) => new Set(s).add(qid));
    try {
      const res = await api.put<{ question: AttemptQuestion }>(`/student/attempts/${attemptId}/answers`, { questionId: qid, selectedOptionId, lock });
      setQuestions((list) => list.map((x) => (x.qid === qid ? { ...x, ...res.question } : x)));
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 410) {
        toast.message(e.message);
        goToResult();
      } else toast.error(errorMessage(e, 'Your answer could not be saved. Check your connection.'));
      return false;
    } finally {
      setSaving((s) => {
        const n = new Set(s);
        n.delete(qid);
        return n;
      });
    }
  };

  const select = (qq: AttemptQuestion, optionId: string) => {
    if (qq.locked) return;
    setQuestions((list) => list.map((x) => (x.qid === qq.qid ? { ...x, selectedOptionId: optionId } : x)));
    saveAnswer(qq.qid, optionId);
  };

  const check = async (qq: AttemptQuestion) => {
    if (!qq.selectedOptionId) return;
    setChecking(true);
    await saveAnswer(qq.qid, qq.selectedOptionId, true);
    setChecking(false);
  };

  if (q.error) return <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  if (!view || !questions.length) return <Skeleton className="h-96" />;

  const answered = questions.filter((x) => x.selectedOptionId).length;
  const current = questions[index];
  const one = view.displayMode === 'one';

  const renderQuestion = (qq: AttemptQuestion, i: number) => (
    <article key={qq.qid} className="surface p-5 sm:p-6" aria-labelledby={`qt-${qq.qid}`}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-ink-muted">
        <span>Question {i + 1} of {questions.length} · {qq.topic}</span>
        <span>{qq.marks} mark{qq.marks === 1 ? '' : 's'}{view.negativeMarking ? ` · −${view.negativeMarking} if wrong` : ''}</span>
      </div>
      <h2 id={`qt-${qq.qid}`} className="text-[17px] font-medium leading-snug sm:text-[18px]">{qq.question}</h2>
      <OptionList q={qq} name={`q-${qq.qid}`} disabled={qq.locked} onSelect={(id) => select(qq, id)} />
      {qq.feedback && <FeedbackPanel q={qq} feedback={qq.feedback} />}
      <div className="mt-4 flex min-h-[20px] items-center justify-between gap-3">
        <span className="text-[12.5px] text-ink-muted" aria-live="polite">
          {saving.has(qq.qid) ? <span className="inline-flex items-center gap-1.5"><Loader2 className="h-3 w-3 animate-spin" /> Saving…</span> : qq.selectedOptionId ? (qq.locked ? 'Answer locked' : 'Saved') : ''}
        </span>
        {view.immediateFeedback && !qq.locked && (
          <Button size="sm" variant="secondary" disabled={!qq.selectedOptionId || saving.has(qq.qid)} loading={checking} onClick={() => check(qq)}>Check answer</Button>
        )}
      </div>
    </article>
  );

  return (
    <div className="mx-auto max-w-3xl">
      <header className="sticky top-16 z-20 -mx-4 mb-5 border-b border-line bg-ivory/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-xl sm:border sm:bg-white sm:px-5">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate font-semibold">{view.title}</p>
            <p className="text-[12.5px] text-ink-muted">{view.subjectName} · Attempt {view.attemptNumber} of {view.maxAttempts}</p>
          </div>
          {timed && left !== null && (
            <span className={clsx('flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-[14px] font-semibold tabular-nums', left < 60_000 ? 'bg-danger-50 text-danger' : left < 300_000 ? 'bg-warning-50 text-warning' : 'bg-forest-50 text-forest')} aria-label="Time remaining">
              <Clock className="h-4 w-4" /> {fmtTime(left)}
            </span>
          )}
        </div>
        <div className="mt-2.5 flex items-center gap-3">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuemin={0} aria-valuemax={questions.length} aria-valuenow={answered} aria-label="Questions answered">
            <div className="h-full rounded-full bg-forest transition-all" style={{ width: `${(answered / questions.length) * 100}%` }} />
          </div>
          <span className="shrink-0 text-[12.5px] tabular-nums text-ink-muted">{answered}/{questions.length} answered</span>
        </div>
      </header>

      {view.immediateFeedback && <div className="mb-4"><Notice tone="forest">Select an answer and choose <strong>Check answer</strong> to see feedback. Checked answers can’t be changed.</Notice></div>}

      {one ? (
        <>
          {renderQuestion(current, index)}
          <nav className="mt-4 flex items-center justify-between gap-3" aria-label="Question navigation">
            <Button variant="secondary" icon={ChevronLeft} disabled={index === 0} onClick={() => setIndex(index - 1)}>Previous</Button>
            {index < questions.length - 1 ? (
              <Button onClick={() => setIndex(index + 1)}>Next <ChevronRight className="h-4 w-4" /></Button>
            ) : (
              <Button variant="gold" onClick={() => setConfirmSubmit(true)}>Finish & submit</Button>
            )}
          </nav>
          <div className="mt-6 flex flex-wrap gap-1.5" aria-label="Jump to question">
            {questions.map((x, i) => (
              <button
                key={x.qid}
                onClick={() => setIndex(i)}
                aria-current={i === index ? 'step' : undefined}
                aria-label={`Question ${i + 1}${x.selectedOptionId ? ', answered' : ''}`}
                className={clsx('h-9 w-9 rounded-md border text-[13px] tabular-nums', i === index ? 'border-forest bg-forest text-white' : x.feedback ? (x.feedback.isCorrect ? 'border-success/40 bg-success-50 text-success' : 'border-danger/30 bg-danger-50 text-danger') : x.selectedOptionId ? 'border-forest-500/40 bg-forest-50 text-forest' : 'border-line bg-white text-ink-soft')}
              >
                {i + 1}
              </button>
            ))}
          </div>
        </>
      ) : (
        <div className="space-y-4">
          {questions.map(renderQuestion)}
          <div className="flex justify-end"><Button variant="gold" size="lg" onClick={() => setConfirmSubmit(true)}>Finish & submit</Button></div>
        </div>
      )}

      <ConfirmDialog
        open={confirmSubmit}
        onClose={() => setConfirmSubmit(false)}
        onConfirm={submit}
        loading={submitting}
        title="Submit your answers?"
        confirmLabel="Submit"
        message={answered < questions.length ? `You have ${questions.length - answered} unanswered question${questions.length - answered === 1 ? '' : 's'}. Unanswered questions score zero.` : 'You’ve answered every question. You can’t change answers after submitting.'}
      />
      <ConfirmDialog
        open={blocker.state === 'blocked'}
        onClose={() => blocker.reset?.()}
        onConfirm={() => blocker.proceed?.()}
        title="Leave this quiz?"
        confirmLabel="Leave"
        message={`Your answers are saved and you can resume later${timed ? ', but the timer keeps running' : ''}. The quiz is not submitted until you choose Submit.`}
      />
    </div>
  );
}
