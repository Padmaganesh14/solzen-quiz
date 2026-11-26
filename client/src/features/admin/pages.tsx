import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { z } from 'zod';
import { Activity, Bot, Building2, CircleDollarSign, ClipboardList, Database, GraduationCap, History, KeyRound, Plus, Users, Zap } from 'lucide-react';
import { createInstitutionSchema, createMemberSchema, type CreateInstitutionInput } from '@portal/shared';
import { ChartCard } from '@/components/charts';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  CredentialLinkModal,
  DataTable,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  Notice,
  PageHeader,
  Pagination,
  PasswordInput,
  SearchInput,
  Select,
  Skeleton,
  StatCard,
  StatusBadge,
  Textarea,
  Toolbar,
  type Column,
  type CredentialResult,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatDate, formatDateTime, formatRelative, num, pct, usd } from '@/lib/format';
import { useListState, type Paged } from '@/lib/hooks';

interface AiSummary { requests: number; hits: number; misses: number; failed: number; cost: number; inputTokens: number; outputTokens: number; hitRate: number | null }
interface DailyRow { date: string; hits: number; misses: number; cost: number }
interface ActivityItem { id: string; summary: string; actorName?: string; actorRole?: string; createdAt: string }

const shortDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/* -------------------------------- Overview -------------------------------- */

export function AdminDashboard() {
  const q = useQuery({
    queryKey: ['admin', 'analytics'],
    queryFn: () => api.get<{ counts: Record<string, number>; ai: AiSummary; daily: DailyRow[]; activity: ActivityItem[] }>('/admin/analytics'),
  });
  const d = q.data;
  return (
    <>
      <PageHeader eyebrow="Platform" title="Overview" description="Usage across every institution. Costs are estimates based on the model prices in Settings." />
      {q.error ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="Institutions" value={d?.counts.institutions} hint={d && `${d.counts.activeInstitutions} active`} icon={Building2} loading={q.isLoading} />
            <StatCard label="Active teachers" value={num(d?.counts.teachers)} icon={Users} loading={q.isLoading} />
            <StatCard label="Active students" value={num(d?.counts.students)} icon={GraduationCap} loading={q.isLoading} />
            <StatCard label="Quiz attempts" value={num(d?.counts.attempts)} icon={ClipboardList} loading={q.isLoading} />
            <StatCard label="Quizzes generated" value={num(d?.counts.quizzesGenerated)} icon={Zap} loading={q.isLoading} tone="gold" />
            <StatCard label="AI generation requests" value={num(d?.ai.requests)} hint={d && `${d.ai.failed} failed`} icon={Bot} loading={q.isLoading} tone="gold" />
            <StatCard label="Cache hit rate" value={pct(d?.ai.hitRate)} hint={d && `${num(d.ai.hits)} reused sets`} icon={Database} loading={q.isLoading} tone="gold" />
            <StatCard label="Estimated AI spend" value={usd(d?.ai.cost)} hint="Estimate" icon={CircleDollarSign} loading={q.isLoading} tone="gold" />
          </div>
          <div className="grid gap-6 lg:grid-cols-[1.5fr_1fr]">
            {q.isLoading ? (
              <Skeleton className="h-80" />
            ) : (
              <ChartCard title="Generation requests, last 14 days" description="Requests served from the cache vs. new AI generations" kind="bar" data={d?.daily ?? []} xKey="date" formatX={shortDate} series={[{ key: 'hits', label: 'Cache hits' }, { key: 'misses', label: 'AI generations' }]} emptyText="No generation requests yet" />
            )}
            <Card title="Recent system activity">
              {q.isLoading ? <Skeleton className="h-48" /> : d?.activity.length ? (
                <ul className="space-y-3">
                  {d.activity.map((a) => (
                    <li key={a.id} className="text-[13.5px]">
                      <p>{a.summary}</p>
                      <p className="text-[12px] text-ink-muted">{a.actorName ?? 'System'} · {formatRelative(a.createdAt)}</p>
                    </li>
                  ))}
                </ul>
              ) : <EmptyState icon={Activity} title="No activity yet" />}
            </Card>
          </div>
        </div>
      )}
    </>
  );
}

/* ------------------------------ Institutions ------------------------------ */

interface InstitutionRow { id: string; name: string; code: string; status: string; contactEmail?: string; students: number; teachers: number; createdAt: string; dailyGenerationQuota: number }

function CreateInstitutionModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (r: CredentialResult) => void }) {
  const qc = useQueryClient();
  const form = useForm<z.input<typeof createInstitutionSchema>, unknown, CreateInstitutionInput>({ resolver: zodResolver(createInstitutionSchema), defaultValues: { credentialMode: 'invite' } });
  useEffect(() => { if (open) form.reset({ name: '', code: '', contactEmail: '', adminFullName: '', adminUsername: '', adminEmail: '', credentialMode: 'invite' }); }, [open, form]);
  const mode = form.watch('credentialMode');
  const save = useMutation({
    mutationFn: (v: CreateInstitutionInput) => api.post<CredentialResult & { id: string }>('/admin/institutions', v),
    onSuccess: (r) => { toast.success('Institution created'); qc.invalidateQueries({ queryKey: ['admin'] }); onClose(); if (r.inviteUrl) onCreated(r); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const e = form.formState.errors;
  return (
    <Modal open={open} onClose={onClose} size="lg" title="New institution" description="Creates the institution and its first administrator account." footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} onClick={form.handleSubmit((v) => save.mutate(v))}>Create institution</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Input label="Institution name" required error={e.name?.message} {...form.register('name')} />
        <Input label="Code" required hint="Short unique id, e.g. greenfield" error={e.code?.message} {...form.register('code')} />
        <Input label="Contact email" type="email" className="sm:col-span-2" error={e.contactEmail?.message} {...form.register('contactEmail')} />
        <p className="eyebrow sm:col-span-2 mt-2">Institution administrator</p>
        <Input label="Full name" required error={e.adminFullName?.message} {...form.register('adminFullName')} />
        <Input label="Username" required autoCapitalize="none" error={e.adminUsername?.message} {...form.register('adminUsername')} />
        <Input label="Email" type="email" className="sm:col-span-2" hint="Needed for emailed invitations and Google sign-in" error={e.adminEmail?.message} {...form.register('adminEmail')} />
        <Select label="Sign-in setup" className="sm:col-span-2" {...form.register('credentialMode')}>
          <option value="invite">Invitation link</option>
          <option value="password">Temporary password</option>
        </Select>
        {mode === 'password' && <PasswordInput label="Temporary password" className="sm:col-span-2" autoComplete="new-password" error={e.initialPassword?.message} {...form.register('initialPassword')} />}
      </div>
    </Modal>
  );
}

interface InstitutionDetail {
  institution: { id: string; name: string; code: string; status: string; contactEmail?: string; dailyGenerationQuota: number; createdAt: string };
  stats: Record<string, number>;
  admins: Array<{ id: string; fullName: string; username: string; status: string }>;
  ai: AiSummary;
  activity: ActivityItem[];
}

function InstitutionDetailModal({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin', 'institution', id], queryFn: () => api.get<InstitutionDetail>(`/admin/institutions/${id}`), enabled: Boolean(id) });
  const [quota, setQuota] = useState('');
  const [adminOpen, setAdminOpen] = useState(false);
  const [credential, setCredential] = useState<CredentialResult | null>(null);
  useEffect(() => { if (q.data) setQuota(String(q.data.institution.dailyGenerationQuota)); }, [q.data]);
  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch(`/admin/institutions/${id}`, body),
    onSuccess: () => { toast.success('Institution updated'); qc.invalidateQueries({ queryKey: ['admin'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const adminForm = useForm<z.input<typeof createMemberSchema>, unknown, z.output<typeof createMemberSchema>>({ resolver: zodResolver(createMemberSchema), defaultValues: { credentialMode: 'invite', classIds: [], subjectIds: [] } });
  const addAdmin = useMutation({
    mutationFn: (v: z.output<typeof createMemberSchema>) => api.post<CredentialResult>(`/admin/institutions/${id}/admins`, v),
    onSuccess: (r) => { toast.success('Administrator added'); qc.invalidateQueries({ queryKey: ['admin', 'institution', id] }); setAdminOpen(false); adminForm.reset(); if (r.inviteUrl) setCredential(r); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const d = q.data;
  return (
    <>
      <Modal open={Boolean(id)} onClose={onClose} size="xl" title={d?.institution.name ?? 'Institution'} description={d ? `Code ${d.institution.code} · created ${formatDate(d.institution.createdAt)}` : undefined}>
        {q.isLoading ? <Skeleton className="h-64" /> : q.error ? <Notice tone="danger">{errorMessage(q.error)}</Notice> : d && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center gap-3">
              <StatusBadge status={d.institution.status} />
              <Button size="sm" variant={d.institution.status === 'active' ? 'danger' : 'primary'} loading={patch.isPending} onClick={() => patch.mutate({ status: d.institution.status === 'active' ? 'suspended' : 'active' })}>
                {d.institution.status === 'active' ? 'Suspend institution' : 'Reactivate institution'}
              </Button>
            </div>
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
              {Object.entries(d.stats).map(([k, v]) => (
                <div key={k} className="rounded-lg bg-ivory p-3 text-center"><p className="text-[20px] font-semibold tabular-nums">{num(v)}</p><p className="text-[12px] capitalize text-ink-muted">{k}</p></div>
              ))}
            </div>
            <div className="grid gap-5 lg:grid-cols-2">
              <div>
                <p className="eyebrow mb-2">AI usage</p>
                <dl className="space-y-1.5 text-[14px]">
                  <div className="flex justify-between"><dt className="text-ink-muted">Requests</dt><dd className="tabular-nums">{num(d.ai.requests)}</dd></div>
                  <div className="flex justify-between"><dt className="text-ink-muted">Cache hit rate</dt><dd className="tabular-nums">{pct(d.ai.hitRate)}</dd></div>
                  <div className="flex justify-between"><dt className="text-ink-muted">Estimated spend</dt><dd className="tabular-nums">{usd(d.ai.cost)}</dd></div>
                </dl>
                <div className="mt-4 flex items-end gap-2">
                  <Input label="Daily generation quota" type="number" min={0} value={quota} onChange={(e) => setQuota(e.target.value)} className="w-44" />
                  <Button variant="secondary" onClick={() => patch.mutate({ dailyGenerationQuota: Number(quota) })} disabled={quota === String(d.institution.dailyGenerationQuota) || quota === ''}>Save</Button>
                </div>
              </div>
              <div>
                <div className="mb-2 flex items-center justify-between"><p className="eyebrow">Administrators</p><Button size="sm" variant="ghost" icon={Plus} onClick={() => setAdminOpen(true)}>Add</Button></div>
                <ul className="divide-y divide-line text-[14px]">
                  {d.admins.map((a) => <li key={a.id} className="flex items-center justify-between py-2"><span>{a.fullName} <span className="text-ink-muted">({a.username})</span></span><StatusBadge status={a.status} /></li>)}
                </ul>
              </div>
            </div>
            <div>
              <p className="eyebrow mb-2">Recent activity</p>
              {d.activity.length ? <ul className="space-y-1.5 text-[13.5px]">{d.activity.map((a) => <li key={a.id} className="flex justify-between gap-3"><span>{a.summary}</span><span className="shrink-0 text-ink-muted">{formatRelative(a.createdAt)}</span></li>)}</ul> : <p className="text-[14px] text-ink-muted">No activity yet</p>}
            </div>
          </div>
        )}
      </Modal>
      <Modal open={adminOpen} onClose={() => setAdminOpen(false)} title="Add institution administrator" footer={<><Button variant="secondary" onClick={() => setAdminOpen(false)}>Cancel</Button><Button loading={addAdmin.isPending} onClick={adminForm.handleSubmit((v) => addAdmin.mutate(v))}>Create</Button></>}>
        <div className="space-y-4">
          <Input label="Full name" error={adminForm.formState.errors.fullName?.message} {...adminForm.register('fullName')} />
          <Input label="Username" error={adminForm.formState.errors.username?.message} {...adminForm.register('username')} />
          <Input label="Email" type="email" error={adminForm.formState.errors.email?.message} {...adminForm.register('email')} />
          <p className="text-[13px] text-ink-muted">An invitation link will be generated for the new administrator.</p>
        </div>
      </Modal>
      <CredentialLinkModal result={credential} onClose={() => setCredential(null)} />
    </>
  );
}

export function InstitutionsPage() {
  const list = useListState({ status: '' });
  const [createOpen, setCreateOpen] = useState(false);
  const [credential, setCredential] = useState<CredentialResult | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['admin', 'institutions', list.query], queryFn: () => api.get<Paged<InstitutionRow>>('/admin/institutions', list.query), placeholderData: keepPreviousData });
  const columns: Column<InstitutionRow>[] = [
    { key: 'n', header: 'Institution', cell: (i) => <div><p className="font-medium">{i.name}</p><p className="text-[12.5px] text-ink-muted">{i.code}{i.contactEmail ? ` · ${i.contactEmail}` : ''}</p></div> },
    { key: 's', header: 'Students', cell: (i) => <span className="tabular-nums">{num(i.students)}</span> },
    { key: 't', header: 'Teachers', cell: (i) => <span className="tabular-nums">{num(i.teachers)}</span> },
    { key: 'c', header: 'Created', hideOnMobile: true, cell: (i) => formatDate(i.createdAt) },
    { key: 'st', header: 'Status', cell: (i) => <StatusBadge status={i.status} /> },
  ];
  return (
    <>
      <PageHeader title="Institutions" description="Onboard tuition centres and manage their status and AI quotas." actions={<Button icon={Plus} onClick={() => setCreateOpen(true)}>New institution</Button>} />
      <section className="surface overflow-hidden">
        <Toolbar>
          <SearchInput value={list.search} onChange={list.setSearch} placeholder="Search by name or code" className="sm:w-80" />
          <Select aria-label="Status" value={list.filters.status} onChange={(e) => list.setFilter('status', e.target.value)} className="sm:w-40"><option value="">Any status</option><option value="active">Active</option><option value="suspended">Suspended</option></Select>
        </Toolbar>
        <DataTable columns={columns} rows={q.data?.items} loading={q.isLoading} error={q.error ? errorMessage(q.error) : null} rowKey={(i) => i.id} onRowClick={(i) => setDetail(i.id)} empty={<EmptyState icon={Building2} title="No institutions" />} />
        {q.data && <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={list.setPage} />}
      </section>
      <CreateInstitutionModal open={createOpen} onClose={() => setCreateOpen(false)} onCreated={setCredential} />
      <CredentialLinkModal result={credential} onClose={() => setCredential(null)} />
      <InstitutionDetailModal id={detail} onClose={() => setDetail(null)} />
    </>
  );
}

/* ---------------------------------- Users --------------------------------- */

interface UserRow { id: string; fullName: string; username: string; email?: string; role: string; status: string; institutionName?: string; lastLoginAt?: string }

function UserAuditModal({ user, onClose }: { user: UserRow | null; onClose: () => void }) {
  const q = useQuery({ queryKey: ['admin', 'user-audit', user?.id], queryFn: () => api.get<{ items: Array<{ id: string; action: string; summary?: string; actorName?: string; createdAt: string; ip?: string }> }>(`/admin/users/${user!.id}/audit`), enabled: Boolean(user) });
  return (
    <Modal open={Boolean(user)} onClose={onClose} size="lg" title={`Audit history · ${user?.fullName ?? ''}`}>
      {q.isLoading ? <Skeleton className="h-40" /> : q.data?.items.length ? (
        <ul className="divide-y divide-line">{q.data.items.map((l) => <li key={l.id} className="py-2.5 text-[13.5px]"><p>{l.summary ?? l.action}</p><p className="text-[12px] text-ink-muted">{l.actorName ?? 'System'} · {formatDateTime(l.createdAt)}{l.ip ? ` · ${l.ip}` : ''}</p></li>)}</ul>
      ) : <EmptyState icon={History} title="No recorded events" />}
    </Modal>
  );
}

export function UsersPage() {
  const qc = useQueryClient();
  const list = useListState({ role: '', status: '', institutionId: '' });
  const insts = useQuery({ queryKey: ['admin', 'institutions', 'all'], queryFn: () => api.get<Paged<InstitutionRow>>('/admin/institutions', { pageSize: 100 }) });
  const q = useQuery({ queryKey: ['admin', 'users', list.query], queryFn: () => api.get<Paged<UserRow>>('/admin/users', list.query), placeholderData: keepPreviousData });
  const [statusTarget, setStatusTarget] = useState<UserRow | null>(null);
  const [credential, setCredential] = useState<CredentialResult | null>(null);
  const [auditUser, setAuditUser] = useState<UserRow | null>(null);
  const status = useMutation({
    mutationFn: (u: UserRow) => api.post(`/admin/users/${u.id}/status`, { status: u.status === 'suspended' ? 'active' : 'suspended' }),
    onSuccess: () => { toast.success('Status updated'); qc.invalidateQueries({ queryKey: ['admin', 'users'] }); setStatusTarget(null); },
    onError: (e) => { toast.error(errorMessage(e)); setStatusTarget(null); },
  });
  const link = useMutation({ mutationFn: (u: UserRow) => api.post<CredentialResult>(`/admin/users/${u.id}/credential-link`), onSuccess: setCredential, onError: (e) => toast.error(errorMessage(e)) });
  const columns: Column<UserRow>[] = [
    { key: 'n', header: 'User', cell: (u) => <div><p className="font-medium">{u.fullName}</p><p className="text-[12.5px] text-ink-muted">{u.username}{u.email ? ` · ${u.email}` : ''}</p></div> },
    { key: 'r', header: 'Role', cell: (u) => <Badge tone={u.role === 'admin' ? 'gold' : 'forest'}>{u.role}</Badge> },
    { key: 'i', header: 'Institution', hideOnMobile: true, cell: (u) => u.institutionName ?? '—' },
    { key: 'l', header: 'Last sign-in', hideOnMobile: true, cell: (u) => (u.lastLoginAt ? formatRelative(u.lastLoginAt) : 'Never') },
    { key: 's', header: 'Status', cell: (u) => <StatusBadge status={u.status} /> },
    {
      key: 'a', header: <span className="sr-only">Actions</span>, className: 'w-0 whitespace-nowrap text-right',
      cell: (u) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" icon={History} aria-label="Audit history" onClick={() => setAuditUser(u)} />
          <Button size="sm" variant="ghost" icon={KeyRound} aria-label="Issue credential link" disabled={u.status === 'suspended'} onClick={() => link.mutate(u)} />
          <Button size="sm" variant="ghost" className={u.status === 'suspended' ? '' : 'text-danger hover:bg-danger-50 hover:text-danger'} onClick={() => setStatusTarget(u)}>{u.status === 'suspended' ? 'Reactivate' : 'Suspend'}</Button>
        </div>
      ),
    },
  ];
  return (
    <>
      <PageHeader title="Users" description="Every account on the platform. Students and teachers are normally managed by their institution." />
      <section className="surface overflow-hidden">
        <Toolbar>
          <SearchInput value={list.search} onChange={list.setSearch} placeholder="Search name, username, email" className="sm:w-72" />
          <Select aria-label="Institution" value={list.filters.institutionId} onChange={(e) => list.setFilter('institutionId', e.target.value)} className="sm:w-52"><option value="">All institutions</option>{insts.data?.items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</Select>
          <Select aria-label="Role" value={list.filters.role} onChange={(e) => list.setFilter('role', e.target.value)} className="sm:w-40"><option value="">Any role</option><option value="student">Student</option><option value="teacher">Teacher</option><option value="institution">Institution</option><option value="admin">Admin</option></Select>
          <Select aria-label="Status" value={list.filters.status} onChange={(e) => list.setFilter('status', e.target.value)} className="sm:w-40"><option value="">Any status</option><option value="active">Active</option><option value="invited">Invited</option><option value="suspended">Suspended</option></Select>
        </Toolbar>
        <DataTable columns={columns} rows={q.data?.items} loading={q.isLoading} error={q.error ? errorMessage(q.error) : null} rowKey={(u) => u.id} empty={<EmptyState icon={Users} title="No users match" />} />
        {q.data && <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={list.setPage} />}
      </section>
      <ConfirmDialog open={Boolean(statusTarget)} onClose={() => setStatusTarget(null)} onConfirm={() => statusTarget && status.mutate(statusTarget)} loading={status.isPending} tone={statusTarget?.status === 'suspended' ? 'primary' : 'danger'} title={statusTarget?.status === 'suspended' ? 'Reactivate account?' : 'Suspend account?'} confirmLabel={statusTarget?.status === 'suspended' ? 'Reactivate' : 'Suspend'} message={`${statusTarget?.fullName} (${statusTarget?.username})`} />
      <CredentialLinkModal result={credential} onClose={() => setCredential(null)} />
      <UserAuditModal user={auditUser} onClose={() => setAuditUser(null)} />
    </>
  );
}

/* -------------------------------- AI usage -------------------------------- */

interface AiUsage {
  summary: AiSummary;
  last30: AiSummary;
  daily: DailyRow[];
  byModel: Array<{ model: string; requests: number; inputTokens: number; outputTokens: number; cost: number }>;
  byInstitution: Array<{ institutionId?: string; name: string; requests: number; hitRate: number | null; cost: number }>;
  failedJobs: Array<{ id: string; institution?: string; teacher?: string; error?: string; correlationId?: string; createdAt: string }>;
  cache: Array<{ id: string; scope: string; status: string; subject?: string; summary?: string; model?: string; promptVersion?: string; hitCount: number; questions: number; updatedAt: string }>;
}

export function AiUsagePage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin', 'ai-usage'], queryFn: () => api.get<AiUsage>('/admin/ai-usage') });
  const [invalidating, setInvalidating] = useState<AiUsage['cache'][number] | null>(null);
  const [reason, setReason] = useState('');
  const inv = useMutation({
    mutationFn: () => api.post(`/admin/ai-cache/${invalidating!.id}/invalidate`, { reason }),
    onSuccess: () => { toast.success('Cache entry invalidated. The next identical request will regenerate.'); setInvalidating(null); setReason(''); qc.invalidateQueries({ queryKey: ['admin', 'ai-usage'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const d = q.data;
  if (q.error) return <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  return (
    <>
      <PageHeader title="AI & cache" description="Generation volume, quiz-cache effectiveness and estimated OpenAI spend. Answer grading never uses AI." />
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard label="Requests (30 days)" value={num(d?.last30.requests)} icon={Bot} loading={q.isLoading} />
          <StatCard label="Cache hit rate (30 days)" value={pct(d?.last30.hitRate)} icon={Database} loading={q.isLoading} tone="gold" />
          <StatCard label="Tokens in / out (all time)" value={d ? `${num(d.summary.inputTokens)} / ${num(d.summary.outputTokens)}` : ''} icon={Activity} loading={q.isLoading} />
          <StatCard label="Estimated spend (all time)" value={usd(d?.summary.cost)} hint="Based on configured prices" icon={CircleDollarSign} loading={q.isLoading} tone="gold" />
        </div>
        {d && <ChartCard title="Daily requests, last 30 days" kind="bar" data={d.daily} xKey="date" formatX={shortDate} series={[{ key: 'hits', label: 'Cache hits' }, { key: 'misses', label: 'AI generations' }]} emptyText="No requests yet" />}
        <div className="grid gap-6 lg:grid-cols-2">
          <Card title="By model">
            {d?.byModel.length ? <table className="w-full"><thead><tr><th className="table-head">Model</th><th className="table-head text-right">Calls</th><th className="table-head text-right">Tokens</th><th className="table-head text-right">Est. cost</th></tr></thead><tbody>{d.byModel.map((m) => <tr key={m.model}><td className="table-cell">{m.model}</td><td className="table-cell text-right tabular-nums">{num(m.requests)}</td><td className="table-cell text-right tabular-nums">{num(m.inputTokens + m.outputTokens)}</td><td className="table-cell text-right tabular-nums">{usd(m.cost)}</td></tr>)}</tbody></table> : <EmptyState title="No AI calls yet" />}
          </Card>
          <Card title="By institution">
            {d?.byInstitution.length ? <table className="w-full"><thead><tr><th className="table-head">Institution</th><th className="table-head text-right">Requests</th><th className="table-head text-right">Hit rate</th><th className="table-head text-right">Est. cost</th></tr></thead><tbody>{d.byInstitution.map((m) => <tr key={m.institutionId ?? m.name}><td className="table-cell">{m.name}</td><td className="table-cell text-right tabular-nums">{num(m.requests)}</td><td className="table-cell text-right tabular-nums">{pct(m.hitRate)}</td><td className="table-cell text-right tabular-nums">{usd(m.cost)}</td></tr>)}</tbody></table> : <EmptyState title="No usage yet" />}
          </Card>
        </div>
        <Card title="Failed generation requests">
          {d?.failedJobs.length ? <ul className="divide-y divide-line">{d.failedJobs.map((j) => <li key={j.id} className="py-2.5 text-[13.5px]"><p className="text-danger">{j.error ?? 'Unknown error'}</p><p className="text-[12px] text-ink-muted">{j.institution} · {j.teacher} · {formatDateTime(j.createdAt)} · ref {j.correlationId}</p></li>)}</ul> : <EmptyState title="No failures" />}
        </Card>
        <section className="surface overflow-hidden">
          <header className="border-b border-line px-5 py-4"><h2 className="text-[15px] font-semibold">Cached question sets</h2><p className="text-[13px] text-ink-muted">Invalidate a set if its questions are low quality; the next identical request regenerates it.</p></header>
          <DataTable
            rows={d?.cache}
            loading={q.isLoading}
            rowKey={(c) => c.id}
            empty={<EmptyState title="Cache is empty" />}
            columns={[
              { key: 's', header: 'Request', cell: (c) => <div><p className="font-medium">{c.summary ?? '—'}</p><p className="text-[12.5px] text-ink-muted">{c.subject} · {c.questions} questions · {c.model} · prompt {c.promptVersion}</p></div> },
              { key: 'scope', header: 'Scope', hideOnMobile: true, cell: (c) => <Badge tone={c.scope === 'global' ? 'gold' : 'neutral'}>{c.scope}</Badge> },
              { key: 'h', header: 'Reuses', cell: (c) => <span className="tabular-nums">{c.hitCount}</span> },
              { key: 'st', header: 'Status', cell: (c) => <StatusBadge status={c.status} /> },
              { key: 'a', header: <span className="sr-only">Actions</span>, className: 'w-0 text-right', cell: (c) => c.status === 'ready' ? <Button size="sm" variant="ghost" onClick={() => setInvalidating(c)}>Invalidate</Button> : null },
            ]}
          />
        </section>
      </div>
      <Modal open={Boolean(invalidating)} onClose={() => setInvalidating(null)} title="Invalidate cached set" footer={<><Button variant="secondary" onClick={() => setInvalidating(null)}>Cancel</Button><Button variant="danger" loading={inv.isPending} disabled={reason.trim().length < 3} onClick={() => inv.mutate()}>Invalidate</Button></>}>
        <Textarea label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Several questions had ambiguous options" />
        <p className="mt-2 text-[13px] text-ink-muted">Quizzes already created from this set keep their questions.</p>
      </Modal>
    </>
  );
}

/* -------------------------------- Audit logs ------------------------------- */

interface AuditRow { id: string; action: string; summary?: string; actorName?: string; actorRole?: string; institution?: string; ip?: string; requestId?: string; createdAt: string }

export function AuditLogsPage() {
  const list = useListState({ action: '', institutionId: '' });
  const insts = useQuery({ queryKey: ['admin', 'institutions', 'all'], queryFn: () => api.get<Paged<InstitutionRow>>('/admin/institutions', { pageSize: 100 }) });
  const q = useQuery({ queryKey: ['admin', 'audit', list.query], queryFn: () => api.get<Paged<AuditRow>>('/admin/audit-logs', { ...list.query, pageSize: 25 }), placeholderData: keepPreviousData });
  return (
    <>
      <PageHeader title="Audit logs" description="Administrative and security-relevant actions across the platform." />
      <section className="surface overflow-hidden">
        <Toolbar>
          <SearchInput value={list.search} onChange={list.setSearch} placeholder="Search summary or actor" className="sm:w-72" />
          <Select aria-label="Category" value={list.filters.action} onChange={(e) => list.setFilter('action', e.target.value)} className="sm:w-48">
            <option value="">All actions</option>
            {['auth', 'institution', 'user', 'student', 'teacher', 'class', 'subject', 'quiz', 'ai', 'platform', 'report'].map((a) => <option key={a} value={a}>{a}</option>)}
          </Select>
          <Select aria-label="Institution" value={list.filters.institutionId} onChange={(e) => list.setFilter('institutionId', e.target.value)} className="sm:w-52"><option value="">All institutions</option>{insts.data?.items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</Select>
        </Toolbar>
        <DataTable
          rows={q.data?.items}
          loading={q.isLoading}
          error={q.error ? errorMessage(q.error) : null}
          rowKey={(r) => r.id}
          empty={<EmptyState icon={History} title="No matching events" />}
          columns={[
            { key: 't', header: 'When', className: 'whitespace-nowrap', cell: (r) => <span className="text-ink-soft">{formatDateTime(r.createdAt)}</span> },
            { key: 's', header: 'Event', cell: (r) => <div><p>{r.summary ?? r.action}</p><p className="font-mono text-[11.5px] text-ink-muted">{r.action}</p></div> },
            { key: 'a', header: 'Actor', hideOnMobile: true, cell: (r) => <span>{r.actorName ?? 'System'}{r.actorRole && <span className="text-ink-muted"> · {r.actorRole}</span>}</span> },
            { key: 'i', header: 'Institution', hideOnMobile: true, cell: (r) => r.institution ?? '—' },
            { key: 'ip', header: 'IP', hideOnMobile: true, cell: (r) => <span className="font-mono text-[12px] text-ink-muted">{r.ip ?? '—'}</span> },
          ]}
        />
        {q.data && <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={list.setPage} />}
      </section>
    </>
  );
}

/* --------------------------------- Settings -------------------------------- */

interface PlatformSettings { modelPrices: Record<string, { input: number; output: number }>; defaultDailyGenerationQuota: number; teacherHourlyGenerationLimit: number; globalCacheEnabled: boolean; cacheTtlDays: number; cacheVersion: number }

export function AdminSettingsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api.get<PlatformSettings>('/admin/settings') });
  const [draft, setDraft] = useState<PlatformSettings | null>(null);
  const [newModel, setNewModel] = useState('');
  const [bumpConfirm, setBumpConfirm] = useState(false);
  useEffect(() => { if (q.data) setDraft(structuredClone(q.data)); }, [q.data]);
  const save = useMutation({
    mutationFn: (v: Partial<PlatformSettings>) => api.put<PlatformSettings>('/admin/settings', v),
    onSuccess: (v) => { toast.success('Settings saved'); qc.setQueryData(['admin', 'settings'], v); setBumpConfirm(false); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (q.error) return <ErrorState message={errorMessage(q.error)} />;
  if (!draft) return <Skeleton className="h-96" />;
  const set = <K extends keyof PlatformSettings>(k: K, v: PlatformSettings[K]) => setDraft({ ...draft, [k]: v });
  return (
    <>
      <PageHeader title="Platform settings" description="Quotas, caching and the model prices used for cost estimates." actions={<Button loading={save.isPending} onClick={() => { const { cacheVersion: _cv, ...rest } = draft; save.mutate(rest); }}>Save changes</Button>} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Quotas & rate limits">
          <div className="space-y-4">
            <Input label="Default daily generation quota (new institutions)" type="number" min={0} value={draft.defaultDailyGenerationQuota} onChange={(e) => set('defaultDailyGenerationQuota', Number(e.target.value))} />
            <Input label="Generation requests per teacher per hour" type="number" min={1} value={draft.teacherHourlyGenerationLimit} onChange={(e) => set('teacherHourlyGenerationLimit', Number(e.target.value))} />
          </div>
        </Card>
        <Card title="Quiz cache">
          <div className="space-y-4">
            <Checkbox label="Share topic-only question sets across institutions" description="Only requests without uploaded material or custom instructions are shared. Private material is always scoped to its institution." checked={draft.globalCacheEnabled} onChange={(e) => set('globalCacheEnabled', e.target.checked)} />
            <Input label="Cache expiry (days, 0 = never)" type="number" min={0} value={draft.cacheTtlDays} onChange={(e) => set('cacheTtlDays', Number(e.target.value))} />
            <div className="flex items-center justify-between gap-3 rounded-lg bg-ivory p-3">
              <div><p className="text-[14px] font-medium">Cache version {draft.cacheVersion}</p><p className="text-[12.5px] text-ink-muted">Bumping the version makes every existing cache key stale.</p></div>
              <Button variant="secondary" size="sm" onClick={() => setBumpConfirm(true)}>Invalidate all</Button>
            </div>
          </div>
        </Card>
        <Card title="Model prices (USD per 1M tokens)" description="Used only to estimate spend. Check your provider’s current pricing." className="lg:col-span-2">
          <table className="w-full">
            <thead><tr><th className="table-head">Model</th><th className="table-head">Input</th><th className="table-head">Output</th><th className="table-head" /></tr></thead>
            <tbody>
              {Object.entries(draft.modelPrices).map(([model, p]) => (
                <tr key={model}>
                  <td className="table-cell font-mono text-[13px]">{model}</td>
                  <td className="table-cell"><input aria-label={`${model} input price`} type="number" step="0.01" min={0} className="input w-28" value={p.input} onChange={(e) => set('modelPrices', { ...draft.modelPrices, [model]: { ...p, input: Number(e.target.value) } })} /></td>
                  <td className="table-cell"><input aria-label={`${model} output price`} type="number" step="0.01" min={0} className="input w-28" value={p.output} onChange={(e) => set('modelPrices', { ...draft.modelPrices, [model]: { ...p, output: Number(e.target.value) } })} /></td>
                  <td className="table-cell text-right"><Button size="sm" variant="ghost" onClick={() => { const next = { ...draft.modelPrices }; delete next[model]; set('modelPrices', next); }}>Remove</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-4 flex gap-2">
            <input className="input max-w-xs" placeholder="Model name, e.g. gpt-4.1-mini" value={newModel} onChange={(e) => setNewModel(e.target.value)} aria-label="New model name" />
            <Button variant="secondary" icon={Plus} disabled={!newModel.trim() || newModel.trim() in draft.modelPrices} onClick={() => { set('modelPrices', { ...draft.modelPrices, [newModel.trim()]: { input: 0, output: 0 } }); setNewModel(''); }}>Add model</Button>
          </div>
        </Card>
      </div>
      <ConfirmDialog open={bumpConfirm} onClose={() => setBumpConfirm(false)} onConfirm={() => save.mutate({ cacheVersion: draft.cacheVersion + 1 })} loading={save.isPending} tone="danger" title="Invalidate the entire quiz cache?" confirmLabel="Invalidate all" message="All future generation requests will call the AI model again until the cache warms up. Existing quizzes are not affected." />
    </>
  );
}
