import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import clsx from 'clsx';
import { CheckCircle2, ChevronDown, Database, PencilLine, SlidersHorizontal, Sparkles } from 'lucide-react';
import { CLASS_BANDS, MAX_QUIZ_PAGES, quizSettingsSchema, type ClassBand, type GenerationRequest } from '@portal/shared';
import { Badge, Button, Input, Modal, Notice, Select, Textarea } from '@/components/ui';
import { ApiError, api, apiRequest, errorMessage } from '@/lib/api';
import { uploadBody } from '@/lib/uploads';
import { useTeacherLookups, type GenerationJobView, type Material, type QuizSettingsValues } from './api';
import { DEFAULT_SETTINGS, QuizSettingsFields, SubjectField } from './QuizSettingsFields';
import { Composer, isBusy, needsPages, type Attachment } from './create/Composer';
import { EssentialSettings, type Deadline } from './create/EssentialSettings';
import { MaterialsPicker } from './create/MaterialsPicker';
import { PagePicker, PageRange } from './create/Pages';
import { TOPIC_MAX, deadlineOf, deadlineProblem, defaultDeadline, detectLanguage, loadPrefs, savePlan, savePrefs, suggestSubject, suggestTitle, topicLines } from './create/helpers';

export { parsePages } from './create/Pages';

/*
 * Quiz creation as a conversational composer. The teacher attaches material (or types a topic),
 * optionally says what to focus on, sets the deadline, time to solve and attempts, and clicks
 * Generate. Title and subject are suggested only from reliable sources; every other setting keeps
 * its default and lives under Advanced settings. Generation, the question bank, caching, page
 * selection for long files and saving the draft use the same endpoints as before.
 */

const QUESTION_TYPE_LABEL: Record<GenerationRequest['questionType'], string> = { mcq_single: 'multiple-choice', numeric: 'number-answer', true_false: 'true-or-false' };
/** One toast for "can’t generate yet", dismissed once generation starts. */
const BLOCKED = 'quiz-blocked';
let tempId = 0;

