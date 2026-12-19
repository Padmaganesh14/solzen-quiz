import { useCallback, useEffect, useRef, useState } from 'react';
import { useBlocker, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { AlertTriangle, Bookmark, CheckCircle2, ChevronLeft, ChevronRight, Clock, CloudOff, Loader2, Maximize, ShieldAlert, XCircle } from 'lucide-react';
import { MAX_NUMERIC_ANSWER, readNumericAnswer, unitHint, type Confidence, ContentLanguage, FeedbackMode, NavigationPolicy, RecoveryPolicy, Rewards, ViolationPolicy, ViolationResponse, ViolationType } from '@portal/shared';
import { Button, ConfirmDialog, ErrorState, Modal, Notice, Skeleton } from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { showRewards } from './gamification';
import { ConfidencePicker, ReadInTamilButton, langProps, tamilPendingText } from './feedbackUi';
import { AnswerSaver, PAGE_EXAM_KEY, enterFullscreen, examApi, exitFullscreen, fullscreenSupported, isFullscreen, isRetryable, nextSeq, type SaveStatus } from './examSession';

export interface Feedback {
  isCorrect: boolean | null;
  marksAwarded: number;
  correctOptionId?: string;
  explanation?: string;
  /** Numeric questions: the right number with its unit. */
  correctAnswer?: string;
  unitProblem?: 'missing' | 'wrong' | null;
}
export interface AttemptQuestion {
  qid: string;
  question: string;
  options: Array<{ id: string; text: string }>;
  topic: string;
  marks: number;
  /** The chosen option or, for a numeric question, what the student typed. */
  selectedOptionId: string | null;
  /** Numeric questions have no options; the student types the answer. */
  numeric?: { unit?: string; unitRequired: boolean };
  locked: boolean;
  markedForReview?: boolean;
  /** Sure / Not sure / Guessed, as saved on the server. */
  confidence?: Confidence | null;
  /** Language the question was read in when last saved. */
  language?: ContentLanguage;
  /** Time on the question saved so far (ms); a resumed attempt continues from it. */
  timeMs?: number | null;
  feedback?: Feedback;
}
export interface AttemptView {
  attemptId: string;
  status: 'in_progress' | 'submitted';
  title: string;
  subjectName: string;
  attemptNumber: number;
  maxAttempts: number;
  deadlineAt: string;
  serverNow: string;
  remainingMs: number;
  durationMinutes: number | null;
  displayMode: 'one' | 'list';
  immediateFeedback: boolean;
  negativeMarking: number;
  totalMarks: number;
  currentIndex: number;
  violationCount: number;
  navigationPolicy: NavigationPolicy;
  requireFullscreen: boolean;
  violationPolicy: ViolationPolicy;
  violationLimit: number;
  recoveryPolicy: RecoveryPolicy;
  feedbackMode: FeedbackMode;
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
          Correct answer: <strong>{feedback.correctAnswer ?? `${feedback.correctOptionId}. ${correctText}`}</strong>
        </p>
      )}
      {feedback.unitProblem && <p className="mt-1 text-ink">Your number is right, but the unit is {feedback.unitProblem}.</p>}
      {feedback.explanation && <p className="mt-1.5 text-ink-soft">{feedback.explanation}</p>}
    </div>
  );
}

