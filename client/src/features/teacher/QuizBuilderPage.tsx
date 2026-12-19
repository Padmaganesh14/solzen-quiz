import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import clsx from 'clsx';
import { BookText, CheckCircle2, Database, FileText, Layers, Loader2, Plus, Sparkles, Trash2, Upload, type LucideIcon } from 'lucide-react';
import { CLASS_BANDS, MAX_QUIZ_PAGES, quizSettingsSchema, type ClassBand, type GenerationRequest } from '@portal/shared';
import { Badge, Button, Card, Input, Notice, PageHeader, Select, Textarea } from '@/components/ui';
import { ApiError, api, apiRequest, errorMessage } from '@/lib/api';
import { UPLOAD_ACCEPT, uploadBody } from '@/lib/uploads';
import { useTeacherLookups, type GenerationJobView, type Material, type QuizSettingsValues } from './api';
import { DEFAULT_SETTINGS, QuizSettingsFields } from './QuizSettingsFields';

type Method = 'pdf' | 'topic' | 'topics';
const isBusy = (m: Pick<Material, 'status'>) => m.status === 'uploaded' || m.status === 'processing';
/** Settings fields in on-screen order, used to focus the first invalid one. */
const SETTINGS_ORDER = ['title', 'subjectName', 'language', 'marksPerQuestion', 'negativeMarking', 'durationMinutes', 'maxAttempts'] as const;

const METHODS: Array<{ id: Method; label: string; hint: string; icon: LucideIcon }> = [
  { id: 'pdf', label: 'From a PDF, photos or text', hint: 'Use your own material', icon: FileText },
  { id: 'topic', label: 'Single topic', hint: 'One focused topic', icon: BookText },
  { id: 'topics', label: 'Multiple topics', hint: 'A combined quiz', icon: Layers },
];

/** "12-30, 45" → page numbers, or null when the text is not a valid list for this file. */
export function parsePages(text: string, pageCount: number): number[] | null {
  const out = new Set<number>();
  for (const part of text.split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = /^(\d{1,4})(?:\s*[-–]\s*(\d{1,4}))?$/.exec(part);
    if (!m) return null;
    const from = Number(m[1]);
    const to = Number(m[2] ?? m[1]);
    if (from < 1 || to < from || to > pageCount) return null;
    for (let n = from; n <= to; n++) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

/** Long textbooks: the teacher types the pages, and only those are read. */
function PageRange({ pageCount, onChange }: { pageCount: number; onChange: (p: number[]) => void }) {
  const [text, setText] = useState('');
  const parsed = parsePages(text, pageCount);
  const error = parsed === null ? `Use page numbers from 1 to ${pageCount}, such as 12-30, 45` : parsed.length > MAX_QUIZ_PAGES ? `Choose up to ${MAX_QUIZ_PAGES} pages. You chose ${parsed.length}.` : undefined;
  return (
    <div className="space-y-1">
      <Input
        label="Pages for this quiz"
        id="quiz-source-pages"
        placeholder="12-30, 45"
        value={text}
        error={error}
        onChange={(e) => {
          setText(e.target.value);
          const next = parsePages(e.target.value, pageCount);
          onChange(next && next.length <= MAX_QUIZ_PAGES ? next : []);
        }}
      />
      <p className="text-[12.5px] text-ink-muted">This file has {pageCount} pages. Choose up to {MAX_QUIZ_PAGES}; only those pages are read.</p>
    </div>
  );
}

function PagePicker({ materialId, selected, onChange }: { materialId: string; selected: number[]; onChange: (p: number[]) => void }) {
  const q = useQuery({ queryKey: ['teacher', 'material', materialId], queryFn: () => api.get<{ material: Material; pages: Array<{ n: number; chars: number; preview: string }> }>(`/teacher/materials/${materialId}`) });
  const [preview, setPreview] = useState<number | null>(null);
  if (q.isLoading) return <p className="text-[13.5px] text-ink-muted">Loading pages…</p>;
  if (q.error) return <Notice tone="danger">{errorMessage(q.error)}</Notice>;
  const pages = q.data!.pages;
  const shown = pages.find((p) => p.n === preview);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13.5px] text-ink-soft">{selected.length ? `${selected.length} of ${pages.length} pages selected` : `All ${pages.length} pages will be used`}</p>
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => onChange([])}>Use all pages</Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Pages">
        {pages.map((p) => {
          const on = selected.includes(p.n);
          return (
            <button
              key={p.n}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? selected.filter((x) => x !== p.n) : [...selected, p.n].sort((a, b) => a - b))}
              onMouseEnter={() => setPreview(p.n)}
              onFocus={() => setPreview(p.n)}
              className={clsx('h-9 min-w-9 rounded-md border px-2 text-[13px] tabular-nums transition-colors', on ? 'border-forest bg-forest text-white' : p.chars < 40 ? 'border-line bg-ivory text-ink-muted' : 'border-line bg-white hover:border-forest-500/50')}
              title={p.chars < 40 ? 'Little or no text on this page' : undefined}
            >
              {p.n}
            </button>
          );
        })}
      </div>
      <div className="rounded-lg border border-line bg-ivory/60 p-3">
        <p className="eyebrow mb-1">{shown ? `Page ${shown.n} preview` : 'Hover a page to preview its extracted text'}</p>
        <p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-[13px] text-ink-soft">{shown ? shown.preview || 'No text found on this page.' : ''}</p>
      </div>
    </div>
  );
}

