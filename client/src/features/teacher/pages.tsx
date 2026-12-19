import clsx from 'clsx';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MAX_PDF_MB, MAX_PHOTOS, MAX_QUIZ_PAGES } from '@portal/shared';
import { isPhoto, UPLOAD_ACCEPT, uploadBody, uploadProblem } from '@/lib/uploads';
import { toast } from 'sonner';
import { AlertTriangle, BarChart3, Loader2, RotateCcw, ScanText, CalendarCheck, CheckCircle2, ClipboardList, Eye, FileText, GraduationCap, Plus, Shapes, Target, Trash2, Upload } from 'lucide-react';
import { AccuracyList, ChartCard } from '@/components/charts';
import { Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, ErrorState, Input, Modal, Notice, PageHeader, SearchInput, Select, Skeleton, StatCard, StatusBadge, type Column } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatDate, formatDateTime, formatRelative, pct } from '@/lib/format';
import { ProgressView, type Progress } from '@/features/common/ProgressView';
import { useTeacherLookups, type Material } from './api';
import { AssignModal } from './QuizEditorPage';

/* -------------------------------- Dashboard -------------------------------- */

interface Overview {
  counts: { classes: number; students: number; quizzes: number; pendingAssessments: number };
  completionRate: number | null;
  averageScore: number | null;
  needsSupport: Array<{ studentId: string; fullName: string; reason?: string }>;
  upcoming: Array<{ id: string; title: string; dueAt: string; assigned: number; completed: number }>;
}

export function TeacherDashboard() {
  const q = useQuery({ queryKey: ['teacher', 'overview'], queryFn: () => api.get<Overview>('/teacher/overview') });
  const lookups = useTeacherLookups();
  const d = q.data;
  return (
    <>
      <PageHeader title="Teaching overview" description="Your classes, assessments in progress and learners who may need support." actions={<Link to="/teacher/quizzes/create"><Button icon={Plus}>Create quiz</Button></Link>} />
      {q.error ? <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-6">
            <StatCard label="Classes" value={d?.counts.classes} icon={Shapes} loading={q.isLoading} />
            <StatCard label="Students taught" value={d?.counts.students} icon={GraduationCap} loading={q.isLoading} />
            <StatCard label="Quizzes created" value={d?.counts.quizzes} icon={ClipboardList} loading={q.isLoading} />
            <StatCard label="Open assessments" value={d?.counts.pendingAssessments} icon={CalendarCheck} loading={q.isLoading} tone="gold" />
            <StatCard label="Completion rate" value={pct(d?.completionRate)} icon={CheckCircle2} loading={q.isLoading} tone="gold" />
            <StatCard label="Average score" value={pct(d?.averageScore)} icon={Target} loading={q.isLoading} tone="gold" />
          </div>
          {lookups.data && lookups.data.classes.length === 0 && <Notice tone="warning" title="No classes assigned">Ask your institution to assign you to a class before you can assign quizzes.</Notice>}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Open assessments" action={<Link to="/teacher/assignments" className="text-[13px] font-medium text-forest hover:underline">View all</Link>}>
              {q.isLoading ? <Skeleton className="h-32" /> : d?.upcoming.length ? (
                <ul className="divide-y divide-line">
                  {d.upcoming.map((a) => (
                    <li key={a.id} className="flex items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0"><Link to={`/teacher/analytics?assignment=${a.id}`} className="truncate font-medium text-forest hover:underline">{a.title}</Link><p className="text-[12.5px] text-ink-muted">Due {formatDateTime(a.dueAt)}</p></div>
                      <span className="shrink-0 text-[13.5px] tabular-nums text-ink-soft">{a.completed}/{a.assigned} done</span>
                    </li>
                  ))}
                </ul>
              ) : <EmptyState icon={CalendarCheck} title="Nothing open right now" description="Assign a published quiz to a class to see progress here." />}
            </Card>
            <Card title="Students who may need support" description="Average below 50% or two or more overdue quizzes">
              {q.isLoading ? <Skeleton className="h-32" /> : d?.needsSupport.length ? (
                <ul className="divide-y divide-line">
                  {d.needsSupport.map((s) => (
                    <li key={s.studentId} className="flex items-center justify-between gap-3 py-2.5 text-[14px]">
                      <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-warning" aria-hidden />{s.fullName}</span>
                      <Badge tone="warning">{s.reason}</Badge>
                    </li>
                  ))}
                </ul>
              ) : <EmptyState icon={CheckCircle2} title="No one flagged" />}
            </Card>
          </div>
        </div>
      )}
    </>
  );
}

/* -------------------------------- Materials -------------------------------- */

