import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import type { z } from 'zod';
import { GraduationCap, KeyRound, LineChart, Pencil, Plus, Upload, Users } from 'lucide-react';
import { createMemberSchema, updateMemberSchema, type CreateMemberInput } from '@portal/shared';
import {
  Button,
  ConfirmDialog,
  CredentialLinkModal,
  DataTable,
  EmptyState,
  Input,
  Modal,
  MultiSelect,
  Notice,
  PageHeader,
  Pagination,
  PasswordInput,
  SearchInput,
  Select,
  StatusBadge,
  Toolbar,
  type Column,
  type CredentialResult,
} from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { formatDate, formatRelative } from '@/lib/format';
import { useInstitutionLookups, useListState, type Paged } from '@/lib/hooks';
import { ProgressView, type Progress } from '@/features/common/ProgressView';
import { ImportStudentsModal } from './ImportStudentsModal';

export interface Member {
  id: string;
  fullName: string;
  username: string;
  email?: string;
  status: string;
  classIds: string[];
  classNames: string[];
  subjectIds: string[];
  lastLoginAt?: string;
}

type Kind = 'students' | 'teachers';
const LABEL = { students: 'student', teachers: 'teacher' } as const;

function MemberFormModal({ kind, member, open, onClose, onCreated }: { kind: Kind; member: Member | null; open: boolean; onClose: () => void; onCreated: (r: CredentialResult, name: string) => void }) {
  const qc = useQueryClient();
  const lookups = useInstitutionLookups();
  const editing = Boolean(member);
  const [serverError, setServerError] = useState<string | null>(null);
  const form = useForm<z.input<typeof createMemberSchema>, unknown, CreateMemberInput>({ resolver: zodResolver(editing ? (updateMemberSchema as never) : createMemberSchema) });
  const mode = form.watch('credentialMode');

  useEffect(() => {
    if (!open) return;
    setServerError(null);
    form.reset(
      member
        ? { fullName: member.fullName, username: member.username, email: member.email ?? '', classIds: member.classIds, subjectIds: member.subjectIds, credentialMode: 'invite' }
        : { fullName: '', username: '', email: '', classIds: [], subjectIds: [], credentialMode: 'invite', status: 'active' },
    );
  }, [open, member, form]);

  const save = useMutation({
    mutationFn: (v: CreateMemberInput) =>
      member
        ? api.patch(`/institution/${kind}/${member.id}`, { fullName: v.fullName, email: v.email ?? '', classIds: v.classIds, subjectIds: v.subjectIds })
        : api.post<CredentialResult & { user: { fullName: string } }>(`/institution/${kind}`, v),
    onSuccess: (res, v) => {
      qc.invalidateQueries({ queryKey: ['institution', kind] });
      qc.invalidateQueries({ queryKey: ['institution', 'classes'] });
      toast.success(member ? 'Changes saved' : `${v.fullName} added`);
      onClose();
      const r = res as CredentialResult | undefined;
      if (!member && r?.inviteUrl) onCreated(r, v.fullName);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.fields) err.fields.forEach((f) => form.setError(f.path as never, { message: f.message }));
      setServerError(errorMessage(err));
    },
  });

  const e = form.formState.errors;
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={member ? `Edit ${LABEL[kind]}` : `Add ${LABEL[kind]}`}
      description={member ? member.username : 'The account is created by your institution; there is no self sign-up.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={form.handleSubmit((v) => save.mutate(v))} loading={save.isPending}>{member ? 'Save changes' : `Create ${LABEL[kind]}`}</Button>
        </>
      }
    >
      <form className="grid gap-4 sm:grid-cols-2" onSubmit={(ev) => ev.preventDefault()} noValidate>
        {serverError && <div className="sm:col-span-2"><Notice tone="danger">{serverError}</Notice></div>}
        <Input label="Full name" required error={e.fullName?.message} {...form.register('fullName')} />
        <Input label="Username" required disabled={editing} autoCapitalize="none" hint={editing ? 'Usernames can’t be changed' : 'Lowercase letters, numbers, dots, dashes'} error={e.username?.message} {...form.register('username')} />
        <Input label="Email" type="email" className="sm:col-span-2" hint="Optional. Used for invitations, password resets and Google sign-in." error={e.email?.message} {...form.register('email')} />
        <Controller
          control={form.control}
          name="classIds"
          render={({ field }) => (
            <MultiSelect label={kind === 'students' ? 'Classes (enrollment)' : 'Classes taught'} options={lookups.data?.classes ?? []} value={field.value ?? []} onChange={field.onChange} emptyText="Create classes first" />
          )}
        />
        <Controller
          control={form.control}
          name="subjectIds"
          render={({ field }) => <MultiSelect label="Subjects" options={lookups.data?.subjects ?? []} value={field.value ?? []} onChange={field.onChange} emptyText="Create subjects first" />}
        />
        {!editing && (
          <>
            <Select label="Sign-in setup" className="sm:col-span-2" {...form.register('credentialMode')}>
              <option value="invite">Send an invitation link (user sets their own password)</option>
              <option value="password">Set a temporary password (changed at first sign-in)</option>
            </Select>
            {mode === 'password' && <PasswordInput label="Temporary password" className="sm:col-span-2" autoComplete="new-password" hint="At least 10 characters with a letter and a number." error={e.initialPassword?.message} {...form.register('initialPassword')} />}
          </>
        )}
      </form>
    </Modal>
  );
}