export function QuizBuilderPage() {
  const navigate = useNavigate();
  const lookups = useTeacherLookups();
  const qc = useQueryClient();
  const materials = useQuery({
    queryKey: ['teacher', 'materials'],
    queryFn: () => api.get<{ items: Material[] }>('/teacher/materials'),
    // Poll while a PDF is still being read (scanned PDFs continue with OCR in the background).
    refetchInterval: (q) => (q.state.data?.items.some(isBusy) ? 2000 : false),
  });
  const [method, setMethod] = useState<Method>('topic');
  const [topic, setTopic] = useState('');
  const [topics, setTopics] = useState([{ name: '', weight: 1 }, { name: '', weight: 1 }]);
  const [distribution, setDistribution] = useState<'even' | 'weighted'>('even');
  const [materialId, setMaterialId] = useState('');
  const [pages, setPages] = useState<number[]>([]);
  const [questionCount, setQuestionCount] = useState(10);
  const [optionCount, setOptionCount] = useState(4);
  const [questionType, setQuestionType] = useState<GenerationRequest['questionType']>('mcq_single');
  const [classBand, setClassBand] = useState<ClassBand | ''>('');
  const [instructions, setInstructions] = useState('');
  const [jobId, setJobId] = useState<string | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const idempotency = useRef<string>(crypto.randomUUID());
  const fileInput = useRef<HTMLInputElement>(null);
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState('');
  /** A PDF uploaded from this page that is still being processed; selected automatically when ready. */
  const [pendingMaterial, setPendingMaterial] = useState<string | null>(null);

  // Focus is handled by `focusFirstInvalid` so the source step (above the settings) is considered too.
  const form = useForm<QuizSettingsValues>({ resolver: zodResolver(quizSettingsSchema) as never, defaultValues: DEFAULT_SETTINGS, shouldFocusError: false });
  const focusFirstInvalidSetting = () => {
    const first = SETTINGS_ORDER.find((name) => form.getFieldState(name).invalid);
    if (first) form.setFocus(first);
  };
  const readyMaterials = useMemo(() => materials.data?.items.filter((m) => m.status === 'ready') ?? [], [materials.data]);

  /** The chosen file when it is too long to use whole. */
  const longMaterial = readyMaterials.find((m) => m.id === materialId && m.pageCount > MAX_QUIZ_PAGES);

  // Add a file, photos or text without leaving the builder; text is extracted (or OCR'd) by the existing materials service.
  const uploadPdf = useMutation({
    mutationFn: async (source: File[] | string) => {
      const subjectName = form.getValues('subjectName') || undefined;
      if (typeof source === 'string') return api.post<{ material: Material }>('/teacher/materials/text', { text: source, subjectName });
      return api.post<{ material: Material }>('/teacher/materials', await uploadBody(source, { subjectName }));
    },
    onSuccess: ({ material: m }) => {
      qc.setQueryData<{ items: Material[] }>(['teacher', 'materials'], (old) => ({ items: [m, ...(old?.items ?? []).filter((x) => x.id !== m.id)] }));
      void qc.invalidateQueries({ queryKey: ['teacher', 'materials'] });
      setSourceError(null);
      if (m.status === 'ready') {
        setMaterialId(m.id);
        setPages([]);
        toast.success(`${m.title}: ${m.pageCount} pages ready`);
      } else if (isBusy(m)) {
        setPendingMaterial(m.id);
        toast.info(`Reading the pages of ${m.title}…`);
      } else {
        setSourceError(m.status === 'needs_ocr' ? 'No text could be read from this file (it looks scanned, and OCR is turned off on this server).' : (m.error ?? 'This file could not be processed.'));
      }
    },
    onError: (e) => setSourceError(errorMessage(e)),
  });
  useEffect(() => {
    if (!pendingMaterial) return;
    const m = materials.data?.items.find((x) => x.id === pendingMaterial);
    if (!m || isBusy(m)) return;
    setPendingMaterial(null);
    if (m.status === 'ready') {
      setMaterialId(m.id);
      setPages([]);
      toast.success(`${m.title}: ${m.pageCount} pages ready`);
    } else setSourceError(m.error ?? 'No text could be read from this file.');
  }, [materials.data, pendingMaterial]);
  const pending = pendingMaterial ? materials.data?.items.find((x) => x.id === pendingMaterial) : undefined;

  const job = useQuery({
    queryKey: ['teacher', 'job', jobId],
    queryFn: () => api.get<GenerationJobView>(`/ai/jobs/${jobId}`),
    enabled: Boolean(jobId),
    refetchInterval: (q) => (q.state.data && ['succeeded', 'failed'].includes(q.state.data.status) ? false : 1200),
  });

  useEffect(() => {
    if (job.data?.status === 'failed') toast.error(job.data.error ?? 'Generation failed');
  }, [job.data?.status, job.data?.error]);

  /** Validates the source step. Returns the source, or the id of the element to focus with an error. */
  const buildSource = (): { source: GenerationRequest['source'] } | { error: string; focusId: string } => {
    if (method === 'pdf') {
      if (!materialId) return { error: pendingMaterial ? 'Wait until the file has been read' : readyMaterials.length ? 'Choose a material' : 'Add a file, photos or text first, or pick another source', focusId: 'quiz-source-material' };
      if (longMaterial && !pages.length) return { error: `Choose the pages to use (up to ${MAX_QUIZ_PAGES})`, focusId: 'quiz-source-pages' };
      return { source: { method: 'pdf', materialId, pages: pages.length ? pages : undefined } };
    }
    if (method === 'topic') {
      if (topic.trim().length < 2) return { error: 'Enter a topic (at least 2 characters)', focusId: 'quiz-source-topic' };
      return { source: { method: 'topic', topic: topic.trim() } };
    }
    const list = topics.filter((t) => t.name.trim().length >= 2);
    if (list.length < 2) {
      const firstEmpty = Math.max(0, topics.findIndex((t) => t.name.trim().length < 2));
      return { error: 'Enter at least two topics', focusId: `quiz-source-topic-${firstEmpty}` };
    }
    return { source: { method: 'topics', distribution, topics: list.map((t) => ({ name: t.name.trim(), weight: t.weight })) } };
  };

  const start = useMutation({
    mutationFn: async (body: GenerationRequest) => {
      // Only the chosen pages of a long textbook are read; scanned ones take a few seconds each.
      if (longMaterial && body.source.method === 'pdf') {
        let { material: m } = await api.post<{ material: Material }>(`/teacher/materials/${longMaterial.id}/pages`, { pages: body.source.pages });
        while (isBusy(m)) {
          await new Promise((r) => setTimeout(r, 2000));
          m = (await api.get<{ material: Material }>(`/teacher/materials/${longMaterial.id}`)).material;
        }
        if (m.status !== 'ready') throw new ApiError(422, 'PAGES_UNREADABLE', m.error ?? 'The chosen pages could not be read.');
      }
      return apiRequest<{ jobId: string }>('/ai/quizzes/generate', { method: 'POST', body, headers: { 'Idempotency-Key': idempotency.current } });
    },
    onSuccess: (r) => setJobId(r.jobId),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const save = useMutation({
    mutationFn: (settings: QuizSettingsValues) => api.post<{ quiz: { id: string } }>('/teacher/quizzes', { settings, jobId: jobId ?? undefined }),
    onSuccess: (r) => {
      toast.success('Draft saved. Review the questions before publishing.');
      navigate(`/teacher/quizzes/${r.quiz.id}/edit`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const onGenerate = () => {
    // Validate both steps so every problem shows at once, then focus the first one on screen.
    const src = buildSource();
    setSourceError('error' in src ? src.error : null);
    const blocked = () => toast.error('Fix the highlighted fields before generating questions');
    return form.handleSubmit(
      (s) => {
        if ('error' in src) {
          document.getElementById(src.focusId)?.focus();
          return blocked();
        }
        const body: GenerationRequest = { subject: s.subjectName, source: src.source, questionCount, difficulty: s.difficulty, questionType, optionCount, language: s.language || 'English', marksPerQuestion: s.marksPerQuestion, instructions: instructions.trim() || undefined, classBand: classBand || undefined };
        // A fresh key per click; re-sending the same click (double submit) is deduplicated server-side.
        idempotency.current = crypto.randomUUID();
        setJobId(null);
        start.mutate(body);
      },
      () => {
        if ('error' in src) document.getElementById(src.focusId)?.focus();
        else focusFirstInvalidSetting();
        blocked();
      },
    )();
  };

  const generating = start.isPending || (Boolean(jobId) && job.data?.status !== 'succeeded' && job.data?.status !== 'failed');
  const result = job.data?.status === 'succeeded' ? job.data : null;

  return (
    <>
      <PageHeader title="Create a quiz" description="Generate questions from your material or topics, review them, then publish when you’re satisfied." actions={<Link to="/teacher/quizzes"><Button variant="secondary">Cancel</Button></Link>} />

      {lookups.data && !lookups.data.aiConfigured && (
        <div className="mb-5"><Notice tone="warning" title="AI generation isn’t configured">Previously generated (cached) quizzes still work. To generate new questions, the administrator must set an API key for the configured AI provider (Gemini or OpenAI). You can also write questions manually.</Notice></div>
      )}
      {lookups.data?.aiProvider === 'mock' && (
        <div className="mb-5"><Notice tone="forest" title="Demo mode">The server is using the offline demo generator. Questions are placeholders marked “[Demo]”.</Notice></div>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-6">
          <Card title="1. Source">
            <div role="radiogroup" aria-label="Question source" className="grid gap-2.5 sm:grid-cols-3">
              {METHODS.map(({ id, label, hint, icon: Icon }) => (
                <button key={id} type="button" role="radio" aria-checked={method === id} onClick={() => setMethod(id)} className={clsx('flex items-center gap-3 rounded-xl border p-3 text-left transition-colors', method === id ? 'border-forest bg-forest-50' : 'border-line hover:border-forest-500/40')}>
                  <span className={clsx('grid h-9 w-9 place-items-center rounded-lg', method === id ? 'bg-forest text-gold' : 'bg-ivory text-forest')}><Icon className="h-[18px] w-[18px]" /></span>
                  <span><span className="block text-[14px] font-semibold">{label}</span><span className="block text-[12px] text-ink-muted">{hint}</span></span>
                </button>
              ))}
            </div>

            <div className="mt-5 space-y-4">
              {method === 'pdf' && (
                <>
                  {readyMaterials.length > 0 && (
                    <Select label="Material" id="quiz-source-material" value={materialId} onChange={(e) => { setMaterialId(e.target.value); setPages([]); }}>
                      <option value="">Choose a material</option>
                      {readyMaterials.map((m) => <option key={m.id} value={m.id}>{m.title} ({m.pageCount} pages)</option>)}
                    </Select>
                  )}
                  <div className="flex flex-wrap items-center gap-3">
                    <input ref={fileInput} type="file" accept={UPLOAD_ACCEPT} multiple className="sr-only" aria-label="File or photos" onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; if (files.length) uploadPdf.mutate(files); }} />
                    <Button id={readyMaterials.length ? undefined : 'quiz-source-material'} variant="secondary" size="sm" icon={Upload} loading={uploadPdf.isPending} onClick={() => fileInput.current?.click()}>
                      Add a file or photos
                    </Button>
                    <Button variant="ghost" size="sm" aria-expanded={pasting} onClick={() => setPasting(!pasting)}>Paste text</Button>
                    {pending && <span className="flex items-center gap-2 text-[13px] text-ink-muted"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading {pending.title}{pending.progress.total ? ` (${pending.progress.done}/${pending.progress.total} pages)` : ''}…</span>}
                    {!readyMaterials.length && !pending && <span className="text-[12.5px] text-ink-muted">Or manage files in <Link to="/teacher/materials" className="underline">Course materials</Link>.</span>}
                  </div>
                  {pasting && (
                    <div className="space-y-2">
                      <Textarea label="Text for the quiz" rows={6} value={pasted} onChange={(e) => setPasted(e.target.value)} />
                      <Button size="sm" variant="secondary" disabled={pasted.trim().length < 200} loading={uploadPdf.isPending} onClick={() => uploadPdf.mutate(pasted, { onSuccess: () => { setPasting(false); setPasted(''); } })}>Use this text</Button>
                      {pasted.trim().length < 200 && <p className="text-[12.5px] text-ink-muted">Paste at least 200 characters.</p>}
                    </div>
                  )}
                  {materialId && (longMaterial ? <PageRange key={materialId} pageCount={longMaterial.pageCount} onChange={setPages} /> : <PagePicker materialId={materialId} selected={pages} onChange={setPages} />)}
                  <p className="text-[12.5px] text-ink-muted">Questions are generated only from the text of the selected pages. Large selections are sampled to stay within budget.</p>
                </>
              )}
              {method === 'topic' && <Input label="Topic" id="quiz-source-topic" placeholder="e.g. Solving linear equations in one variable" value={topic} onChange={(e) => setTopic(e.target.value)} />}
              {method === 'topics' && (
                <>
                  <div className="flex flex-wrap items-center gap-4 text-[14px]">
                    <span className="text-ink-soft">Distribute questions</span>
                    <label className="flex items-center gap-2"><input type="radio" className="accent-forest" checked={distribution === 'even'} onChange={() => setDistribution('even')} /> Evenly</label>
                    <label className="flex items-center gap-2"><input type="radio" className="accent-forest" checked={distribution === 'weighted'} onChange={() => setDistribution('weighted')} /> By weight</label>
                  </div>
                  <div className="space-y-2">
                    {topics.map((t, i) => (
                      <div key={i} className="flex gap-2">
                        <input id={`quiz-source-topic-${i}`} className="input" placeholder={`Topic ${i + 1}`} aria-label={`Topic ${i + 1}`} value={t.name} onChange={(e) => setTopics(topics.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                        {distribution === 'weighted' && (
                          <select aria-label={`Weight for topic ${i + 1}`} className="input w-24" value={t.weight} onChange={(e) => setTopics(topics.map((x, j) => (j === i ? { ...x, weight: Number(e.target.value) } : x)))}>
                            {[1, 2, 3, 4, 5].map((w) => <option key={w} value={w}>×{w}</option>)}
                          </select>
                        )}
                        <Button variant="ghost" icon={Trash2} aria-label="Remove topic" disabled={topics.length <= 2} onClick={() => setTopics(topics.filter((_, j) => j !== i))} />
                      </div>
                    ))}
                  </div>
                  <Button variant="secondary" size="sm" icon={Plus} disabled={topics.length >= 12} onClick={() => setTopics([...topics, { name: '', weight: 1 }])}>Add topic</Button>
                </>
              )}
              {sourceError && <p id="quiz-source-error" role="alert" className="text-[13px] text-danger">{sourceError}</p>}
            </div>
          </Card>

          <Card title="2. Quiz settings">
            <QuizSettingsFields form={form} lookups={lookups.data} />
          </Card>
        </div>

        <aside className="space-y-6 xl:sticky xl:top-24 xl:self-start">
          <Card title="3. Generate">
            <div className="grid grid-cols-2 gap-3">
              <Input label="Questions" type="number" min={1} max={50} value={questionCount} onChange={(e) => setQuestionCount(Math.max(1, Math.min(50, Number(e.target.value) || 1)))} />
              <Select label="Question type" value={questionType} onChange={(e) => setQuestionType(e.target.value as GenerationRequest['questionType'])}>
                <option value="mcq_single">Multiple choice</option>
                <option value="numeric">Number answer</option>
                <option value="true_false">True or false</option>
              </Select>
              {questionType !== 'numeric' && (
                <Select label="Options each" disabled={questionType === 'true_false'} value={questionType === 'true_false' ? 2 : optionCount} onChange={(e) => setOptionCount(Number(e.target.value))}>
                  {(questionType === 'true_false' ? [2] : [3, 4, 5, 6]).map((n) => <option key={n} value={n}>{n}</option>)}
                </Select>
              )}
              <Select label="Written for class" value={classBand} onChange={(e) => setClassBand(e.target.value as ClassBand | '')}>
                <option value="">Any class</option>
                {CLASS_BANDS.map((b) => <option key={b} value={b}>Class {b}</option>)}
              </Select>
            </div>
            <Textarea className="mt-4" label="Instructions (optional)" hint="e.g. focus on word problems. Instructions keep the result private to your institution." maxLength={1000} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
            <Button className="mt-4 w-full" size="lg" icon={Sparkles} loading={generating} onClick={onGenerate}>
              {generating ? 'Generating…' : result ? 'Generate again' : 'Generate questions'}
            </Button>
            {generating && <p className="mt-2 flex items-center gap-2 text-[13px] text-ink-muted"><Loader2 className="h-3.5 w-3.5 animate-spin" /> This usually takes 10–40 seconds. Your inputs are kept.</p>}
            {start.isError && !generating && <div className="mt-3"><Notice tone="danger" title="Couldn’t start generation">{errorMessage(start.error)} Your settings are unchanged, so you can try again.</Notice></div>}
            {job.data?.status === 'failed' && <div className="mt-3"><Notice tone="danger" title="Generation failed">{job.data.error} Your settings are unchanged, so you can try again.</Notice></div>}
            <div className="mt-4 border-t border-line pt-4">
              <Button
                variant="ghost"
                className="w-full"
                onClick={form.handleSubmit((s) => {
                  setJobId(null);
                  api.post<{ quiz: { id: string } }>('/teacher/quizzes', { settings: s }).then((r) => navigate(`/teacher/quizzes/${r.quiz.id}/edit`)).catch((e) => toast.error(errorMessage(e)));
                }, focusFirstInvalidSetting)}
              >
                Write questions manually instead
              </Button>
            </div>
          </Card>
        </aside>
      </div>

      {result && (
        <section className="mt-8" aria-live="polite">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <h2 className="font-display text-[22px] font-semibold">{result.questions.length} questions ready for review</h2>
              {Boolean(result.bankCount) && <Badge tone="forest"><Database className="h-3 w-3" /> {result.bankCount} approved, from the question bank</Badge>}
              {result.bankCount === result.questions.length ? null : result.cacheHit ? <Badge tone="gold"><Database className="h-3 w-3" /> Reused from cache, no AI cost</Badge> : <Badge tone="success"><CheckCircle2 className="h-3 w-3" /> Newly generated</Badge>}
            </div>
            <Button loading={save.isPending} onClick={form.handleSubmit((s) => save.mutate(s), focusFirstInvalidSetting)}>Save draft & edit</Button>
          </div>
          {result.warnings.map((w) => <div key={w} className="mb-3"><Notice tone="warning">{w}</Notice></div>)}
          <ol className="space-y-3">
            {result.questions.map((q, i) => (
              <li key={q.questionHash} className="surface p-4">
                <p className="font-medium"><span className="mr-2 text-ink-muted">{i + 1}.</span>{q.question}</p>
                <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
                  {q.options.map((o) => (
                    <li key={o.id} className={clsx('rounded-md px-3 py-1.5 text-[14px]', o.id === q.correctOptionId ? 'bg-success-50 font-medium text-success' : 'bg-ivory text-ink-soft')}>
                      {q.numeric ? 'Answer: ' : `${o.id}. `}{o.text}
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
    </>
  );
}
