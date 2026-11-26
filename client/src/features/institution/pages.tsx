import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { z } from 'zod';
import { AlertTriangle, BookOpen, CheckCircle2, ClipboardList, Download, GraduationCap, Pencil, Plus, Shapes, Target, Trash2, Users } from 'lucide-react';
import { classSchema, subjectSchema, type ClassMasteryRow } from '@portal/shared';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Select,
  ConfirmDialog,
  DataTable,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  MultiSelect,
  Notice,
  PageHeader,
  SearchInput,
  Skeleton,
  StatCard,
  StatusBadge,
  Textarea,
  type Column,
} from '@/components/ui';
import { api, downloadCsv, errorMessage } from '@/lib/api';
import { formatDate, formatRelative, pct } from '@/lib/format';
import { useInstitutionLookups } from '@/lib/hooks';

/* -------------------------------- Dashboard -------------------------------- */

interface Overview {
  institutionName?: string;
  counts: { students: number; teachers: number; classes: number; assignments: number };
  completionRate: number | null;
  averageScore: number | null;
  needsAttention: Array<{ studentId: string; fullName: string; reason?: string; average: number | null; overdue: number }>;
  activity: Array<{ id: string; summary: string; actorName?: string; actorRole?: string; createdAt: string }>;
}

export function InstitutionDashboard() {
  const q = useQuery({ queryKey: ['institution', 'overview'], queryFn: () => api.get<Overview>('/institution/overview') });
  const d = q.data;
  return (
    <>
      <PageHeader eyebrow={d?.institutionName} title="Institution overview" description="Enrollment, assessment completion and learners who may need support." />
      {q.error ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-6">
            <StatCard label="Students" value={d?.counts.students} icon={GraduationCap} loading={q.isLoading} />
            <StatCard label="Teachers" value={d?.counts.teachers} icon={Users} loading={q.isLoading} />
            <StatCard label="Active classes" value={d?.counts.classes} icon={Shapes} loading={q.isLoading} />
            <StatCard label="Quizzes assigned" value={d?.counts.assignments} icon={ClipboardList} loading={q.isLoading} />
            <StatCard label="Completion rate" value={pct(d?.completionRate)} icon={CheckCircle2} loading={q.isLoading} tone="gold" />
            <StatCard label="Average score" value={pct(d?.averageScore)} icon={Target} loading={q.isLoading} tone="gold" />
          </div>
          <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
            <Card title="Students needing attention" description="Average below 50% or two or more overdue quizzes">
              {q.isLoading ? (
                <Skeleton className="h-32" />
              ) : d?.needsAttention.length ? (
                <ul className="divide-y divide-line">
                  {d.needsAttention.map((s) => (
                    <li key={s.studentId} className="flex items-center justify-between gap-3 py-2.5">
                      <span className="flex items-center gap-2.5 text-[14px] font-medium">
                        <AlertTriangle className="h-4 w-4 text-warning" aria-hidden /> {s.fullName}
                      </span>
                      <Badge tone="warning">{s.reason}</Badge>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState icon={CheckCircle2} title="No one flagged" description="Learners appear here once assessments show they need support." />
              )}
            </Card>
            <Card title="Recent activity">
              {q.isLoading ? (
                <Skeleton className="h-32" />
              ) : d?.activity.length ? (
                <ul className="space-y-3">
                  {d.activity.map((a) => (
                    <li key={a.id} className="text-[13.5px]">
                      <p className="text-ink">{a.summary}</p>
                      <p className="text-[12px] text-ink-muted">{a.actorName} · {formatRelative(a.createdAt)}</p>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="No activity yet" />
              )}
            </Card>
          </div>
        </div>
      )}
    </>
  );
}

/* --------------------------------- Classes --------------------------------- */

interface ClassRow {
  id: string;
  name: string;
  gradeLevel?: string;
  academicYear?: string;
  status: string;
  studentCount: number;
  subjectIds: string[];
  subjects: string[];
  teacherIds: string[];
  teachers: string[];
}
type ClassForm = z.input<typeof classSchema>;

function ClassModal({ klass, open, onClose }: { klass: ClassRow | null; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const lookups = useInstitutionLookups();
  const form = useForm<ClassForm, unknown, z.output<typeof classSchema>>({ resolver: zodResolver(classSchema) });
  useEffect(() => {
    if (open) form.reset(klass ? { name: klass.name, gradeLevel: klass.gradeLevel ?? '', academicYear: klass.academicYear ?? '', subjectIds: klass.subjectIds, teacherIds: klass.teacherIds } : { name: '', gradeLevel: '', academicYear: '', subjectIds: [], teacherIds: [] });
  }, [open, klass, form]);
  const save = useMutation({
    mutationFn: (v: z.output<typeof classSchema>) => (klass ? api.patch(`/institution/classes/${klass.id}`, v) : api.post('/institution/classes', v)),
    onSuccess: () => {
      toast.success(klass ? 'Class updated' : 'Class created');
      qc.invalidateQueries({ queryKey: ['institution'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const e = form.formState.errors;
  return (
    <Modal open={open} onClose={onClose} size="lg" title={klass ? 'Edit class' : 'New class'} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} onClick={form.handleSubmit((v) => save.mutate(v))}>{klass ? 'Save' : 'Create class'}</Button></>}>
      <div className="grid gap-4 sm:grid-cols-3">
        <Input label="Class name" required className="sm:col-span-3" placeholder="e.g. Grade 9 – A" error={e.name?.message} {...form.register('name')} />
        <Input label="Grade level" error={e.gradeLevel?.message} {...form.register('gradeLevel')} />
        <Input label="Academic year" placeholder="2026-27" error={e.academicYear?.message} {...form.register('academicYear')} />
        <div className="hidden sm:block" />
        <div className="sm:col-span-3 grid gap-4 sm:grid-cols-2">
          <Controller control={form.control} name="teacherIds" render={({ field }) => <MultiSelect label="Teachers" options={lookups.data?.teachers ?? []} value={field.value ?? []} onChange={field.onChange} emptyText="Add teachers first" />} />
          <Controller control={form.control} name="subjectIds" render={({ field }) => <MultiSelect label="Subjects" options={lookups.data?.subjects ?? []} value={field.value ?? []} onChange={field.onChange} emptyText="Add subjects first" />} />
        </div>
      </div>
    </Modal>
  );
}

function EnrollmentModal({ klass, onClose }: { klass: ClassRow | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const current = useQuery({ queryKey: ['institution', 'class-students', klass?.id], queryFn: () => api.get<{ items: Array<{ id: string }> }>(`/institution/classes/${klass!.id}/students`), enabled: Boolean(klass) });
  const all = useQuery({ queryKey: ['institution', 'students', 'all', search], queryFn: () => api.get<{ items: Array<{ id: string; fullName: string; username: string; classNames: string[] }> }>('/institution/students', { pageSize: 100, search }), enabled: Boolean(klass) });
  useEffect(() => setSelected(current.data?.items.map((s) => s.id) ?? []), [current.data]);
  const save = useMutation({
    mutationFn: () => api.put(`/institution/classes/${klass!.id}/students`, { studentIds: selected }),
    onSuccess: () => {
      toast.success('Enrollment updated');
      qc.invalidateQueries({ queryKey: ['institution'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open={Boolean(klass)} onClose={onClose} size="lg" title={`Enrollment · ${klass?.name ?? ''}`} description={`${selected.length} students selected`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} onClick={() => save.mutate()}>Save enrollment</Button></>}>
      <div className="space-y-3">
        <SearchInput value={search} onChange={setSearch} placeholder="Search students" />
        {all.isLoading || current.isLoading ? (
          <Skeleton className="h-48" />
        ) : (
          <MultiSelect maxHeight={340} options={(all.data?.items ?? []).map((s) => ({ id: s.id, name: `${s.fullName} (${s.username})`, detail: s.classNames.join(', ') }))} value={selected} onChange={setSelected} emptyText="No students found" />
        )}
        <p className="text-[12.5px] text-ink-muted">Showing up to 100 matches; search to find others. Students already selected stay selected while you search.</p>
      </div>
    </Modal>
  );
}

export function ClassesPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['institution', 'classes'], queryFn: () => api.get<{ items: ClassRow[] }>('/institution/classes') });
  const [editing, setEditing] = useState<ClassRow | null>(null);
  const [open, setOpen] = useState(false);
  const [enrolling, setEnrolling] = useState<ClassRow | null>(null);
  const archive = useMutation({
    mutationFn: (c: ClassRow) => api.patch(`/institution/classes/${c.id}`, { status: c.status === 'active' ? 'archived' : 'active' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['institution'] }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const columns: Column<ClassRow>[] = [
    { key: 'name', header: 'Class', cell: (c) => <div><p className="font-medium">{c.name}</p><p className="text-[12.5px] text-ink-muted">{[c.gradeLevel && `Grade ${c.gradeLevel}`, c.academicYear].filter(Boolean).join(' · ') || '—'}</p></div> },
    { key: 'students', header: 'Students', cell: (c) => <span className="tabular-nums">{c.studentCount}</span> },
    { key: 'teachers', header: 'Teachers', hideOnMobile: true, cell: (c) => <span className="text-ink-soft">{c.teachers.join(', ') || <span className="text-warning">No teacher</span>}</span> },
    { key: 'subjects', header: 'Subjects', hideOnMobile: true, cell: (c) => <span className="text-ink-soft">{c.subjects.join(', ') || '—'}</span> },
    { key: 'status', header: 'Status', cell: (c) => <StatusBadge status={c.status} /> },
    {
      key: 'a',
      header: <span className="sr-only">Actions</span>,
      className: 'w-0 whitespace-nowrap text-right',
      cell: (c) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="secondary" icon={GraduationCap} onClick={() => setEnrolling(c)}>Students</Button>
          <Button size="sm" variant="ghost" icon={Pencil} aria-label={`Edit ${c.name}`} onClick={() => { setEditing(c); setOpen(true); }} />
          <Button size="sm" variant="ghost" onClick={() => archive.mutate(c)}>{c.status === 'active' ? 'Archive' : 'Restore'}</Button>
        </div>
      ),
    },
  ];
  return (
    <>
      <PageHeader title="Classes" description="Classes link students, teachers and subjects. A teacher can only see and assign quizzes to the classes listed here." actions={<Button icon={Plus} onClick={() => { setEditing(null); setOpen(true); }}>New class</Button>} />
      <section className="surface overflow-hidden">
        <DataTable columns={columns} rows={q.data?.items} loading={q.isLoading} error={q.error ? errorMessage(q.error) : null} onRetry={() => q.refetch()} rowKey={(c) => c.id} empty={<EmptyState icon={Shapes} title="No classes yet" description="Create a class, then enrol students and assign teachers." />} />
      </section>
      <ClassModal klass={editing} open={open} onClose={() => setOpen(false)} />
      <EnrollmentModal klass={enrolling} onClose={() => setEnrolling(null)} />
    </>
  );
}

/* --------------------------------- Subjects -------------------------------- */

interface SubjectRow { id: string; name: string; code?: string; description?: string; classCount: number }

export function SubjectsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['institution', 'subjects'], queryFn: () => api.get<{ items: SubjectRow[] }>('/institution/subjects') });
  const [editing, setEditing] = useState<SubjectRow | null>(null);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<SubjectRow | null>(null);
  const form = useForm<z.input<typeof subjectSchema>, unknown, z.output<typeof subjectSchema>>({ resolver: zodResolver(subjectSchema) });
  useEffect(() => {
    if (open) form.reset(editing ? { name: editing.name, code: editing.code ?? '', description: editing.description ?? '' } : { name: '', code: '', description: '' });
  }, [open, editing, form]);
  const save = useMutation({
    mutationFn: (v: z.output<typeof subjectSchema>) => (editing ? api.patch(`/institution/subjects/${editing.id}`, v) : api.post('/institution/subjects', v)),
    onSuccess: () => { toast.success('Subject saved'); qc.invalidateQueries({ queryKey: ['institution'] }); setOpen(false); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({
    mutationFn: (s: SubjectRow) => api.del(`/institution/subjects/${s.id}`),
    onSuccess: () => { toast.success('Subject deleted'); qc.invalidateQueries({ queryKey: ['institution'] }); setDeleting(null); },
    onError: (e) => { toast.error(errorMessage(e)); setDeleting(null); },
  });
  const columns: Column<SubjectRow>[] = [
    { key: 'name', header: 'Subject', cell: (s) => <div><p className="font-medium">{s.name}</p>{s.description && <p className="text-[12.5px] text-ink-muted">{s.description}</p>}</div> },
    { key: 'code', header: 'Code', cell: (s) => s.code ? <Badge>{s.code}</Badge> : '—' },
    { key: 'classes', header: 'Used in', cell: (s) => `${s.classCount} class${s.classCount === 1 ? '' : 'es'}` },
    { key: 'a', header: <span className="sr-only">Actions</span>, className: 'w-0 whitespace-nowrap text-right', cell: (s) => <div className="flex justify-end gap-1"><Button size="sm" variant="ghost" icon={Pencil} aria-label={`Edit ${s.name}`} onClick={() => { setEditing(s); setOpen(true); }} /><Button size="sm" variant="ghost" icon={Trash2} aria-label={`Delete ${s.name}`} className="text-danger hover:bg-danger-50 hover:text-danger" onClick={() => setDeleting(s)} /></div> },
  ];
  const e = form.formState.errors;
  return (
    <>
      <PageHeader title="Subjects" description="Subjects are attached to classes and used to organise quizzes and reports." actions={<Button icon={Plus} onClick={() => { setEditing(null); setOpen(true); }}>New subject</Button>} />
      <section className="surface overflow-hidden">
        <DataTable columns={columns} rows={q.data?.items} loading={q.isLoading} error={q.error ? errorMessage(q.error) : null} rowKey={(s) => s.id} empty={<EmptyState icon={BookOpen} title="No subjects yet" />} />
      </section>
      <Modal open={open} onClose={() => setOpen(false)} title={editing ? 'Edit subject' : 'New subject'} footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button loading={save.isPending} onClick={form.handleSubmit((v) => save.mutate(v))}>Save</Button></>}>
        <div className="space-y-4">
          <Input label="Name" required error={e.name?.message} {...form.register('name')} />
          <Input label="Code" placeholder="MATH" error={e.code?.message} {...form.register('code')} />
          <Textarea label="Description" error={e.description?.message} {...form.register('description')} />
        </div>
      </Modal>
      <ConfirmDialog open={Boolean(deleting)} onClose={() => setDeleting(null)} onConfirm={() => deleting && del.mutate(deleting)} loading={del.isPending} tone="danger" title="Delete subject?" confirmLabel="Delete" message={`${deleting?.name} will be removed. Subjects still attached to classes can’t be deleted.`} />
    </>
  );
}

/* --------------------------------- Reports --------------------------------- */

interface AssessmentRow { id: string; title: string; subject?: string; className?: string; teacher?: string; dueAt: string; assigned: number; completed: number; completionRate: number | null; averageScore: number | null }
interface StudentRow { studentId: string; fullName: string; username?: string; assigned: number; completed: number; overdue: number; average: number | null; needsAttention: boolean; reason?: string }

export function ReportsPage() {
  const [tab, setTab] = useState<'assessments' | 'students' | 'mastery'>('assessments');
  const a = useQuery({ queryKey: ['institution', 'reports', 'assessments'], queryFn: () => api.get<{ items: AssessmentRow[] }>('/institution/reports/assessments'), enabled: tab === 'assessments' });
  const s = useQuery({ queryKey: ['institution', 'reports', 'students'], queryFn: () => api.get<{ items: StudentRow[] }>('/institution/reports/students'), enabled: tab === 'students' });
  const m = useQuery({ queryKey: ['institution', 'reports', 'mastery'], queryFn: () => api.get<{ items: ClassMasteryRow[] }>('/institution/reports/mastery'), enabled: tab === 'mastery' });
  const mCols: Column<ClassMasteryRow>[] = [
    { key: 't', header: 'Topic', cell: (r) => <div><p className="font-medium">{r.topic}</p><p className="text-[12.5px] text-ink-muted">{r.subjectName}</p></div> },
    { key: 'm', header: 'Average mastery', cell: (r) => <span className="tabular-nums">{pct(r.averageMastery)}</span> },
    { key: 's', header: 'Students assessed', cell: (r) => <span className="tabular-nums">{r.students}</span> },
    { key: 'w', header: 'Below threshold', cell: (r) => <span className={r.weakStudents ? 'tabular-nums text-danger' : 'tabular-nums'}>{r.weakStudents}</span> },
  ];
  const [exporting, setExporting] = useState(false);
  const exportCsv = async () => {
    setExporting(true);
    try {
      await downloadCsv(`/institution/reports/${tab}.csv`, `${tab}-report.csv`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setExporting(false);
    }
  };
  const aCols: Column<AssessmentRow>[] = [
    { key: 't', header: 'Quiz', cell: (r) => <div><p className="font-medium">{r.title}</p><p className="text-[12.5px] text-ink-muted">{r.subject} · {r.className}</p></div> },
    { key: 'teacher', header: 'Teacher', hideOnMobile: true, cell: (r) => r.teacher ?? '—' },
    { key: 'due', header: 'Due', hideOnMobile: true, cell: (r) => formatDate(r.dueAt) },
    { key: 'c', header: 'Completed', cell: (r) => <span className="tabular-nums">{r.completed}/{r.assigned} <span className="text-ink-muted">({pct(r.completionRate)})</span></span> },
    { key: 'avg', header: 'Average', cell: (r) => <span className="tabular-nums">{pct(r.averageScore)}</span> },
  ];
  const sCols: Column<StudentRow>[] = [
    { key: 'n', header: 'Student', cell: (r) => <div><p className="font-medium">{r.fullName}</p><p className="text-[12.5px] text-ink-muted">{r.username}</p></div> },
    { key: 'c', header: 'Completed', cell: (r) => <span className="tabular-nums">{r.completed}/{r.assigned}</span> },
    { key: 'o', header: 'Overdue', cell: (r) => <span className={r.overdue ? 'text-danger tabular-nums' : 'tabular-nums'}>{r.overdue}</span> },
    { key: 'avg', header: 'Average', cell: (r) => <span className="tabular-nums">{pct(r.average)}</span> },
    { key: 'flag', header: 'Attention', hideOnMobile: true, cell: (r) => r.needsAttention ? <Badge tone="warning">{r.reason}</Badge> : <span className="text-ink-muted">—</span> },
  ];
  const active = tab === 'assessments' ? a : tab === 'students' ? s : m;
  return (
    <>
      <PageHeader title="Reports" description="Assessment completion and student performance across your institution." actions={<Button variant="secondary" icon={Download} loading={exporting} onClick={exportCsv}>Export CSV</Button>} />
      <div role="tablist" className="mb-4 inline-flex rounded-lg border border-line bg-white p-1">
        {(['assessments', 'students', 'mastery'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`rounded-md px-4 py-1.5 text-[14px] font-medium ${tab === t ? 'bg-forest text-white' : 'text-ink-soft hover:text-forest'}`}>
            {t === 'assessments' ? 'Assessments' : t === 'students' ? 'Students' : 'Topic mastery'}
          </button>
        ))}
      </div>
      <section className="surface overflow-hidden">
        {tab === 'assessments' ? (
          <DataTable columns={aCols} rows={a.data?.items} loading={a.isLoading} error={a.error ? errorMessage(a.error) : null} rowKey={(r) => r.id} empty={<EmptyState icon={ClipboardList} title="No assessments assigned yet" />} />
        ) : tab === 'mastery' ? (
          <DataTable columns={mCols} rows={m.data?.items} loading={m.isLoading} error={m.error ? errorMessage(m.error) : null} rowKey={(r) => `${r.subjectName}:${r.topic}`} empty={<EmptyState icon={Target} title="No graded work yet" description="Academic mastery appears once students submit assigned quizzes. XP never affects it." />} />
        ) : (
          <DataTable columns={sCols} rows={s.data?.items} loading={s.isLoading} error={s.error ? errorMessage(s.error) : null} rowKey={(r) => r.studentId} empty={<EmptyState icon={GraduationCap} title="No assigned students yet" description="Students appear once they have quizzes assigned." />} />
        )}
      </section>
      {active.isFetching && !active.isLoading && <p className="mt-2 text-[12.5px] text-ink-muted">Refreshing…</p>}
    </>
  );
}

/* --------------------------------- Settings -------------------------------- */

interface InstSettings { name: string; code: string; contactEmail?: string; phone?: string; address?: string; dailyGenerationQuota: number; generationsLast24h: number; timezone: string; gamificationEnabled: boolean }

const TIMEZONES: string[] = (() => {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  } catch {
    return [];
  }
})();

/** SOLZEN XP switch and the time zone that defines a "day" for streaks and the Problem of the Day. */
function GamificationSettingsCard({ data }: { data: InstSettings }) {
  const qc = useQueryClient();
  const [timezone, setTimezone] = useState(data.timezone);
  const save = useMutation({
    mutationFn: (body: { gamificationEnabled?: boolean; timezone?: string }) => api.patch('/institution/settings/gamification', body),
    onSuccess: () => {
      toast.success('Gamification settings saved');
      qc.invalidateQueries({ queryKey: ['institution', 'settings'] });
      qc.invalidateQueries({ queryKey: ['auth', 'me'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const options = TIMEZONES.includes(data.timezone) ? TIMEZONES : [data.timezone, ...TIMEZONES];
  return (
    <Card title="Gamification (SOLZEN XP)" description="XP, levels, streaks, badges, weekly missions and the Problem of the Day. XP rewards effort and never changes grades or reports.">
      <div className="space-y-4">
        <Checkbox
          label="Enable gamification for students"
          description="When off, no XP or badges are awarded and students and teachers don’t see them."
          checked={data.gamificationEnabled}
          disabled={save.isPending}
          onChange={(e) => save.mutate({ gamificationEnabled: e.target.checked })}
        />
        <div className="flex flex-wrap items-end gap-2">
          {options.length > 1 ? (
            <Select label="Time zone" hint="Defines the day for streaks, the daily XP limit and the Problem of the Day." value={timezone} onChange={(e) => setTimezone(e.target.value)} className="min-w-[240px] flex-1">
              {options.map((tz) => <option key={tz} value={tz}>{tz.replace(/_/g, ' ')}</option>)}
            </Select>
          ) : (
            <Input label="Time zone" hint="IANA name, e.g. Asia/Kolkata" value={timezone} onChange={(e) => setTimezone(e.target.value)} className="min-w-[240px] flex-1" />
          )}
          <Button variant="secondary" disabled={timezone === data.timezone} loading={save.isPending} onClick={() => save.mutate({ timezone })}>Save time zone</Button>
        </div>
      </div>
    </Card>
  );
}
const settingsSchema = z.object({ name: z.string().trim().min(2).max(120), contactEmail: z.string().trim().email('Enter a valid email').or(z.literal('')), phone: z.string().trim().max(30), address: z.string().trim().max(300) });

export function InstitutionSettingsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['institution', 'settings'], queryFn: () => api.get<InstSettings>('/institution/settings') });
  const form = useForm<z.infer<typeof settingsSchema>>({ resolver: zodResolver(settingsSchema) });
  useEffect(() => {
    if (q.data) form.reset({ name: q.data.name, contactEmail: q.data.contactEmail ?? '', phone: q.data.phone ?? '', address: q.data.address ?? '' });
  }, [q.data, form]);
  const save = useMutation({
    mutationFn: (v: z.infer<typeof settingsSchema>) => api.patch('/institution/settings', v),
    onSuccess: () => { toast.success('Settings saved'); qc.invalidateQueries({ queryKey: ['institution'] }); qc.invalidateQueries({ queryKey: ['auth', 'me'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const e = form.formState.errors;
  return (
    <>
      <PageHeader title="Settings" description="Your institution’s profile. Account status and AI quotas are managed by the platform administrator." />
      {q.error ? <ErrorState message={errorMessage(q.error)} /> : (
        <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
          <Card title="Institution profile">
            {q.isLoading ? <Skeleton className="h-48" /> : (
              <form className="grid gap-4 sm:grid-cols-2" onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
                <Input label="Name" className="sm:col-span-2" error={e.name?.message} {...form.register('name')} />
                <Input label="Contact email" type="email" error={e.contactEmail?.message} {...form.register('contactEmail')} />
                <Input label="Phone" error={e.phone?.message} {...form.register('phone')} />
                <Textarea label="Address" className="sm:col-span-2" error={e.address?.message} {...form.register('address')} />
                <div className="sm:col-span-2"><Button type="submit" loading={save.isPending}>Save changes</Button></div>
              </form>
            )}
          </Card>
          <Card title="Plan & usage">
            {q.data && (
              <dl className="space-y-3 text-[14px]">
                <div className="flex justify-between"><dt className="text-ink-muted">Institution code</dt><dd className="font-medium">{q.data.code}</dd></div>
                <div className="flex justify-between"><dt className="text-ink-muted">AI generations (24h)</dt><dd className="font-medium tabular-nums">{q.data.generationsLast24h} / {q.data.dailyGenerationQuota}</dd></div>
              </dl>
            )}
            <div className="mt-4"><Notice tone="forest">Repeated identical quiz requests reuse cached questions and don’t count toward expensive AI usage.</Notice></div>
          </Card>
          {q.data && <div className="lg:col-span-2"><GamificationSettingsCard key={`${q.data.timezone}:${q.data.gamificationEnabled}`} data={q.data} /></div>}
        </div>
      )}
    </>
  );
}