export function QuizBuilderPage() {
  const navigate = useNavigate();
  const lookups = useTeacherLookups();
  const qc = useQueryClient();
  const materials = useQuery({
    queryKey: ['teacher', 'materials'],
    queryFn: () => api.get<{ items: Material[] }>('/teacher/materials'),
    // Poll while a file is still being read (scanned files continue with OCR in the background).
    refetchInterval: (q) => (q.state.data?.items.some(isBusy) ? 2000 : false),
  });

  const prefs = useMemo(loadPrefs, []);
  const form = useForm<QuizSettingsValues>({ resolver: zodResolver(quizSettingsSchema) as never, defaultValues: { ...DEFAULT_SETTINGS, ...prefs }, shouldFocusError: false });

  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [pagesFor, setPagesFor] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasted, setPasted] = useState('');
  const [deadline, setDeadline] = useState<Deadline>(() => defaultDeadline());
  const [classId, setClassId] = useState('');
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [questionCount, setQuestionCount] = useState(10);
  const [optionCount, setOptionCount] = useState(4);
  const [questionType, setQuestionType] = useState<GenerationRequest['questionType']>('mcq_single');
  const [classBand, setClassBand] = useState<ClassBand | ''>('');
  const [distribution, setDistribution] = useState<'even' | 'weighted'>('even');
  const [weights, setWeights] = useState<number[]>([]);
  const [jobId, setJobId] = useState<string | null>(null);
  const idempotency = useRef<string>(crypto.randomUUID());
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const classes = useMemo(() => lookups.data?.classes ?? [], [lookups.data]);
  // One class: chosen automatically. Several: the teacher picks one.
  useEffect(() => {
    if (classes.length === 1) setClassId(classes[0].id);
  }, [classes]);

  // Keep each attached material in step with the list (reading progress, ready, failed).
  useEffect(() => {
    const items = materials.data?.items;
    if (!items) return;
    setAttachments((list) =>
      list.map((a) => {
        if (!a.material) return a;
        const fresh = items.find((m) => m.id === a.material!.id);
        return fresh && fresh !== a.material ? { ...a, material: fresh } : a;
      }),
    );
  }, [materials.data]);

  const readyMaterials = attachments.map((a) => a.material).filter((m): m is Material => m?.status === 'ready');
  const lines = topicLines(text);
  const topicMode = attachments.length === 0;
  const multiTopic = topicMode && lines.length >= 2 && lines.every((l) => l.length <= TOPIC_MAX);
  const tooLongForTopic = topicMode && lines.length === 1 && lines[0].length > TOPIC_MAX;

  // Suggestions: only from the material or the typed topic, and never over the teacher's own edits.
  const subjectSuggestion = useMemo(() => suggestSubject(readyMaterials, lookups.data), [readyMaterials.map((m) => m.id + (m.subjectName ?? '')).join(), lookups.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const titleSuggestion = attachments.length ? suggestTitle(readyMaterials, '') : suggestTitle([], text);
  useEffect(() => {
    if (!form.getFieldState('title').isDirty) form.setValue('title', titleSuggestion, { shouldDirty: false, shouldValidate: form.formState.isSubmitted });
  }, [titleSuggestion]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (form.getFieldState('subjectName').isDirty) return;
    form.setValue('subjectId', subjectSuggestion?.subjectId, { shouldDirty: false });
    form.setValue('subjectName', subjectSuggestion?.subjectName ?? '', { shouldDirty: false, shouldValidate: form.formState.isSubmitted });
  }, [subjectSuggestion]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (form.getFieldState('language').isDirty) return;
    const lang = detectLanguage([text, ...readyMaterials.map((m) => m.title)].join(' '));
    form.setValue('language', lang ?? DEFAULT_SETTINGS.language, { shouldDirty: false });
  }, [text, readyMaterials.map((m) => m.id).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setWeights((w) => lines.map((_, i) => w[i] ?? 1)), [lines.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Adds a material as the quiz's source. One material per quiz in this phase: a new one replaces the old. */
  const attach = (a: Attachment) => {
    setComposerError(null);
    const old = attachments.find((x) => x.key !== a.key);
    if (old) toast.info(`Replaced ${old.name}. Each quiz uses one material.`);
    setAttachments([a]);
  };

  const upload = useMutation({
    mutationFn: async ({ source }: { key: string; source: File[] | string }) => {
      const subjectName = form.getValues('subjectName') || undefined;
      if (typeof source === 'string') return api.post<{ material: Material }>('/teacher/materials/text', { text: source, subjectName });
      return api.post<{ material: Material }>('/teacher/materials', await uploadBody(source, { subjectName }));
    },
    onSuccess: ({ material: m }, { key }) => {
      qc.setQueryData<{ items: Material[] }>(['teacher', 'materials'], (old) => ({ items: [m, ...(old?.items ?? []).filter((x) => x.id !== m.id)] }));
      void qc.invalidateQueries({ queryKey: ['teacher', 'materials'] });
      setAttachments((list) => list.map((a) => (a.key === key ? { ...a, uploading: false, material: m, name: m.title || a.name } : a)));
      if (m.status === 'ready') toast.success(`${m.title}: ${m.pageCount} page${m.pageCount === 1 ? '' : 's'} ready`);
    },
    onError: (e, { key }) => setAttachments((list) => list.map((a) => (a.key === key ? { ...a, uploading: false, error: errorMessage(e) } : a))),
  });

  const onFiles = (files: File[]) => {
    const key = `up-${++tempId}`;
    const photos = files.every((f) => /^image\//.test(f.type));
    attach({ key, origin: 'upload', name: photos && files.length > 1 ? `${files.length} photos` : files[0].name, uploading: true, pages: [] });
    upload.mutate({ key, source: files });
  };
  const attachText = (value: string) => {
    const key = `up-${++tempId}`;
    attach({ key, origin: 'upload', name: 'Pasted text', uploading: true, pages: [] });
    upload.mutate({ key, source: value });
  };

  const job = useQuery({
    queryKey: ['teacher', 'job', jobId],
    queryFn: () => api.get<GenerationJobView>(`/ai/jobs/${jobId}`),
    enabled: Boolean(jobId),
    refetchInterval: (q) => (q.state.data && ['succeeded', 'failed'].includes(q.state.data.status) ? false : 1200),
  });
  useEffect(() => {
    if (job.data?.status === 'failed') toast.error(job.data.error ?? 'Generation failed');
  }, [job.data?.status, job.data?.error]);

  /** The generation source, or a message for the composer. */
  const buildSource = (): { source: GenerationRequest['source']; instructions?: string } | { error: string } => {
    const a = attachments[0];
    if (a) {
      if (a.uploading) return { error: `Wait until ${a.name} has uploaded` };
      if (a.error || !a.material) return { error: `${a.name} can’t be used. Remove it and attach another file.` };
      if (isBusy(a.material)) return { error: `Wait until ${a.name} has been read` };
      if (a.material.status !== 'ready') return { error: `No text could be read from ${a.name}. Remove it and attach another file.` };
      if (needsPages(a)) return { error: `${a.name} has ${a.material.pageCount} pages. Choose up to ${MAX_QUIZ_PAGES} pages to use.` };
      const instructions = text.trim();
      if (instructions.length > 1000) return { error: 'Keep the instructions under 1,000 characters' };
      return { source: { method: 'pdf', materialId: a.material.id, pages: a.pages.length ? a.pages : undefined }, instructions: instructions || undefined };
    }
    if (!lines.length) return { error: 'Attach your teaching material, or describe a topic for the quiz' };
    if (tooLongForTopic) return { error: `A topic can be up to ${TOPIC_MAX} characters. Use the text as material instead, or shorten it.` };
    if (lines.some((l) => l.length < 2)) return { error: 'Each topic needs at least 2 characters' };
    if (lines.length === 1) return { source: { method: 'topic', topic: lines[0] } };
    if (lines.length > 12) return { error: 'Use up to 12 topics, one per line' };
    return { source: { method: 'topics', distribution, topics: lines.map((name, i) => ({ name, weight: distribution === 'weighted' ? (weights[i] ?? 1) : 1 })) } };
  };

  const start = useMutation({
    mutationFn: async (body: GenerationRequest) => {
      // Only the chosen pages of a long textbook are read; scanned ones take a few seconds each.
      const long = attachments[0]?.material;
      if (long && long.pageCount > MAX_QUIZ_PAGES && body.source.method === 'pdf') {
        let { material: m } = await api.post<{ material: Material }>(`/teacher/materials/${long.id}/pages`, { pages: body.source.pages });
        while (isBusy(m)) {
          await new Promise((r) => setTimeout(r, 2000));
          m = (await api.get<{ material: Material }>(`/teacher/materials/${long.id}`)).material;
        }
        if (m.status !== 'ready') throw new ApiError(422, 'PAGES_UNREADABLE', m.error ?? 'The chosen pages could not be read.');
      }
      return apiRequest<{ jobId: string }>('/ai/quizzes/generate', { method: 'POST', body, headers: { 'Idempotency-Key': idempotency.current } });
    },
    onSuccess: (r) => setJobId(r.jobId),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const rememberPrefs = () => savePrefs({ durationMinutes: form.getValues('durationMinutes') ?? null, maxAttempts: form.getValues('maxAttempts') });
  /** Keeps the class and deadline for the Assign dialog, where the teacher confirms them. */
  const keepPlan = (quizId: string) => savePlan(quizId, { classId: classId || null, dueAt: deadlineOf(deadline.date, deadline.time)?.toISOString() ?? null });

  const save = useMutation({
    mutationFn: (settings: QuizSettingsValues) => api.post<{ quiz: { id: string } }>('/teacher/quizzes', { settings, jobId: jobId ?? undefined }),
    onSuccess: (r) => {
      rememberPrefs();
      keepPlan(r.quiz.id);
      toast.success('Draft saved. Review the questions before publishing.');
      navigate(`/teacher/quizzes/${r.quiz.id}/edit`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  /** Opens the details or advanced panel holding the first invalid setting, then focuses it. */
  const focusInvalid = () => {
    const st = (n: keyof QuizSettingsValues) => form.getFieldState(n).invalid;
    if (st('subjectName') || st('title') || st('language')) {
      setDetailsOpen(true);
      const target = st('subjectName') ? 'subjectName' : st('title') ? 'title' : 'language';
      setTimeout(() => form.setFocus(target), 0);
    } else if (st('durationMinutes') || st('maxAttempts')) {
      setTimeout(() => form.setFocus(st('durationMinutes') ? 'durationMinutes' : 'maxAttempts'), 0);
    } else {
      setAdvancedOpen(true);
      const first = (['marksPerQuestion', 'negativeMarking', 'passingPercentage', 'violationLimit'] as const).find(st);
      if (first) setTimeout(() => form.setFocus(first), 0);
    }
  };

  const onGenerate = () => {
    const src = buildSource();
    setComposerError('error' in src ? src.error : null);
    const blocked = (msg = 'Fix the highlighted items before generating questions') => toast.error(msg, { id: BLOCKED });
    return form.handleSubmit(
      (s) => {
        if ('error' in src) {
          textareaRef.current?.focus();
          return blocked(src.error);
        }
        const late = deadlineProblem(deadline.date, deadline.time);
        if (late) {
          document.getElementById('quiz-deadline-date')?.focus();
          return blocked(late);
        }
        const body: GenerationRequest = {
          subject: s.subjectName,
          source: src.source,
          questionCount,
          difficulty: s.difficulty,
          questionType,
          optionCount,
          language: s.language || 'English',
          marksPerQuestion: s.marksPerQuestion,
          instructions: src.instructions,
          classBand: classBand || undefined,
        };
        // A fresh key per click; re-sending the same click (double submit) is deduplicated server-side.
        idempotency.current = crypto.randomUUID();
        setJobId(null);
        rememberPrefs();
        toast.dismiss(BLOCKED);
        start.mutate(body);
      },
      () => {
        if ('error' in src) textareaRef.current?.focus();
        else focusInvalid();
        blocked('error' in src ? src.error : undefined);
      },
    )();
  };

  const writeManually = form.handleSubmit((s) => {
    setJobId(null);
    rememberPrefs();
    api
      .post<{ quiz: { id: string } }>('/teacher/quizzes', { settings: s })
      .then((r) => {
        keepPlan(r.quiz.id);
        navigate(`/teacher/quizzes/${r.quiz.id}/edit`);
      })
      .catch((e) => toast.error(errorMessage(e)));
  }, focusInvalid);

  const generating = start.isPending || (Boolean(jobId) && job.data?.status !== 'succeeded' && job.data?.status !== 'failed');
  const result = job.data?.status === 'succeeded' ? job.data : null;
  // When the questions arrive, bring them into view and move focus there.
  const resultRef = useRef<HTMLElement>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const resultId = result ? jobId : null;
  useEffect(() => {
    if (!resultId) return;
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    resultHeading.current?.focus({ preventScroll: true });
    resultRef.current?.scrollIntoView?.({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
  }, [resultId]);
  const busy = attachments.some((a) => a.uploading || isBusy(a.material));
  const pagesAttachment = attachments.find((a) => a.key === pagesFor);
  const libraryReady = (materials.data?.items ?? []).filter((m) => m.status === 'ready');

  const title = form.watch('title');
  const subjectName = form.watch('subjectName');
  const language = form.watch('language');
  const difficulty = form.watch('difficulty');
  const titleError = form.formState.errors.title?.message;
  const subjectError = form.formState.errors.subjectName?.message;

  const composerFooter = tooLongForTopic ? (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-muted">
      That’s longer than a topic.
      {text.trim().length >= 200 ? (
        <button
          type="button"
          className="font-semibold text-forest underline-offset-2 hover:underline"
          onClick={() => {
            attachText(text.trim());
            setText('');
          }}
        >
          Use this text as the material
        </button>
      ) : (
        <span>Shorten it to a topic, or add more (200+ characters) to use it as material.</span>
      )}
    </p>
  ) : multiTopic ? (
    <p className="text-[12.5px] text-ink-muted">
      Each line is a topic: {lines.length} topics, questions shared {distribution === 'even' ? 'evenly' : 'by weight (Advanced settings)'}.
    </p>
  ) : null;

  return (
    <div className="mx-auto max-w-[860px]">
      <header className="relative mb-7 pt-1 text-center sm:mb-9 sm:pt-4">
        <Link to="/teacher/quizzes" className="t-quiet absolute right-0 top-0 inline-flex h-9 items-center rounded-lg px-2.5 text-[13px] font-medium">
          Cancel
        </Link>
        <p className="t-ai-eyebrow mb-4 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold tracking-[0.12em]">
          <Sparkles className="h-3 w-3" aria-hidden /> SOLZEN AI
        </p>
        <h1 className="font-display text-[28px] font-semibold leading-[1.15] text-ink sm:text-[36px]">Turn your lessons into quizzes.</h1>
        <p className="mx-auto mt-2.5 max-w-xl text-[15px] text-ink-muted sm:text-[16px]">Add your teaching material. Let SOLZEN prepare the questions.</p>
      </header>

      {lookups.data && !lookups.data.aiConfigured && (
        <div className="mb-5">
          <Notice tone="warning" title="AI generation isn’t configured">
            Previously generated (cached) quizzes still work. To generate new questions, the administrator must set an API key for the configured AI provider (Gemini or OpenAI). You can also write questions manually.
          </Notice>
        </div>
      )}
      {lookups.data?.aiProvider === 'mock' && (
        <div className="mb-5">
          <Notice tone="forest" title="Demo mode">
            The server is using the offline demo generator. Questions are placeholders marked “[Demo]”.
          </Notice>
        </div>
      )}

      <Composer
        text={text}
        onText={(t) => {
          setText(t);
          if (composerError) setComposerError(null);
        }}
        attachments={attachments}
        onFiles={onFiles}
        onLibrary={() => setPickerOpen(true)}
        onPaste={() => setPasteOpen(true)}
        onRemove={(key) => setAttachments((list) => list.filter((a) => a.key !== key))}
        onPages={setPagesFor}
        onGenerate={onGenerate}
        generating={generating}
        busy={busy}
        error={composerError}
        footer={composerFooter}
        libraryCount={libraryReady.length}
        textareaRef={textareaRef}
      />

      {generating && (
        <div className="t-progress mt-4 rounded-2xl px-5 py-4 text-[13.5px]">
          <div role="status" aria-live="polite">
            <span className="font-medium text-ink">{start.isPending && attachments[0]?.material && attachments[0].material.pageCount > MAX_QUIZ_PAGES ? `Reading the chosen pages of ${attachments[0].name}…` : `Writing ${questionCount} questions${attachments[0] ? ` from ${attachments[0].name}` : ''}…`}</span>
            <span className="block text-[12.5px] text-ink-muted">This usually takes 10–40 seconds. Your inputs are kept.</span>
          </div>
          <ul className="mt-4 space-y-4" aria-hidden>
            {[78, 64, 71].map((w, i) => (
              <li key={w} className="t-skel flex gap-3" style={{ animationDelay: `${i * 180}ms` }}>
                <span className="t-skel-bar h-5 w-5 shrink-0 rounded-md" />
                <span className="min-w-0 flex-1 space-y-2">
                  <span className="t-skel-bar block h-3 rounded-full" style={{ width: `${w}%` }} />
                  <span className="grid grid-cols-2 gap-2">
                    <span className="t-skel-bar h-6 rounded-md" />
                    <span className="t-skel-bar h-6 rounded-md" />
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {start.isError && !generating && (
        <div className="mt-3">
          <Notice tone="danger" title="Couldn’t start generation">
            {errorMessage(start.error)} Your settings are unchanged, so you can try again.
          </Notice>
        </div>
      )}
      {job.data?.status === 'failed' && (
        <div className="mt-3">
          <Notice tone="danger" title="Generation failed">
            {job.data.error} Your settings are unchanged, so you can try again.
          </Notice>
        </div>
      )}

      {/* What the AI will do, with the suggested title and subject. */}
      <section aria-labelledby="details-heading" className="mt-5">
        <h2 id="details-heading" className="sr-only">
          Quiz details
        </h2>
        <div className="flex flex-wrap items-center justify-center gap-2 text-[13px]">
          <span className="text-ink-muted">
            {questionCount} {QUESTION_TYPE_LABEL[questionType]} questions · {difficulty === 'Mixed' ? 'mixed difficulty' : `${difficulty.toLowerCase()} difficulty`} · {language || 'English'}
          </span>
          <span className="hidden h-3.5 w-px bg-line sm:inline-block" aria-hidden />
          <button type="button" onClick={() => setDetailsOpen((v) => !v)} aria-expanded={detailsOpen} aria-controls="quiz-details" className={clsx('t-suggest inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1', titleError && 't-suggest-warn')}>
            <span className="shrink-0 text-ink-muted">Title</span>
            <span className="truncate font-medium text-ink">{title || 'Not set yet'}</span>
          </button>
          <button type="button" onClick={() => setDetailsOpen((v) => !v)} aria-expanded={detailsOpen} aria-controls="quiz-details" className={clsx('t-suggest inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1', (subjectError || !subjectName) && 't-suggest-warn')}>
            <span className="shrink-0 text-ink-muted">Subject</span>
            <span className="truncate font-medium text-ink">{subjectName || 'Choose'}</span>
            {subjectName && subjectSuggestion && subjectSuggestion.subjectName === subjectName && !form.getFieldState('subjectName').isDirty && <span className="shrink-0 text-[11px] text-ink-muted">· {subjectSuggestion.reason.toLowerCase()}</span>}
          </button>
          <button type="button" onClick={() => setDetailsOpen((v) => !v)} className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-forest hover:underline" aria-expanded={detailsOpen} aria-controls="quiz-details">
            <PencilLine className="h-3.5 w-3.5" aria-hidden />
            {detailsOpen ? 'Hide' : 'Edit'}
          </button>
        </div>
        {detailsOpen && (
          <div id="quiz-details" className="t-panel mt-3 grid gap-4 rounded-2xl p-4 sm:grid-cols-2 sm:p-5">
            <Input label="Quiz title" id="quiz-title" required className="sm:col-span-2" error={titleError} hint={titleError ? undefined : 'Suggested from your material or topic. Edit it if you like.'} {...form.register('title')} />
            <SubjectField form={form} lookups={lookups.data} />
            <Input label="Language" error={form.formState.errors.language?.message} {...form.register('language')} />
          </div>
        )}
      </section>

      <div className="mt-5">
        <EssentialSettings
          form={form}
          deadline={deadline}
          onDeadline={setDeadline}
          classes={classes}
          classId={classId}
          onClass={setClassId}
        />
      </div>

      {/* Everything else keeps its default unless the teacher opens this. */}
      <section className="mt-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <button type="button" onClick={() => setAdvancedOpen((v) => !v)} aria-expanded={advancedOpen} aria-controls="quiz-advanced" className="t-advanced inline-flex h-10 items-center gap-2 rounded-lg px-2.5 text-[13.5px] font-semibold">
            <SlidersHorizontal className="h-4 w-4" aria-hidden />
            Advanced settings
            <ChevronDown className={clsx('h-4 w-4 transition-transform duration-200', advancedOpen && 'rotate-180')} aria-hidden />
          </button>
          <button type="button" className="t-quiet inline-flex h-10 items-center gap-2 rounded-lg px-2.5 text-[13.5px] font-medium" onClick={writeManually}>
            <PencilLine className="h-4 w-4" aria-hidden />
            Write questions manually
          </button>
        </div>
        {advancedOpen && (
          <div id="quiz-advanced" className="t-panel mt-2 space-y-6 rounded-2xl p-4 sm:p-5">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Input label="Questions" type="number" min={1} max={50} value={questionCount} onChange={(e) => setQuestionCount(Math.max(1, Math.min(50, Number(e.target.value) || 1)))} />
              <Select label="Question type" value={questionType} onChange={(e) => setQuestionType(e.target.value as GenerationRequest['questionType'])}>
                <option value="mcq_single">Multiple choice</option>
                <option value="numeric">Number answer</option>
                <option value="true_false">True or false</option>
              </Select>
              {questionType !== 'numeric' ? (
                <Select label="Options each" disabled={questionType === 'true_false'} value={questionType === 'true_false' ? 2 : optionCount} onChange={(e) => setOptionCount(Number(e.target.value))}>
                  {(questionType === 'true_false' ? [2] : [3, 4, 5, 6]).map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </Select>
              ) : (
                <div />
              )}
              <Select label="Written for class" value={classBand} onChange={(e) => setClassBand(e.target.value as ClassBand | '')}>
                <option value="">Any class</option>
                {CLASS_BANDS.map((b) => (
                  <option key={b} value={b}>
                    Class {b}
                  </option>
                ))}
              </Select>
            </div>
            {multiTopic && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-4 text-[14px]">
                  <span className="text-ink-soft">Share questions between topics</span>
                  <label className="flex items-center gap-2">
                    <input type="radio" className="accent-forest" checked={distribution === 'even'} onChange={() => setDistribution('even')} /> Evenly
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="radio" className="accent-forest" checked={distribution === 'weighted'} onChange={() => setDistribution('weighted')} /> By weight
                  </label>
                </div>
                {distribution === 'weighted' && (
                  <ul className="space-y-2">
                    {lines.map((l, i) => (
                      <li key={i} className="flex items-center gap-3">
                        <span className="min-w-0 flex-1 truncate text-[14px]">{l}</span>
                        <select aria-label={`Weight for ${l}`} className="input w-24" value={weights[i] ?? 1} onChange={(e) => setWeights(weights.map((w, j) => (j === i ? Number(e.target.value) : w)))}>
                          {[1, 2, 3, 4, 5].map((w) => (
                            <option key={w} value={w}>
                              ×{w}
                            </option>
                          ))}
                        </select>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <div className="border-t border-line pt-5">
              <QuizSettingsFields form={form} lookups={lookups.data} hideEssentials />
            </div>
          </div>
        )}
      </section>

      {result && (
        <section ref={resultRef} className="mt-10 scroll-mt-20" aria-labelledby="result-heading">
          <div className="t-review-bar sticky top-16 z-20 -mx-2 flex flex-wrap items-center justify-between gap-3 px-2 py-3">
            <h2 id="result-heading" ref={resultHeading} tabIndex={-1} className="font-display text-[19px] font-semibold outline-none focus-visible:ring-0 focus-visible:ring-offset-0 sm:text-[22px]">
              {result.questions.length} questions ready for review
            </h2>
            <Button loading={save.isPending} onClick={form.handleSubmit((s) => save.mutate(s), focusInvalid)}>
              Save draft & edit
            </Button>
          </div>
          <div className="mb-4 mt-1 flex flex-wrap items-center gap-2">
              {Boolean(result.bankCount) && (
                <Badge tone="forest">
                  <Database className="h-3 w-3" /> {result.bankCount} approved, from the question bank
                </Badge>
              )}
              {result.bankCount === result.questions.length ? null : result.cacheHit ? (
                <Badge tone="gold">
                  <Database className="h-3 w-3" /> Reused from cache, no AI cost
                </Badge>
              ) : (
                <Badge tone="success">
                  <CheckCircle2 className="h-3 w-3" /> Newly generated
                </Badge>
              )}
          </div>
          {result.warnings.map((w) => (
            <div key={w} className="mb-3">
              <Notice tone="warning">{w}</Notice>
            </div>
          ))}
          <ol className="space-y-3">
            {result.questions.map((q, i) => (
              <li key={q.questionHash} className="surface t-rise p-4 sm:p-5" style={{ animationDelay: `${Math.min(i, 8) * 45}ms` }}>
                <p className="font-medium">
                  <span className="mr-2 text-ink-muted">{i + 1}.</span>
                  {q.question}
                </p>
                <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
                  {q.options.map((o) => (
                    <li key={o.id} className={clsx('rounded-md px-3 py-1.5 text-[14px]', o.id === q.correctOptionId ? 'bg-success-50 font-medium text-success' : 'bg-ivory text-ink-soft')}>
                      {q.numeric ? 'Answer: ' : `${o.id}. `}
                      {o.text}
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-[13px] text-ink-muted">{q.explanation}</p>
              </li>
            ))}
          </ol>
          <p className="mt-4 text-[13px] text-ink-muted">Nothing is visible to students until you publish and assign the quiz.</p>
        </section>
      )}

      <MaterialsPicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        materials={materials.data?.items ?? []}
        loading={materials.isLoading}
        attachedIds={attachments.map((a) => a.material?.id).filter((x): x is string => Boolean(x))}
        onPick={(m) => {
          setPickerOpen(false);
          attach({ key: `lib-${m.id}`, origin: 'library', name: m.title, material: m, pages: [] });
        }}
      />

      <Modal
        open={pasteOpen}
        onClose={() => setPasteOpen(false)}
        title="Paste text"
        description="The text is saved to your Materials, then used for this quiz."
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setPasteOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={pasted.trim().length < 200}
              onClick={() => {
                attachText(pasted.trim());
                setPasted('');
                setPasteOpen(false);
              }}
            >
              Use this text
            </Button>
          </>
        }
      >
        <Textarea label="Text for the quiz" rows={10} value={pasted} onChange={(e) => setPasted(e.target.value)} hint={pasted.trim().length < 200 ? `Paste at least 200 characters (${pasted.trim().length} so far).` : `${pasted.trim().length.toLocaleString()} characters.`} />
      </Modal>

      <Modal
        open={Boolean(pagesAttachment?.material)}
        onClose={() => setPagesFor(null)}
        title="Choose pages"
        description={pagesAttachment ? `${pagesAttachment.name} · ${pagesAttachment.material?.pageCount} pages. Questions are written only from the pages you choose.` : undefined}
        size="lg"
        footer={<Button onClick={() => setPagesFor(null)}>Done</Button>}
      >
        {pagesAttachment?.material &&
          (pagesAttachment.material.pageCount > MAX_QUIZ_PAGES ? (
            <PageRange pageCount={pagesAttachment.material.pageCount} initial={pagesAttachment.pages} onChange={(p) => setAttachments((list) => list.map((a) => (a.key === pagesAttachment.key ? { ...a, pages: p } : a)))} />
          ) : (
            <PagePicker materialId={pagesAttachment.material.id} selected={pagesAttachment.pages} onChange={(p) => setAttachments((list) => list.map((a) => (a.key === pagesAttachment.key ? { ...a, pages: p } : a)))} />
          ))}
      </Modal>
    </div>
  );
}