const fmtSize = (b?: number) => (b ? (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1e3)} KB`) : '—');

const isBusy = (m: Pick<Material, 'status'>) => m.status === 'uploaded' || m.status === 'processing';

const MATERIAL_LABELS: Record<Material['status'], string> = {
  uploaded: 'Uploaded',
  processing: 'Processing',
  ready: 'Completed',
  needs_ocr: 'Needs OCR',
  failed: 'Failed',
};

/** Human-readable progress line for a material that is being processed. */
function progressText(m: Material) {
  if (m.status === 'uploaded') return 'Waiting to start…';
  if (m.stage === 'ocr') return m.progress.total ? `Reading scanned pages (OCR) · ${m.progress.done}/${m.progress.total}` : 'Reading scanned pages (OCR)…';
  return 'Extracting text…';
}

function MaterialStatus({ m }: { m: Material }) {
  return (
    <div className="space-y-1">
      <StatusBadge status={m.status} label={MATERIAL_LABELS[m.status]} />
      {isBusy(m) && (
        <p className="flex items-center gap-1.5 text-[12px] text-ink-muted">
          <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
          {progressText(m)}
        </p>
      )}
      {m.status === 'failed' && m.error && <p className="max-w-[260px] text-[12px] text-danger">{m.error}</p>}
      {m.status === 'ready' && m.extractionMethod && m.extractionMethod !== 'text' && (
        <p className="text-[12px] text-ink-muted">Text from OCR{m.ocrConfidence != null ? ` · ${m.ocrConfidence}% confidence` : ''}</p>
      )}
    </div>
  );
}

export function MaterialsPage() {
  const qc = useQueryClient();
  const lookups = useTeacherLookups();
  const q = useQuery({
    queryKey: ['teacher', 'materials'],
    queryFn: () => api.get<{ items: Material[] }>('/teacher/materials'),
    // Poll only while something is still being processed on the server.
    refetchInterval: (query) => (query.state.data?.items.some(isBusy) ? 2000 : false),
  });
  // Announce background OCR results when a polled material leaves `processing`.
  const lastStatus = useRef(new Map<string, Material['status']>());
  useEffect(() => {
    for (const m of q.data?.items ?? []) {
      const before = lastStatus.current.get(m.id);
      if (before && isBusy({ status: before }) && !isBusy(m)) {
        if (m.status === 'ready') toast.success(`${m.title}: ${m.pageCount} pages processed`);
        else if (m.status === 'failed') toast.error(`${m.title}: ${m.error ?? 'Processing failed'}`);
        qc.invalidateQueries({ queryKey: ['teacher', 'material', m.id] });
      }
      lastStatus.current.set(m.id, m.status);
    }
  }, [q.data, qc]);
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState('');
  const [preview, setPreview] = useState<Material | null>(null);
  const [deleting, setDeleting] = useState<Material | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const upload = useMutation({
    mutationFn: async () => api.post<{ material: Material }>('/teacher/materials', await uploadBody(files, { title, subjectName: subject })),
    onSuccess: (r) => {
      const m = r.material;
      if (m.status === 'ready') toast.success(`${m.title}: ${m.pageCount} pages processed`);
      else if (isBusy(m)) toast.info(`Reading the ${m.pageCount === 1 ? 'page' : `${m.pageCount} pages`} of ${m.title}. You can keep working.`);
      else if (m.status === 'needs_ocr') toast.warning('Uploaded, but no text could be extracted. It looks scanned, and OCR is turned off on this server.');
      else toast.error(m.error ?? 'Processing failed');
      // Show the new row (and its status) immediately, then sync with the server.
      qc.setQueryData<{ items: Material[] }>(['teacher', 'materials'], (old) => (old ? { items: [m, ...old.items.filter((x) => x.id !== m.id)] } : old));
      lastStatus.current.set(m.id, m.status);
      qc.invalidateQueries({ queryKey: ['teacher', 'materials'] });
      setOpen(false);
      setFiles([]);
      setTitle('');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const process = useMutation({
    mutationFn: (m: Material) => api.post<{ material: Material }>(`/teacher/materials/${m.id}/process`),
    onSuccess: ({ material: m }) => {
      if (m.status === 'ready') toast.success(`${m.title}: ${m.pageCount} pages processed`);
      else if (isBusy(m)) toast.info(`Processing ${m.title}…`);
      else toast.error(m.error ?? 'Processing failed');
      qc.setQueryData<{ items: Material[] }>(['teacher', 'materials'], (old) => (old ? { items: old.items.map((x) => (x.id === m.id ? m : x)) } : old));
      lastStatus.current.set(m.id, m.status);
      qc.invalidateQueries({ queryKey: ['teacher', 'materials'] });
      qc.invalidateQueries({ queryKey: ['teacher', 'material', m.id] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({
    mutationFn: (m: Material) => api.del(`/teacher/materials/${m.id}`),
    onSuccess: () => { toast.success('Material deleted'); qc.invalidateQueries({ queryKey: ['teacher', 'materials'] }); setDeleting(null); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const pick = (list: FileList | null) => {
    const chosen = [...(list ?? [])];
    if (!chosen.length) return;
    const problem = uploadProblem(chosen);
    if (problem) return toast.error(problem);
    setFiles(chosen);
    if (!title && !isPhoto(chosen[0])) setTitle(chosen[0].name.replace(/\.(pdf|docx)$/i, ''));
  };
  const openFile = async (m: Material) => {
    try {
      const res = await fetch(`/api/teacher/materials/${m.id}/file`, { credentials: 'include' });
      if (!res.ok) throw new Error();
      if (res.headers.get('content-type')?.includes('application/json')) {
        const { data } = await res.json();
        window.open(data.url, '_blank', 'noopener');
      } else window.open(URL.createObjectURL(await res.blob()), '_blank', 'noopener');
    } catch {
      toast.error('Could not open the file');
    }
  };
  const columns: Column<Material>[] = [
    { key: 't', header: 'Material', cell: (m) => <div><p className="font-medium">{m.title}</p><p className="text-[12.5px] text-ink-muted">{m.originalName} · {fmtSize(m.sizeBytes)}</p></div> },
    { key: 'p', header: 'Pages', cell: (m) => <span className="tabular-nums">{m.pageCount || '—'}</span> },
    { key: 's', header: 'Status', cell: (m) => <MaterialStatus m={m} /> },
    { key: 'd', header: 'Uploaded', hideOnMobile: true, cell: (m) => formatRelative(m.createdAt) },
    {
      key: 'a', header: <span className="sr-only">Actions</span>, className: 'w-0 whitespace-nowrap text-right',
      cell: (m) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" icon={Eye} onClick={() => setPreview(m)} aria-label="Preview text">Text</Button>
          <Button size="sm" variant="ghost" icon={FileText} onClick={() => openFile(m)} aria-label="Open file" />
          {m.status === 'ready' && <Link to="/teacher/quizzes/create"><Button size="sm" variant="secondary">Use</Button></Link>}
          {m.status === 'needs_ocr' && m.ocrAvailable && (
            <Button size="sm" variant="secondary" icon={ScanText} loading={process.isPending && process.variables?.id === m.id} onClick={() => process.mutate(m)}>Run OCR</Button>
          )}
          {m.status === 'failed' && (
            <Button size="sm" variant="secondary" icon={RotateCcw} loading={process.isPending && process.variables?.id === m.id} onClick={() => process.mutate(m)}>Retry</Button>
          )}
          <Button size="sm" variant="ghost" icon={Trash2} aria-label="Delete" className="text-danger hover:bg-danger-50 hover:text-danger" onClick={() => setDeleting(m)} />
        </div>
      ),
    },
  ];
  return (
    <>
      <PageHeader title="Course materials" description="Add PDFs, Word files or photos of textbook pages to generate questions from them. Files are private to you and stored securely." actions={<Button icon={Upload} onClick={() => setOpen(true)}>Add material</Button>} />
      <section className="surface overflow-hidden">
        <DataTable columns={columns} rows={q.data?.items} loading={q.isLoading} error={q.error ? errorMessage(q.error) : null} rowKey={(m) => m.id} empty={<EmptyState icon={FileText} title="No materials yet" description="Add a PDF, a Word file or photos. Scans and photos are read automatically, in English and Tamil." />} />
      </section>
      <Modal open={open} onClose={() => setOpen(false)} title="Add material" footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button loading={upload.isPending} disabled={!files.length} onClick={() => upload.mutate()}>Upload & extract</Button></>}>
        <div className="space-y-4">
          <button type="button" onClick={() => input.current?.click()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); pick(e.dataTransfer.files); }} className="flex w-full flex-col items-center rounded-xl border border-dashed border-line bg-ivory/60 px-4 py-8 text-center hover:border-forest-500/50">
            <Upload className="mb-2 h-6 w-6 text-forest" />
            <span className="font-medium">{files.length > 1 ? `${files.length} photos` : (files[0]?.name ?? 'Drop a file here or click to browse')}</span>
            <span className="text-[12.5px] text-ink-muted">PDF or Word up to {MAX_PDF_MB} MB, or up to {MAX_PHOTOS} photos. You can use up to {MAX_QUIZ_PAGES} pages per quiz.</span>
          </button>
          <input ref={input} type="file" accept={UPLOAD_ACCEPT} multiple aria-label="File or photos" className="sr-only" onChange={(e) => pick(e.target.files)} />
          <Input label="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <Select label="Subject" value={subject} onChange={(e) => setSubject(e.target.value)}>
            <option value="">Optional</option>
            {lookups.data?.subjects.map((s) => <option key={s.id} value={s.name}>{s.name}</option>)}
          </Select>
          {upload.isPending && <p className="text-[13px] text-ink-muted">Uploading and extracting text… large files can take a moment.</p>}
        </div>
      </Modal>
      {/* Read the live row so the preview follows status changes while it is open. */}
      <MaterialPreview material={preview ? (q.data?.items.find((x) => x.id === preview.id) ?? preview) : null} onClose={() => setPreview(null)} />
      <ConfirmDialog open={Boolean(deleting)} onClose={() => setDeleting(null)} onConfirm={() => deleting && del.mutate(deleting)} loading={del.isPending} tone="danger" title="Delete material?" confirmLabel="Delete" message="The file and its extracted text will be removed. Quizzes already created from it are not affected." />
    </>
  );
}

function MaterialPreview({ material, onClose }: { material: Material | null; onClose: () => void }) {
  const busy = material ? isBusy(material) : false;
  const q = useQuery({
    queryKey: ['teacher', 'material', material?.id],
    queryFn: () => api.get<{ material: Material; pages: Array<{ n: number; chars: number; preview: string }> }>(`/teacher/materials/${material!.id}`),
    enabled: Boolean(material) && !busy,
    retry: 1,
  });
  const done = material && material.progress.total ? Math.round((material.progress.done / material.progress.total) * 100) : 0;
  return (
    <Modal open={Boolean(material)} onClose={onClose} size="lg" title={material?.title ?? ''} description="Extracted text (first 1,200 characters per page)">
      {material?.status === 'needs_ocr' && (
        <div className="mb-4">
          <Notice tone="warning" title="No extractable text">
            {material.ocrAvailable
              ? 'This PDF appears to be scanned images. Use "Run OCR" in the list to read the text from the page images.'
              : 'This PDF appears to be scanned images and OCR is turned off on this server. Upload a searchable PDF instead.'}
          </Notice>
        </div>
      )}
      {material?.status === 'failed' && (
        <div className="mb-4">
          <Notice tone="danger" title="Processing failed">{material.error ?? 'The PDF could not be processed.'} Use "Retry" in the list to try again.</Notice>
        </div>
      )}
      {busy && material ? (
        <div className="space-y-3 py-6 text-center" role="status">
          <Loader2 className="mx-auto h-6 w-6 animate-spin text-forest" aria-hidden />
          <p className="text-[14px] text-ink-soft">{progressText(material)}</p>
          {material.progress.total > 0 && (
            <div className="mx-auto h-2 max-w-xs overflow-hidden rounded-full bg-line/70">
              <div className="h-full rounded-full bg-forest transition-all" style={{ width: `${done}%` }} />
            </div>
          )}
          <p className="text-[12.5px] text-ink-muted">You can close this window; processing continues on the server.</p>
        </div>
      ) : q.isLoading ? (
        <Skeleton className="h-60" />
      ) : q.error ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : (
        <div className="space-y-4">
          {q.data?.pages.map((p) => (
            <div key={p.n}>
              <p className="eyebrow mb-1">Page {p.n} · {p.chars} characters</p>
              <p className="whitespace-pre-wrap rounded-lg bg-ivory p-3 text-[13px] text-ink-soft">{p.preview || 'No text on this page.'}</p>
            </div>
          ))}
          {q.data && q.data.pages.length === 0 && <p className="text-[13px] text-ink-muted">{q.data.material.pageCount > MAX_QUIZ_PAGES ? 'Pages of this file are read when you choose them for a quiz.' : 'No text has been extracted from this file.'}</p>}
        </div>
      )}
    </Modal>
  );
}

/* --------------------------------- Quizzes --------------------------------- */

interface QuizRow { id: string; title: string; subjectName: string; status: string; hasUnpublishedChanges: boolean; latestVersion: number; questionCount: number; assignments: number; updatedAt: string; source?: { method?: string; summary?: string } }

export function QuizzesPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [assigning, setAssigning] = useState<QuizRow | null>(null);
  const [removing, setRemoving] = useState<QuizRow | null>(null);
  const q = useQuery({ queryKey: ['teacher', 'quizzes', status], queryFn: () => api.get<{ items: QuizRow[] }>('/teacher/quizzes', { status }) });
  const del = useMutation({
    mutationFn: (x: QuizRow) => api.del<{ archived: boolean }>(`/teacher/quizzes/${x.id}`),
    onSuccess: (r) => { toast.success(r.archived ? 'Quiz archived (it has assignments, so results are kept)' : 'Quiz deleted'); qc.invalidateQueries({ queryKey: ['teacher'] }); setRemoving(null); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rows = q.data?.items.filter((x) => !search || x.title.toLowerCase().includes(search.toLowerCase()));
  const columns: Column<QuizRow>[] = [
    { key: 't', header: 'Quiz', cell: (x) => <div><Link to={`/teacher/quizzes/${x.id}/edit`} className="font-medium text-forest hover:underline">{x.title}</Link><p className="text-[12.5px] text-ink-muted">{x.subjectName} · {x.questionCount} questions{x.source?.summary ? ` · ${x.source.summary}` : ''}</p></div> },
    { key: 's', header: 'Status', cell: (x) => <div className="flex flex-wrap gap-1.5"><StatusBadge status={x.status} />{x.status === 'published' && x.hasUnpublishedChanges && <Badge tone="warning">Edited</Badge>}</div> },
    { key: 'a', header: 'Assigned', hideOnMobile: true, cell: (x) => <span className="tabular-nums">{x.assignments}</span> },
    { key: 'u', header: 'Updated', hideOnMobile: true, cell: (x) => formatRelative(x.updatedAt) },
    {
      key: 'x', header: <span className="sr-only">Actions</span>, className: 'w-0 whitespace-nowrap text-right',
      cell: (x) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" onClick={() => navigate(`/teacher/quizzes/${x.id}/edit`)}>Edit</Button>
          <Button size="sm" variant="secondary" disabled={x.status !== 'published' || x.hasUnpublishedChanges} onClick={() => setAssigning(x)}>Assign</Button>
          {x.status !== 'archived' && <Button size="sm" variant="ghost" icon={Trash2} aria-label="Delete or archive" className="text-danger hover:bg-danger-50 hover:text-danger" onClick={() => setRemoving(x)} />}
        </div>
      ),
    },
  ];
  return (
    <>
      <PageHeader title="Quizzes" description="Drafts stay private until you publish them. Published quizzes can be assigned to your classes." actions={<Link to="/teacher/quizzes/create"><Button icon={Plus}>Create quiz</Button></Link>} />
      <section className="surface overflow-hidden">
        <div className="flex flex-col gap-2 border-b border-line p-3 sm:flex-row">
          <SearchInput value={search} onChange={setSearch} placeholder="Search quizzes" className="sm:w-72" />
          <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} className="sm:w-44"><option value="">Active quizzes</option><option value="draft">Drafts</option><option value="published">Published</option><option value="archived">Archived</option></Select>
        </div>
        <DataTable columns={columns} rows={rows} loading={q.isLoading} error={q.error ? errorMessage(q.error) : null} rowKey={(x) => x.id} empty={<EmptyState icon={ClipboardList} title="No quizzes yet" action={<Link to="/teacher/quizzes/create"><Button icon={Plus}>Create your first quiz</Button></Link>} />} />
      </section>
      {assigning && <AssignModal quizId={assigning.id} title={assigning.title} open onClose={() => setAssigning(null)} />}
      <ConfirmDialog open={Boolean(removing)} onClose={() => setRemoving(null)} onConfirm={() => removing && del.mutate(removing)} loading={del.isPending} tone="danger" title={removing?.assignments ? 'Archive quiz?' : 'Delete quiz?'} confirmLabel={removing?.assignments ? 'Archive' : 'Delete'} message={removing?.assignments ? 'This quiz has been assigned, so it will be archived and all results kept.' : 'This draft will be permanently deleted.'} />
    </>
  );
}

/* ------------------------------- Assignments ------------------------------- */

interface AssignmentRow { id: string; quizId: string; title: string; subjectName?: string; className?: string; startAt: string; dueAt: string; assigned: number; completed: number; average: number | null; status: string }

export function AssignmentsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['teacher', 'assignments'], queryFn: () => api.get<{ items: AssignmentRow[] }>('/teacher/assignments') });
  const [closing, setClosing] = useState<AssignmentRow | null>(null);
  const close = useMutation({
    mutationFn: (a: AssignmentRow) => api.post(`/teacher/assignments/${a.id}/close`),
    onSuccess: () => { toast.success('Assignment closed'); qc.invalidateQueries({ queryKey: ['teacher'] }); setClosing(null); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const columns: Column<AssignmentRow>[] = [
    { key: 't', header: 'Quiz', cell: (a) => <div><p className="font-medium">{a.title}</p><p className="text-[12.5px] text-ink-muted">{a.className} · {a.subjectName}</p></div> },
    { key: 'w', header: 'Window', hideOnMobile: true, cell: (a) => <span className="text-[13px] text-ink-soft">{formatDateTime(a.startAt)} → {formatDateTime(a.dueAt)}</span> },
    { key: 'c', header: 'Completed', cell: (a) => <span className="tabular-nums">{a.completed}/{a.assigned}</span> },
    { key: 'avg', header: 'Average', hideOnMobile: true, cell: (a) => <span className="tabular-nums">{pct(a.average)}</span> },
    { key: 's', header: 'Status', cell: (a) => <StatusBadge status={a.status} /> },
    {
      key: 'x', header: <span className="sr-only">Actions</span>, className: 'w-0 whitespace-nowrap text-right',
      cell: (a) => (
        <div className="flex justify-end gap-1">
          <Link to={`/teacher/analytics?assignment=${a.id}`}><Button size="sm" variant="secondary" icon={BarChart3}>Results</Button></Link>
          {['published', 'in_progress', 'scheduled'].includes(a.status) && <Button size="sm" variant="ghost" onClick={() => setClosing(a)}>Close</Button>}
        </div>
      ),
    },
  ];
  return (
    <>
      <PageHeader title="Assignments" description="Track each assigned quiz from scheduled to closed." />
      <section className="surface overflow-hidden">
        <DataTable columns={columns} rows={q.data?.items} loading={q.isLoading} error={q.error ? errorMessage(q.error) : null} rowKey={(a) => a.id} empty={<EmptyState icon={CalendarCheck} title="No assignments yet" description="Publish a quiz, then assign it to a class." />} />
      </section>
      <ConfirmDialog open={Boolean(closing)} onClose={() => setClosing(null)} onConfirm={() => closing && close.mutate(closing)} loading={close.isPending} title="Close assignment?" confirmLabel="Close now" message="Students will no longer be able to start or continue this quiz. Submitted results are kept." />
    </>
  );
}

/* --------------------------------- Students -------------------------------- */

interface StudentRow { id: string; fullName: string; username: string; status: string; classNames: string[]; assigned: number; completed: number; overdue: number; average: number | null; needsAttention: boolean; reason?: string }

export function TeacherStudentsPage() {
  const lookups = useTeacherLookups();
  const [classId, setClassId] = useState('');
  const [search, setSearch] = useState('');
  const [detail, setDetail] = useState<StudentRow | null>(null);
  const q = useQuery({ queryKey: ['teacher', 'students', classId], queryFn: () => api.get<{ items: StudentRow[] }>('/teacher/students', { classId }) });
  const progress = useQuery({ queryKey: ['teacher', 'progress', detail?.id], queryFn: () => api.get<{ progress: Progress }>(`/teacher/students/${detail!.id}/progress`), enabled: Boolean(detail) });
  const rows = q.data?.items.filter((s) => !search || `${s.fullName} ${s.username}`.toLowerCase().includes(search.toLowerCase()));
  const columns: Column<StudentRow>[] = [
    { key: 'n', header: 'Student', cell: (s) => <div><p className="font-medium">{s.fullName}</p><p className="text-[12.5px] text-ink-muted">{s.classNames.join(', ')}</p></div> },
    { key: 'c', header: 'Completed', cell: (s) => <span className="tabular-nums">{s.completed}/{s.assigned}</span> },
    { key: 'o', header: 'Overdue', hideOnMobile: true, cell: (s) => <span className={s.overdue ? 'tabular-nums text-danger' : 'tabular-nums'}>{s.overdue}</span> },
    { key: 'a', header: 'Average', cell: (s) => <span className="tabular-nums">{pct(s.average)}</span> },
    { key: 'f', header: 'Attention', hideOnMobile: true, cell: (s) => (s.needsAttention ? <Badge tone="warning">{s.reason}</Badge> : <span className="text-ink-muted">—</span>) },
  ];
  return (
    <>
      <PageHeader title="Students" description="Learners enrolled in the classes you teach." />
      <section className="surface overflow-hidden">
        <div className="flex flex-col gap-2 border-b border-line p-3 sm:flex-row">
          <SearchInput value={search} onChange={setSearch} placeholder="Search students" className="sm:w-72" />
          <Select aria-label="Class" value={classId} onChange={(e) => setClassId(e.target.value)} className="sm:w-52"><option value="">All my classes</option>{lookups.data?.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        </div>
        <DataTable columns={columns} rows={rows} loading={q.isLoading} error={q.error ? errorMessage(q.error) : null} rowKey={(s) => s.id} onRowClick={setDetail} empty={<EmptyState icon={GraduationCap} title="No students" description="Students appear once your institution enrols them in your classes." />} />
      </section>
      <Modal open={Boolean(detail)} onClose={() => setDetail(null)} size="xl" title={detail?.fullName ?? ''} description="Learning progress">
        {progress.isLoading ? <Skeleton className="h-64" /> : progress.error ? <Notice tone="danger">{errorMessage(progress.error)}</Notice> : progress.data && <ProgressView progress={progress.data.progress} />}
      </Modal>
    </>
  );
}

/* -------------------------------- Analytics -------------------------------- */

interface AnalyticsOverview {
  assignments: Array<{ id: string; title: string; className: string; startAt: string; dueAt: string; assigned: number; completed: number; average: number | null }>;
  classes: Array<{ name: string; average: number | null; attempts: number }>;
  needsRevision: Array<{ studentId: string; fullName: string; reason?: string }>;
}
interface AssignmentAnalytics {
  assignment: { id: string; title: string; className?: string; dueAt: string; version: number; totalMarks: number; questionCount: number };
  stats: { assigned: number; completed: number; average: number | null; highest: number | null; lowest: number | null };
  students: Array<{ studentId: string; fullName: string; attempts: number; best: number | null; score?: number; maxScore: number; lastSubmittedAt?: string; status: string; passed?: boolean | null; violations?: number; terminated?: boolean }>;
  integrity?: Array<{ attemptId: string; fullName?: string; attemptNumber: number; violationCount: number; terminated: boolean; terminationReason: string | null; events: Array<{ type: string; at: string; counted: boolean; detail?: string }> }>;
  questions: Array<{ qid: string; number: number; question: string; topic: string; responses: number; correctRate: number | null; commonWrongOption: { id: string; text?: string; count: number } | null }>;
  frequentlyMissed: AssignmentAnalytics['questions'];
  topics: Array<{ name: string; accuracy: number; correct: number; total: number }>;
  history: Array<{ id: string; student?: string; attemptNumber: number; percentage: number; score: number; submittedAt: string; autoSubmitted: boolean }>;
}

const STUDENT_STATUS: Record<string, 'success' | 'warning' | 'danger' | 'neutral'> = { completed: 'success', in_progress: 'warning', missed: 'danger', not_started: 'neutral' };

export function TeacherAnalyticsPage() {
  const [params, setParams] = useSearchParams();
  const selected = params.get('assignment') ?? '';
  const overview = useQuery({ queryKey: ['teacher', 'analytics'], queryFn: () => api.get<AnalyticsOverview>('/teacher/analytics') });
  const detail = useQuery({ queryKey: ['teacher', 'analytics', selected], queryFn: () => api.get<AssignmentAnalytics>(`/teacher/analytics/assignments/${selected}`), enabled: Boolean(selected) });
  const o = overview.data;
  const d = detail.data;
  return (
    <>
      <PageHeader title="Analytics" description="Marks, question difficulty and topic mastery across your assessments." />
      {overview.error ? <ErrorState message={errorMessage(overview.error)} /> : (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
            <ChartCard title="Average score by class" description="Best attempt per student, across your assignments" kind="bar" data={(o?.classes ?? []).filter((c) => c.average !== null).map((c) => ({ name: c.name, average: Math.round((c.average ?? 0) * 10) / 10 }))} xKey="name" series={[{ key: 'average', label: 'Average' }]} yUnit="%" yMax={100} emptyText="No submitted attempts yet" />
            <Card title="Students needing revision">
              {o?.needsRevision.length ? (
                <ul className="divide-y divide-line">{o.needsRevision.map((s) => <li key={s.studentId} className="flex justify-between gap-3 py-2 text-[14px]"><span>{s.fullName}</span><Badge tone="warning">{s.reason}</Badge></li>)}</ul>
              ) : <EmptyState title="No one flagged" />}
            </Card>
          </div>

          <Card title="Assessment" description="Choose an assignment to see detailed results">
            <Select aria-label="Assignment" value={selected} onChange={(e) => setParams(e.target.value ? { assignment: e.target.value } : {})}>
              <option value="">Select an assignment</option>
              {o?.assignments.map((a) => <option key={a.id} value={a.id}>{a.title} · {a.className} · due {formatDate(a.dueAt)} ({a.completed}/{a.assigned})</option>)}
            </Select>
          </Card>

          {selected && (detail.isLoading ? <Skeleton className="h-80" /> : detail.error ? <ErrorState message={errorMessage(detail.error)} /> : d && (
            <>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                <StatCard label="Completed" value={`${d.stats.completed}/${d.stats.assigned}`} icon={CheckCircle2} />
                <StatCard label="Average" value={pct(d.stats.average)} icon={Target} tone="gold" />
                <StatCard label="Highest" value={pct(d.stats.highest)} icon={Target} />
                <StatCard label="Lowest" value={pct(d.stats.lowest)} icon={Target} />
                <StatCard label="Questions" value={d.assignment.questionCount} hint={`Version ${d.assignment.version} · ${d.assignment.totalMarks} marks`} icon={ClipboardList} />
              </div>
              <div className="grid gap-6 lg:grid-cols-2">
                <ChartCard title="Correct answers per question" kind="bar" data={d.questions.map((q) => ({ q: `Q${q.number}`, rate: q.correctRate === null ? 0 : Math.round(q.correctRate) }))} xKey="q" series={[{ key: 'rate', label: 'Correct' }]} yUnit="%" yMax={100} emptyText="No responses yet" />
                <Card title="Topic accuracy" description="Weakest first"><AccuracyList items={d.topics.map((t) => ({ name: t.name, accuracy: t.accuracy, detail: `${t.correct}/${t.total}` }))} /></Card>
              </div>
              <Card title="Frequently missed questions" description="Below 60% correct">
                {d.frequentlyMissed.length ? (
                  <ul className="divide-y divide-line">
                    {d.frequentlyMissed.map((q) => (
                      <li key={q.qid} className="py-3 text-[14px]">
                        <p><span className="font-semibold">Q{q.number}.</span> {q.question}</p>
                        <p className="mt-1 text-[12.5px] text-ink-muted">{q.topic} · {pct(q.correctRate)} correct{q.commonWrongOption ? ` · ${q.commonWrongOption.id ? `most chose ${q.commonWrongOption.id} (“${q.commonWrongOption.text}”)` : `most common wrong answer “${q.commonWrongOption.text}”`} ×${q.commonWrongOption.count}` : ''}</p>
                      </li>
                    ))}
                  </ul>
                ) : <EmptyState title="No frequently missed questions" />}
              </Card>
              <section className="surface overflow-hidden">
                <header className="border-b border-line px-5 py-4"><h2 className="text-[15px] font-semibold">Student marks</h2></header>
                <DataTable
                  rows={d.students}
                  rowKey={(s) => s.studentId}
                  columns={[
                    { key: 'n', header: 'Student', cell: (s) => <span className="font-medium">{s.fullName}</span> },
                    { key: 's', header: 'Status', cell: (s) => <Badge tone={STUDENT_STATUS[s.status]}>{s.status.replace('_', ' ')}</Badge> },
                    { key: 'm', header: 'Best score', cell: (s) => <span className="tabular-nums">{s.best === null ? '—' : `${s.score}/${s.maxScore} (${s.best.toFixed(0)}%)`}</span> },
                    { key: 'p', header: 'Result', hideOnMobile: true, cell: (s) => (s.passed === null || s.passed === undefined ? '—' : <Badge tone={s.passed ? 'success' : 'danger'}>{s.passed ? 'Passed' : 'Not passed'}</Badge>) },
                    { key: 'v', header: 'Violations', hideOnMobile: true, cell: (s) => <span className={clsx('tabular-nums', s.terminated && 'font-semibold text-danger')}>{s.violations ?? 0}{s.terminated ? ' · ended' : ''}</span> },
                    { key: 'a', header: 'Attempts', hideOnMobile: true, cell: (s) => <span className="tabular-nums">{s.attempts}</span> },
                    { key: 'l', header: 'Last submitted', hideOnMobile: true, cell: (s) => (s.lastSubmittedAt ? formatDateTime(s.lastSubmittedAt) : '—') },
                  ]}
                />
              </section>
              {Boolean(d.integrity?.length) && (
                <Card title="Examination integrity" description="Browser events recorded during attempts, timestamped by the server. Uncounted events are logged only.">
                  <ul className="divide-y divide-line text-[14px]">
                    {d.integrity!.map((x) => (
                      <li key={x.attemptId} className="py-3">
                        <p className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{x.fullName ?? 'Student'} · attempt {x.attemptNumber}</span>
                          <Badge tone={x.terminated ? 'danger' : 'warning'}>{x.terminated ? 'Ended by policy' : `${x.violationCount} violation${x.violationCount === 1 ? '' : 's'}`}</Badge>
                        </p>
                        {x.terminationReason && <p className="mt-1 text-[12.5px] text-danger">{x.terminationReason}</p>}
                        <ul className="mt-1.5 space-y-0.5 text-[12.5px] text-ink-muted">
                          {x.events.map((ev, i) => (
                            <li key={i}>{formatDateTime(ev.at)} · {ev.type.replace(/_/g, ' ').toLowerCase()}{ev.counted ? '' : ' (not counted)'}{ev.detail ? ` · ${ev.detail}` : ''}</li>
                          ))}
                        </ul>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
              <Card title="Attempt history">
                {d.history.length ? (
                  <ul className="divide-y divide-line text-[14px]">{d.history.map((h) => <li key={h.id} className="flex justify-between gap-3 py-2"><span>{h.student} · attempt {h.attemptNumber}{h.autoSubmitted && <span className="text-ink-muted"> (time limit)</span>}</span><span className="tabular-nums text-ink-soft">{h.percentage.toFixed(0)}% · {formatDateTime(h.submittedAt)}</span></li>)}</ul>
                ) : <EmptyState title="No attempts yet" />}
              </Card>
            </>
          ))}
        </div>
      )}
    </>
  );
}