/** A typed number. Saved whenever it can be read; text that is not a number is not an answer. */
function NumberAnswer({ q, onAnswer, disabled, labelledBy }: { q: AttemptQuestion; onAnswer: (text: string | null) => void; disabled: boolean; labelledBy: string }) {
  const { unit, unitRequired } = q.numeric!;
  const [text, setText] = useState(q.selectedOptionId ?? '');
  const focused = useRef(false);
  // The saved answer can change elsewhere (a resumed page); never while the student is typing.
  useEffect(() => {
    if (!focused.current) setText((t) => q.selectedOptionId ?? (readNumericAnswer(t) ? '' : t));
  }, [q.selectedOptionId]);
  const read = readNumericAnswer(text);
  const problem = !text.trim() ? '' : !read ? 'Enter a number, such as 12.5 or 3/4. This is not saved yet.' : unit && unitRequired && !read.unit ? `Add the unit, for example ${text.trim()} ${unit}.` : '';
  return (
    <div className="mt-4">
      <div className="flex max-w-sm items-center gap-3">
        <input
          className="input text-[17px]"
          aria-labelledby={labelledBy}
          aria-describedby={`hint-${q.qid}`}
          aria-invalid={Boolean(problem)}
          autoComplete="off"
          maxLength={MAX_NUMERIC_ANSWER}
          placeholder="Your answer"
          value={text}
          disabled={disabled}
          onFocus={() => { focused.current = true; }}
          onBlur={() => { focused.current = false; }}
          onChange={(e) => {
            const next = e.target.value;
            setText(next);
            const answer = readNumericAnswer(next) ? next.trim() : null;
            if (answer !== q.selectedOptionId) onAnswer(answer);
          }}
        />
        {unit && <span className="shrink-0 text-[16px] font-medium text-ink-soft">{unit}</span>}
      </div>
      <p id={`hint-${q.qid}`} role="status" className={clsx('mt-1.5 text-[13px]', problem ? 'text-danger' : 'text-ink-muted')}>{problem || unitHint({ unit, unitRequired })}</p>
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

/**
 * Remaining time from the server's `remainingMs`, counted on the monotonic clock so changing the
 * device clock neither adds nor removes time. The server deadline stays authoritative.
 */
function useCountdown(remainingMs: number, receivedAt: number) {
  const [left, setLeft] = useState(remainingMs);
  useEffect(() => {
    const end = receivedAt + remainingMs;
    const tick = () => setLeft(Math.max(0, end - performance.now()));
    tick();
    const t = setInterval(tick, 500);
    return () => clearInterval(t);
  }, [remainingMs, receivedAt]);
  return left;
}

export const fmtTime = (ms: number) => {
  const s = Math.ceil(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
};

/**
 * Examination page. On load it first re-attaches to the attempt with this page's session key:
 * the server decides whether that is the same page, an allowed recovery, or (when recovery is
 * disabled) the end of the attempt. Only then are the questions and saved answers fetched.
 */
export function QuizAttempt({ attemptId }: { attemptId: string }) {
  const navigate = useNavigate();
  const session = useQuery({
    queryKey: ['student', 'exam-session', attemptId, PAGE_EXAM_KEY],
    queryFn: () => examApi.resume(attemptId),
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnWindowFocus: false,
    retry: (n, e) => isRetryable(e) && n < 4,
  });
  const open = session.data?.status === 'in_progress';
  const view = useQuery({
    queryKey: ['student', 'attempt', attemptId],
    queryFn: async () => ({ ...(await api.get<AttemptView>(`/student/attempts/${attemptId}`)), receivedAt: performance.now() }),
    enabled: open,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
    gcTime: 0,
  });

  useEffect(() => {
    const s = session.data;
    if (!s || s.status === 'in_progress') return;
    if (s.terminated) toast.error(s.reason ? `Your examination was ended: ${s.reason}` : 'Your examination was ended.');
    navigate(`/student/results/${attemptId}`, { replace: true });
  }, [session.data, attemptId, navigate]);
  useEffect(() => {
    if (view.data?.status === 'submitted') navigate(`/student/results/${attemptId}`, { replace: true });
  }, [view.data, attemptId, navigate]);

  const error = session.error ?? view.error;
  if (error) return <ErrorState message={errorMessage(error)} onRetry={() => (session.error ? session.refetch() : view.refetch())} />;
  if (!view.data || view.data.status !== 'in_progress') return <Skeleton className="h-96" />;
  return <ExamRunner key={view.dataUpdatedAt} view={view.data} reload={() => view.refetch()} />;
}

const SAVE_LABEL: Record<SaveStatus, string> = { saved: 'All answers saved', saving: 'Saving…', retrying: 'Connection lost. Retrying…' };

function ExamRunner({ view, reload }: { view: AttemptView & { receivedAt: number }; reload: () => void }) {
  const attemptId = view.attemptId;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const sequential = view.navigationPolicy === 'sequential';
  const one = sequential || view.displayMode === 'one';
  const [questions, setQuestions] = useState<AttemptQuestion[]>(view.questions);
  const [index, setIndex] = useState(Math.min(view.currentIndex, view.questions.length - 1));
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');
  const [unsaved, setUnsaved] = useState(0);
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const [checking, setChecking] = useState(false);
  const [moving, setMoving] = useState(false);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [warning, setWarning] = useState<ViolationResponse | null>(null);
  const [violations, setViolations] = useState(view.violationCount);
  const [sessionLost, setSessionLost] = useState(false);
  const needsFullscreen = view.requireFullscreen && fullscreenSupported();
  const [fullscreen, setFullscreen] = useState(() => isFullscreen());
  const finished = useRef(false);
  const autoSubmitting = useRef(false);
  const wasFullscreen = useRef(isFullscreen());
  const lastReport = useRef(0);
  const left = useCountdown(view.remainingMs, view.receivedAt);

  /* ------------------------- Read in Tamil, time ------------------------- */

  // Language each question is shown in. Starts from what was saved, so a resumed attempt looks the same.
  const [shown, setShown] = useState<Record<string, ContentLanguage>>(() => Object.fromEntries(view.questions.map((q) => [q.qid, q.language ?? 'en'])));
  const wantsTamil = Object.values(shown).includes('ta');
  const translations = useQuery({
    queryKey: ['student', 'translations', attemptId, 'ta'],
    queryFn: () => api.get<{ items: Record<string, { question: string; options: Array<{ id: string; text: string }> }>; missing: number }>(`/student/attempts/${attemptId}/translations?lang=ta`),
    enabled: wantsTamil,
    staleTime: 5 * 60_000,
    retry: (n, e) => isRetryable(e) && n < 2,
  });
  // Device-measured time per question (informational; the server's timer is what counts).
  const spent = useRef(new Map<string, number>(view.questions.map((q) => [q.qid, q.timeMs ?? 0])));
  /** The language actually on screen: a question whose Tamil isn't ready is read in English, and saved as such. */
  const readIn = (qid: string, wanted = shown[qid] ?? 'en'): ContentLanguage => (wanted === 'ta' && translations.data?.items[qid] ? 'ta' : 'en');
  const mark = useRef(performance.now());
  const charge = (qid: string) => {
    const now = performance.now();
    spent.current.set(qid, (spent.current.get(qid) ?? 0) + (now - mark.current));
    mark.current = now;
    return Math.round(spent.current.get(qid)!);
  };

  /* ------------------------------ Leaving ------------------------------ */

  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    exitFullscreen();
    qc.invalidateQueries({ queryKey: ['student'] });
    qc.invalidateQueries({ queryKey: ['notifications'] }); // badge / level-up notifications
    navigate(`/student/results/${attemptId}`, { replace: true });
  }, [attemptId, navigate, qc]);

  /** Server answers that end or suspend the examination on this page. */
  const handleFatal = useCallback(
    (e: unknown) => {
      if (finished.current) return;
      if (e instanceof ApiError) {
        if (e.status === 410) {
          toast.message(e.message);
          return finish();
        }
        if (e.code === 'EXAM_SESSION_REPLACED') return setSessionLost(true);
        if (e.code === 'ATTEMPT_TERMINATED') {
          toast.error(e.message);
          return finish();
        }
        if (e.status === 409 && /already been submitted/.test(e.message)) return finish();
      }
      toast.error(errorMessage(e, 'That didn’t work. Please try again.'));
    },
    [finish],
  );

  /* ------------------------------ Autosave ----------------------------- */

  type SaveResult = { stale: boolean; question: AttemptQuestion };
  const onSaved = useRef<(qid: string, r: SaveResult, stillPending: boolean) => void>(() => undefined);
  onSaved.current = (qid, r, stillPending) => {
    // A newer local choice is still queued: keep showing it. Otherwise take the server's view
    // (which also carries feedback, or the stored answer when this save was stale).
    if (!stillPending) setQuestions((list) => list.map((x) => (x.qid === qid ? { ...x, ...r.question } : x)));
  };
  const onFatal = useRef(handleFatal);
  onFatal.current = handleFatal;
  const [saver] = useState(
    () =>
      new AnswerSaver<SaveResult>(({ qid, selectedOptionId, seq, confidence, language, timeMs }) => examApi.answer<SaveResult>(attemptId, { questionId: qid, selectedOptionId, seq, ...(confidence !== undefined ? { confidence } : {}), ...(language ? { language } : {}), ...(timeMs !== undefined ? { timeMs } : {}) }), {
        status: (s, n) => {
          setSaveStatus(s);
          setUnsaved(n);
        },
        saved: (qid, r, p) => onSaved.current(qid, r, p),
        fatal: (e) => onFatal.current(e),
      }),
  );
  useEffect(() => {
    saver.activate();
    const up = () => {
      setOnline(true);
      saver.flush();
    };
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
      saver.dispose();
    };
  }, [saver]);

  const select = (q: AttemptQuestion, optionId: string | null) => {
    if (q.locked || finished.current || sessionLost) return;
    // A new answer asks again how sure the student is.
    setQuestions((list) => list.map((x) => (x.qid === q.qid ? { ...x, selectedOptionId: optionId, confidence: null } : x)));
    saver.enqueue(q.qid, optionId, { confidence: null, language: readIn(q.qid), timeMs: charge(q.qid) });
  };

  const chooseConfidence = (q: AttemptQuestion, confidence: Confidence) => {
    if (q.locked || finished.current || sessionLost || !q.selectedOptionId) return;
    setQuestions((list) => list.map((x) => (x.qid === q.qid ? { ...x, confidence } : x)));
    saver.enqueue(q.qid, q.selectedOptionId, { confidence, language: readIn(q.qid), timeMs: charge(q.qid) });
  };

  const toggleLanguage = (q: AttemptQuestion, editable: boolean) => {
    const next: ContentLanguage = (shown[q.qid] ?? 'en') === 'ta' ? 'en' : 'ta';
    setShown((m) => ({ ...m, [q.qid]: next }));
    // An answered question records the language it is now read in (feeds the language-barrier measures).
    if (editable && q.selectedOptionId && !q.locked && !finished.current && !sessionLost) saver.enqueue(q.qid, q.selectedOptionId, { confidence: q.confidence ?? null, language: readIn(q.qid, next), timeMs: charge(q.qid) });
  };

  // Tamil text that arrives after an answer was given: record that the question is now read in Tamil.
  useEffect(() => {
    if (!translations.data || finished.current || sessionLost) return;
    questions.forEach((q, i) => {
      if (!q.selectedOptionId || q.locked || (sequential && i !== index) || readIn(q.qid) !== 'ta' || q.language === 'ta') return;
      saver.enqueue(q.qid, q.selectedOptionId, { confidence: q.confidence ?? null, language: 'ta', timeMs: Math.round(spent.current.get(q.qid) ?? 0) });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, when the translations arrive
  }, [translations.data]);

  /** INSTANT feedback: lock the answer and show the server's verdict. */
  const check = async (q: AttemptQuestion) => {
    if (!q.selectedOptionId) return;
    setChecking(true);
    try {
      await saver.drain();
      const r = await examApi.answer<SaveResult>(attemptId, { questionId: q.qid, selectedOptionId: q.selectedOptionId, lock: true, seq: nextSeq(), confidence: q.confidence ?? null, language: readIn(q.qid), timeMs: charge(q.qid) });
      setQuestions((list) => list.map((x) => (x.qid === q.qid ? { ...x, ...r.question } : x)));
    } catch (e) {
      if (isRetryable(e)) toast.error('Couldn’t check your answer. Check your connection and try again.');
      else handleFatal(e);
    } finally {
      setChecking(false);
    }
  };

  const toggleReview = (q: AttemptQuestion) => {
    const marked = !q.markedForReview;
    setQuestions((list) => list.map((x) => (x.qid === q.qid ? { ...x, markedForReview: marked } : x)));
    examApi.review(attemptId, q.qid, marked).catch((e) => {
      setQuestions((list) => list.map((x) => (x.qid === q.qid ? { ...x, markedForReview: !marked } : x)));
      if (isRetryable(e)) toast.error('Couldn’t save the review mark. Try again when you’re back online.');
      else handleFatal(e);
    });
  };

  /* ----------------------------- Navigation ---------------------------- */

  const goTo = async (i: number) => {
    if (i < 0 || i >= questions.length || i === index) return;
    if (one && questions[index]) charge(questions[index].qid);
    if (!sequential) {
      setIndex(i);
      examApi.navigate(attemptId, i).catch((e) => !isRetryable(e) && handleFatal(e)); // position only, for recovery
      return;
    }
    if (i !== index + 1) return;
    setMoving(true);
    try {
      // The current answer must reach the server before the question closes.
      if (!(await saver.drain())) throw new ApiError(503, 'SERVER_UNAVAILABLE', 'Your answer isn’t saved yet.');
      await examApi.navigate(attemptId, i);
      setIndex(i);
    } catch (e) {
      if (isRetryable(e)) toast.error('Can’t move on until your answer is saved. Check your connection.');
      else handleFatal(e);
    } finally {
      setMoving(false);
    }
  };

  /* ----------------------------- Submission ---------------------------- */

  const submit = useCallback(
    async (auto: boolean) => {
      if (finished.current) return;
      setSubmitting(true);
      const saved = await saver.drain(auto ? 4000 : 6000);
      if (!saved && !auto) {
        setSubmitting(false);
        setConfirmSubmit(false);
        toast.error('Some answers aren’t saved yet. Check your connection; we’ll keep retrying.');
        return;
      }
      for (let tries = 0; tries < (auto ? 5 : 1); tries++) {
        try {
          const res = await examApi.submit<{ rewards?: Rewards | null }>(attemptId);
          // Rewards and scores are computed by the server from the graded attempt; the client only displays them.
          showRewards(res?.rewards);
          return finish();
        } catch (e) {
          if (!isRetryable(e)) {
            setSubmitting(false);
            return handleFatal(e);
          }
          if (auto) await new Promise((r) => setTimeout(r, 1500 * (tries + 1)));
        }
      }
      setSubmitting(false);
      setConfirmSubmit(false);
      // The server closes overdue attempts on its own, so nothing is lost if this keeps failing.
      toast.error(auto ? 'Time is up. We’ll submit your saved answers as soon as the connection returns.' : 'Submission failed. Your answers are saved; please try again.');
    },
    [attemptId, finish, handleFatal, saver],
  );

  useEffect(() => {
    if (left === 0 && !finished.current && !autoSubmitting.current) {
      autoSubmitting.current = true;
      toast.message('Time is up. Submitting your answers.');
      void submit(true);
    }
  }, [left, submit]);

  /* ------------------------------ Security ----------------------------- */

  const report = useCallback(
    async (type: ViolationType, detail?: string) => {
      if (finished.current || sessionLost) return;
      // One incident often fires several events (blur + visibilitychange); the server also de-duplicates.
      if (Date.now() - lastReport.current < 1500) return;
      lastReport.current = Date.now();
      try {
        const r = await examApi.violation(attemptId, type, detail);
        if (r.terminated) {
          toast.error(r.message);
          return finish();
        }
        if (r.recorded && r.violationCount > violations) setWarning(r);
        setViolations(r.violationCount);
      } catch (e) {
        if (!isRetryable(e)) handleFatal(e);
      }
    },
    [attemptId, finish, handleFatal, sessionLost, violations],
  );
  const reportRef = useRef(report);
  reportRef.current = report;

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') void reportRef.current('VISIBILITY_HIDDEN');
    };
    const onBlur = () => {
      // When the page is hidden, the visibility event already covers it.
      setTimeout(() => {
        if (document.visibilityState === 'visible' && !document.hasFocus()) void reportRef.current('TAB_SWITCH', 'Window lost focus');
      }, 50);
    };
    const onFullscreen = () => {
      const now = isFullscreen();
      setFullscreen(now);
      if (now) wasFullscreen.current = true;
      else if (wasFullscreen.current && !finished.current) void reportRef.current('FULLSCREEN_EXIT');
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      // Browsers show their own generic prompt; a reload is detected and handled by the server on return.
      if (!finished.current) e.preventDefault();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    document.addEventListener('fullscreenchange', onFullscreen);
    document.addEventListener('webkitfullscreenchange', onFullscreen);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('fullscreenchange', onFullscreen);
      document.removeEventListener('webkitfullscreenchange', onFullscreen);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, []);

  // In-app navigation, including the browser Back button (a POP), is held while the examination runs.
  const lastAction = useRef<string>('PUSH');
  const blocker = useBlocker(({ currentLocation, nextLocation, historyAction }) => {
    const leaving = !finished.current && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search);
    if (leaving) lastAction.current = historyAction;
    return leaving;
  });
  useEffect(() => {
    if (blocker.state === 'blocked') void reportRef.current(lastAction.current === 'POP' ? 'BACK_NAVIGATION' : 'NAVIGATION_AWAY');
  }, [blocker.state]);

  const reclaim = async () => {
    try {
      const s = await examApi.resume(attemptId);
      if (s.status !== 'in_progress') {
        if (s.terminated) toast.error(s.reason ?? 'Your examination was ended.');
        return finish();
      }
      setSessionLost(false);
      reload();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  /* -------------------------------- View ------------------------------- */

  const answered = questions.filter((x) => x.selectedOptionId).length;
  const reviewCount = questions.filter((x) => x.markedForReview).length;
  const withoutConfidence = questions.filter((x) => x.selectedOptionId && !x.confidence).length;
  const current = questions[index];
  const terminatePolicy = view.violationPolicy === 'TERMINATE_ATTEMPT';
  const blockedByFullscreen = needsFullscreen && !fullscreen;

  const renderQuestion = (q: AttemptQuestion, i: number) => {
    const frozen = q.locked || (sequential && i !== index);
    const lang = shown[q.qid] ?? 'en';
    const tamil = lang === 'ta' ? translations.data?.items[q.qid] : undefined;
    const tamilMissing = lang === 'ta' && translations.isSuccess && !tamil;
    // The Tamil text replaces only what is displayed; ids, answers and saving are unchanged.
    const display = tamil ? { ...q, question: tamil.question, options: tamil.options } : q;
    const textLang: ContentLanguage = tamil ? 'ta' : 'en';
    return (
      <article key={q.qid} id={`exam-q-${i}`} className="surface scroll-mt-28 p-5 sm:p-6" aria-labelledby={`qt-${q.qid}`}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-ink-muted">
          <span>Question {i + 1} of {questions.length} · {q.topic}</span>
          <span className="flex items-center gap-2">
            <span>{q.marks} mark{q.marks === 1 ? '' : 's'}{view.negativeMarking ? ` · −${view.negativeMarking} if wrong` : ''}</span>
            <ReadInTamilButton lang={lang} loading={lang === 'ta' && translations.isLoading} onToggle={() => toggleLanguage(q, !frozen)} />
          </span>
        </div>
        {tamilMissing && <p className="mb-2 text-[13px] text-ink-muted" role="status">{tamilPendingText}</p>}
        <h2 id={`qt-${q.qid}`} className="text-[17px] font-medium leading-snug sm:text-[18px]" {...langProps(textLang)}>{display.question}</h2>
        {q.numeric ? <NumberAnswer q={q} labelledBy={`qt-${q.qid}`} disabled={frozen} onAnswer={(text) => select(q, text)} /> : <div {...langProps(textLang)}><OptionList q={display} name={`q-${q.qid}`} disabled={frozen} onSelect={(id) => select(q, id)} /></div>}
        {q.selectedOptionId && !q.feedback && <ConfidencePicker value={q.confidence} onChange={(c) => chooseConfidence(q, c)} disabled={frozen} lang={textLang} name={`conf-${q.qid}`} />}
        {q.feedback && <FeedbackPanel q={q} feedback={q.feedback} />}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          {!sequential ? (
            <button type="button" onClick={() => toggleReview(q)} aria-pressed={Boolean(q.markedForReview)} className={clsx('inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] font-medium', q.markedForReview ? 'border-gold-600/40 bg-gold-50 text-gold-600' : 'border-line bg-white text-ink-soft hover:text-forest')}>
              <Bookmark className={clsx('h-3.5 w-3.5', q.markedForReview && 'fill-current')} /> {q.markedForReview ? 'Marked for review' : 'Mark for review'}
            </button>
          ) : <span />}
          {view.immediateFeedback && !q.locked && (
            <Button size="sm" variant="secondary" disabled={!q.selectedOptionId || !q.confidence || frozen} loading={checking} onClick={() => check(q)}>Check answer</Button>
          )}
        </div>
      </article>
    );
  };

  return (
    // Covers the portal's navigation: only the examination is on screen.
    <div className="fixed inset-0 z-[45] flex flex-col bg-ivory" role="region" aria-label="Examination">
      <header className="border-b border-line bg-white px-4 py-3 sm:px-6">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate font-semibold">{view.title}</p>
            <p className="truncate text-[12.5px] text-ink-muted">{view.subjectName} · Attempt {view.attemptNumber} of {view.maxAttempts}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            <span className={clsx('hidden items-center gap-1.5 text-[12.5px] sm:inline-flex', saveStatus === 'retrying' || !online ? 'text-danger' : 'text-ink-muted')} aria-live="polite">
              {saveStatus === 'saving' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : saveStatus === 'retrying' || !online ? <CloudOff className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5 text-success" />}
              {!online && unsaved ? `Offline · ${unsaved} unsaved` : SAVE_LABEL[saveStatus]}
            </span>
            <span className={clsx('flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[14px] font-semibold tabular-nums', left < 60_000 ? 'bg-danger-50 text-danger' : left < 300_000 ? 'bg-warning-50 text-warning' : 'bg-forest-50 text-forest')} role="timer" aria-label="Time remaining">
              <Clock className="h-4 w-4" /> {fmtTime(left)}
            </span>
            <Button variant="gold" size="sm" onClick={() => setConfirmSubmit(true)} disabled={submitting}>Submit</Button>
          </div>
        </div>
        <div className="mx-auto mt-2.5 flex max-w-6xl items-center gap-3">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuemin={0} aria-valuemax={questions.length} aria-valuenow={answered} aria-label="Questions answered">
            <div className="h-full rounded-full bg-forest transition-all" style={{ width: `${(answered / questions.length) * 100}%` }} />
          </div>
          <span className="shrink-0 text-[12.5px] tabular-nums text-ink-muted">{answered}/{questions.length} answered</span>
        </div>
        <p className="mx-auto mt-1 max-w-6xl text-[12px] text-ink-muted sm:hidden" aria-hidden>{!online && unsaved ? `Offline · ${unsaved} unsaved` : SAVE_LABEL[saveStatus]}</p>
      </header>

      <div className="flex-1 overflow-y-auto">
        {blockedByFullscreen ? (
          <div className="mx-auto mt-16 max-w-md px-4 text-center">
            <Maximize className="mx-auto h-10 w-10 text-forest" aria-hidden />
            <h2 className="mt-4 font-display text-[22px] font-semibold">Full screen is required</h2>
            <p className="mt-2 text-[14.5px] text-ink-soft">This examination must be taken in full screen. The timer is still running.{terminatePolicy ? ' Leaving full screen counts as a violation.' : ''}</p>
            <Button className="mt-6" size="lg" icon={Maximize} onClick={() => void enterFullscreen()}>Return to full screen</Button>
          </div>
        ) : (
          <div className="mx-auto grid max-w-6xl gap-5 px-4 py-5 sm:px-6 lg:grid-cols-[minmax(0,1fr)_260px]">
            <main className="min-w-0 space-y-4">
              {sequential && <Notice tone="forest">Questions are answered in order. When you move on, you can’t return to earlier questions.</Notice>}
              {view.immediateFeedback && <Notice tone="forest">Select an answer, say how sure you are, and choose <strong>Check answer</strong> to see feedback. Checked answers can’t be changed.</Notice>}
              {one ? (
                <>
                  {renderQuestion(current, index)}
                  <nav className="flex items-center justify-between gap-3" aria-label="Question navigation">
                    {!sequential ? <Button variant="secondary" icon={ChevronLeft} disabled={index === 0} onClick={() => goTo(index - 1)}>Previous</Button> : <span />}
                    {index < questions.length - 1 ? (
                      <Button loading={moving} onClick={() => goTo(index + 1)}>{sequential ? 'Save & next' : 'Next'} <ChevronRight className="h-4 w-4" /></Button>
                    ) : (
                      <Button variant="gold" onClick={() => setConfirmSubmit(true)}>Finish & submit</Button>
                    )}
                  </nav>
                </>
              ) : (
                questions.map(renderQuestion)
              )}
            </main>

            <aside className="space-y-4 lg:sticky lg:top-5 lg:self-start">
              <section className="surface p-4" aria-label="Question palette">
                <p className="mb-3 text-[13px] font-semibold">Questions</p>
                <div className="grid grid-cols-6 gap-1.5 sm:grid-cols-10 lg:grid-cols-5">
                  {questions.map((x, i) => {
                    const reachable = !sequential || i === index;
                    return (
                      <button
                        key={x.qid}
                        type="button"
                        disabled={!reachable}
                        onClick={() => (one ? goTo(i) : document.getElementById(`exam-q-${i}`)?.scrollIntoView({ behavior: 'smooth' }))}
                        aria-current={one && i === index ? 'step' : undefined}
                        aria-label={`Question ${i + 1}: ${x.selectedOptionId ? 'answered' : 'not answered'}${x.markedForReview ? ', marked for review' : ''}`}
                        className={clsx(
                          'relative h-9 rounded-md border text-[13px] tabular-nums disabled:cursor-not-allowed disabled:opacity-60',
                          one && i === index ? 'border-forest bg-forest text-white' : x.feedback ? (x.feedback.isCorrect ? 'border-success/40 bg-success-50 text-success' : 'border-danger/30 bg-danger-50 text-danger') : x.selectedOptionId ? 'border-forest-500/40 bg-forest-50 text-forest' : 'border-line bg-white text-ink-soft',
                        )}
                      >
                        {i + 1}
                        {x.markedForReview && <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full border border-white bg-gold-600" aria-hidden />}
                      </button>
                    );
                  })}
                </div>
                <ul className="mt-3 space-y-1 text-[12px] text-ink-muted">
                  <li className="flex items-center gap-2"><span className="h-3 w-3 rounded-sm border border-forest-500/40 bg-forest-50" /> Answered ({answered})</li>
                  <li className="flex items-center gap-2"><span className="h-3 w-3 rounded-sm border border-line bg-white" /> Not answered ({questions.length - answered})</li>
                  {!sequential && <li className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full bg-gold-600" /> Marked for review ({reviewCount})</li>}
                </ul>
              </section>
              <section className="surface p-4 text-[12.5px] text-ink-muted">
                <p className="flex items-center gap-1.5 font-semibold text-ink"><ShieldAlert className="h-4 w-4 text-warning" /> Examination rules</p>
                <p className="mt-1.5">Switching tabs, leaving the page{view.requireFullscreen ? ', leaving full screen' : ''} or going back are recorded.</p>
                {terminatePolicy && <p className="mt-1">The examination ends after {view.violationLimit} violation{view.violationLimit === 1 ? '' : 's'}. Recorded: <strong className="text-ink">{violations}</strong>.</p>}
              </section>
            </aside>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmSubmit}
        onClose={() => setConfirmSubmit(false)}
        onConfirm={() => void submit(false)}
        loading={submitting}
        title="Submit your examination?"
        confirmLabel="Submit"
        message={
          <>
            <p>{answered < questions.length ? `You have ${questions.length - answered} unanswered question${questions.length - answered === 1 ? '' : 's'}. Unanswered questions score zero.` : 'You’ve answered every question.'}</p>
            {reviewCount > 0 && <p className="mt-1.5">{reviewCount} question{reviewCount === 1 ? ' is' : 's are'} marked for review.</p>}
            {withoutConfidence > 0 && <p className="mt-1.5">{withoutConfidence} answer{withoutConfidence === 1 ? ' doesn’t' : 's don’t'} say how sure you were (Sure, Not sure or Guessed). Your feedback is better when you do.</p>}
            <p className="mt-1.5">You can’t change answers after submitting.</p>
          </>
        }
      />
      <ConfirmDialog
        open={blocker.state === 'blocked'}
        onClose={() => blocker.reset?.()}
        onConfirm={() => blocker.proceed?.()}
        title="Leave the examination?"
        tone="danger"
        confirmLabel="Leave"
        message={`This attempt was recorded. Your answers are saved but the timer keeps running, and the examination is not submitted until you choose Submit.${terminatePolicy ? ' Repeated attempts to leave end the examination.' : ''}`}
      />
      <Modal
        open={Boolean(warning)}
        onClose={() => setWarning(null)}
        title="Examination warning"
        size="sm"
        footer={<Button onClick={() => { setWarning(null); if (needsFullscreen && !isFullscreen()) void enterFullscreen(); }}>Return to examination</Button>}
      >
        <p className="flex items-start gap-2 text-[14.5px] text-ink-soft"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" /> {warning?.message}</p>
      </Modal>
      <Modal open={sessionLost} onClose={() => undefined} title="Examination opened elsewhere" size="sm" footer={<Button onClick={reclaim}>Continue in this window</Button>}>
        <p className="text-[14.5px] text-ink-soft">
          This examination is now open in another window or tab, so this one can no longer save answers.
          {view.recoveryPolicy === 'TERMINATE_ON_REFRESH' ? ' This examination does not allow recovery: continuing here ends the attempt and submits your saved answers.' : ' You can continue here; the other window will stop saving.'}
        </p>
      </Modal>
    </div>
  );
}