function StudentProgressModal({ member, onClose }: { member: Member | null; onClose: () => void }) {
  const q = useQuery({ queryKey: ['institution', 'progress', member?.id], queryFn: () => api.get<{ progress: Progress }>(`/institution/students/${member!.id}/progress`), enabled: Boolean(member) });
  return (
    <Modal open={Boolean(member)} onClose={onClose} title={member?.fullName ?? ''} description="Learning progress" size="xl">
      {q.isLoading ? <p className="text-ink-muted">Loading…</p> : q.error ? <Notice tone="danger">{errorMessage(q.error)}</Notice> : q.data && <ProgressView progress={q.data.progress} />}
    </Modal>
  );
}

interface TeacherActivity {
  stats: { quizzes: number; published: number; assignments: number };
  classes: Array<{ id: string; name: string }>;
  recentAssignments: Array<{ id: string; title: string; className?: string; dueAt: string; students: number }>;
  activity: Array<{ id: string; summary: string; createdAt: string }>;
}

function TeacherActivityModal({ member, onClose }: { member: Member | null; onClose: () => void }) {
  const q = useQuery({ queryKey: ['institution', 'teacher-activity', member?.id], queryFn: () => api.get<TeacherActivity>(`/institution/teachers/${member!.id}/activity`), enabled: Boolean(member) });
  const d = q.data;
  return (
    <Modal open={Boolean(member)} onClose={onClose} title={member?.fullName ?? ''} description="Teaching activity" size="lg">
      {q.isLoading ? (
        <p className="text-ink-muted">Loading…</p>
      ) : q.error ? (
        <Notice tone="danger">{errorMessage(q.error)}</Notice>
      ) : d ? (
        <div className="space-y-5">
          <div className="grid grid-cols-3 gap-3 text-center">
            {[['Quizzes', d.stats.quizzes], ['Published', d.stats.published], ['Assignments', d.stats.assignments]].map(([l, v]) => (
              <div key={l} className="rounded-lg bg-ivory p-3"><p className="text-[22px] font-semibold tabular-nums">{v}</p><p className="text-[12.5px] text-ink-muted">{l}</p></div>
            ))}
          </div>
          <div><p className="eyebrow mb-2">Classes</p><p className="text-[14px]">{d.classes.map((c) => c.name).join(', ') || 'No classes assigned'}</p></div>
          <div>
            <p className="eyebrow mb-2">Recent assignments</p>
            {d.recentAssignments.length ? (
              <ul className="divide-y divide-line text-[14px]">{d.recentAssignments.map((a) => <li key={a.id} className="flex justify-between gap-3 py-2"><span className="truncate">{a.title} · {a.className}</span><span className="shrink-0 text-ink-muted">due {formatDate(a.dueAt)}</span></li>)}</ul>
            ) : <p className="text-[14px] text-ink-muted">None yet</p>}
          </div>
          <div>
            <p className="eyebrow mb-2">Activity</p>
            {d.activity.length ? <ul className="space-y-1.5 text-[13.5px]">{d.activity.map((a) => <li key={a.id} className="flex justify-between gap-3"><span>{a.summary}</span><span className="shrink-0 text-ink-muted">{formatRelative(a.createdAt)}</span></li>)}</ul> : <p className="text-[14px] text-ink-muted">No recorded activity</p>}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

export function MembersPage({ kind }: { kind: Kind }) {
  const qc = useQueryClient();
  const list = useListState({ status: '', classId: '' });
  const lookups = useInstitutionLookups();
  const [editing, setEditing] = useState<Member | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [statusTarget, setStatusTarget] = useState<Member | null>(null);
  const [credential, setCredential] = useState<{ result: CredentialResult; name: string } | null>(null);
  const [detail, setDetail] = useState<Member | null>(null);

  const q = useQuery({ queryKey: ['institution', kind, list.query], queryFn: () => api.get<Paged<Member>>(`/institution/${kind}`, list.query), placeholderData: keepPreviousData });

  const statusMut = useMutation({
    mutationFn: (m: Member) => api.post(`/institution/${kind}/${m.id}/status`, { status: m.status === 'suspended' ? 'active' : 'suspended' }),
    onSuccess: (_r, m) => {
      toast.success(m.status === 'suspended' ? `${m.fullName} reactivated` : `${m.fullName} suspended`);
      qc.invalidateQueries({ queryKey: ['institution', kind] });
      setStatusTarget(null);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const linkMut = useMutation({
    mutationFn: (m: Member) => api.post<CredentialResult>(`/institution/${kind}/${m.id}/credential-link`),
    onSuccess: (r, m) => setCredential({ result: r, name: m.fullName }),
    onError: (err) => toast.error(errorMessage(err)),
  });

  const columns: Column<Member>[] = [
    {
      key: 'name',
      header: 'Name',
      cell: (m) => (
        <div className="sz-person">
          <span aria-hidden="true">{m.fullName.trim().split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]).join('').toUpperCase()}</span>
          <div className="min-w-0">
            <p className="truncate font-medium">{m.fullName}</p>
            <p className="truncate text-[12.5px] text-ink-muted">{m.username}{m.email ? ` · ${m.email}` : ''}</p>
          </div>
        </div>
      ),
    },
    { key: 'classes', header: kind === 'students' ? 'Classes' : 'Teaches', hideOnMobile: true, cell: (m) => <span className="text-ink-soft">{m.classNames.join(', ') || '—'}</span> },
    { key: 'status', header: 'Status', cell: (m) => <StatusBadge status={m.status} /> },
    { key: 'last', header: 'Last sign-in', hideOnMobile: true, cell: (m) => <span className="text-ink-muted">{m.lastLoginAt ? formatRelative(m.lastLoginAt) : 'Never'}</span> },
    {
      key: 'actions',
      header: <span className="sr-only">Actions</span>,
      className: 'w-0 whitespace-nowrap text-right',
      cell: (m) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" icon={kind === 'students' ? LineChart : Users} onClick={() => setDetail(m)} aria-label={`View ${m.fullName}`}>
            <span className="hidden xl:inline">{kind === 'students' ? 'Progress' : 'Activity'}</span>
          </Button>
          <Button size="sm" variant="ghost" icon={Pencil} onClick={() => { setEditing(m); setFormOpen(true); }} aria-label={`Edit ${m.fullName}`} />
          <Button size="sm" variant="ghost" icon={KeyRound} onClick={() => linkMut.mutate(m)} disabled={m.status === 'suspended'} aria-label={`Issue ${m.status === 'invited' ? 'invitation' : 'reset'} link for ${m.fullName}`} title={m.status === 'invited' ? 'Resend invitation' : 'Reset password'} />
          <Button size="sm" variant={m.status === 'suspended' ? 'secondary' : 'ghost'} onClick={() => setStatusTarget(m)} className={m.status === 'suspended' ? '' : 'text-danger hover:bg-danger-50 hover:text-danger'}>
            {m.status === 'suspended' ? 'Reactivate' : 'Suspend'}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title={kind === 'students' ? 'Students' : 'Teachers'}
        description={kind === 'students' ? 'Create student accounts, enrol them in classes and follow their progress.' : 'Create teacher accounts and assign the classes they teach. Teachers see only students in their classes.'}
        actions={
          <>
            {kind === 'students' && <Button variant="secondary" icon={Upload} onClick={() => setImportOpen(true)}>Import CSV</Button>}
            <Button icon={Plus} onClick={() => { setEditing(null); setFormOpen(true); }}>Add {LABEL[kind]}</Button>
          </>
        }
      />
      <section className="surface overflow-hidden sz-directory">
          <Toolbar>
            <SearchInput value={list.search} onChange={list.setSearch} placeholder={`Search ${kind} by name, username or email`} className="sm:w-80" />
            <Select aria-label="Filter by class" value={list.filters.classId} onChange={(e) => list.setFilter('classId', e.target.value)} className="sm:w-48">
              <option value="">All classes</option>
              {lookups.data?.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
            <Select aria-label="Filter by status" value={list.filters.status} onChange={(e) => list.setFilter('status', e.target.value)} className="sm:w-40">
              <option value="">Any status</option>
              <option value="active">Active</option>
              <option value="invited">Invited</option>
              <option value="suspended">Suspended</option>
            </Select>
          </Toolbar>
          <DataTable
            columns={columns}
            rows={q.data?.items}
            loading={q.isLoading}
            error={q.error ? errorMessage(q.error) : null}
            onRetry={() => q.refetch()}
            rowKey={(m) => m.id}
            empty={<EmptyState icon={GraduationCap} title={list.search || list.filters.status || list.filters.classId ? 'No matches' : `No ${kind} yet`} description={list.search ? 'Try a different search.' : `Add your first ${LABEL[kind]} to get started.`} />}
          />
          {q.data && <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={list.setPage} />}
      </section>

      <MemberFormModal kind={kind} member={editing} open={formOpen} onClose={() => setFormOpen(false)} onCreated={(result, name) => setCredential({ result, name })} />
      {kind === 'students' && <ImportStudentsModal open={importOpen} onClose={() => setImportOpen(false)} />}
      <ConfirmDialog
        open={Boolean(statusTarget)}
        onClose={() => setStatusTarget(null)}
        onConfirm={() => statusTarget && statusMut.mutate(statusTarget)}
        loading={statusMut.isPending}
        tone={statusTarget?.status === 'suspended' ? 'primary' : 'danger'}
        title={statusTarget?.status === 'suspended' ? 'Reactivate account?' : 'Suspend account?'}
        confirmLabel={statusTarget?.status === 'suspended' ? 'Reactivate' : 'Suspend'}
        message={statusTarget?.status === 'suspended' ? `${statusTarget?.fullName} will be able to sign in again.` : `${statusTarget?.fullName} will be signed out immediately and won’t be able to sign in. Their records are kept.`}
      />
      <CredentialLinkModal result={credential?.result ?? null} name={credential?.name} onClose={() => setCredential(null)} />
      {kind === 'students' ? <StudentProgressModal member={detail} onClose={() => setDetail(null)} /> : <TeacherActivityModal member={detail} onClose={() => setDetail(null)} />}
    </>
  );
}
