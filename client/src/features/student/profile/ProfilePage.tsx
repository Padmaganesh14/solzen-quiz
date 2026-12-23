import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AtSign, Building2, CalendarCheck, Clock, GraduationCap, KeyRound, Library, Mail, ShieldCheck, UserRound, type LucideIcon } from 'lucide-react';
import { ErrorState, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime } from '@/lib/format';
import { Panel } from '../dashboard/parts';
import { PhotoEditor } from './PhotoEditor';

interface StudentProfile {
  user: { fullName: string; username: string; email?: string; status?: string; lastLoginAt?: string; createdAt?: string };
  classes: string[];
  subjects: string[];
}

const STATUS: Record<string, string> = { active: 'Active', suspended: 'Suspended', invited: 'Invited' };

function Row({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3.5 py-3.5 first:pt-0 last:pb-0">
      <Icon className="s-teal mt-0.5 h-[18px] w-[18px] shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <dt className="s-muted text-[13px]">{label}</dt>
        <dd className="mt-0.5 break-words text-[15px] font-medium">{children}</dd>
      </div>
    </div>
  );
}

function Tags({ items, empty }: { items: string[]; empty: string }) {
  if (!items.length) return <span className="s-muted font-normal">{empty}</span>;
  return (
    <ul className="mt-1.5 flex flex-wrap gap-2">
      {items.map((x) => <li key={x} className="s-profile-tag">{x}</li>)}
    </ul>
  );
}

/**
 * The institution manages these details, so they are read only and limited to what the API returns.
 * The photo is the one thing students manage themselves.
 */
export function StudentProfilePage() {
  const { user: me } = useAuth();
  const q = useQuery({ queryKey: ['student', 'profile'], queryFn: () => api.get<StudentProfile>('/student/profile') });
  const d = q.data;
  const name = d?.user.fullName ?? me?.fullName ?? '';
  const username = d?.user.username ?? me?.username;
  const status = d?.user.status;

  return (
    <div className="min-w-0 space-y-4 lg:space-y-5">
      <section aria-label="Student" className="s-hero flex flex-col items-center gap-x-8 gap-y-5 px-5 py-7 text-center sm:flex-row sm:px-8 sm:text-left lg:py-9">
        <PhotoEditor name={name}>
          <h1 className="break-words font-display text-[28px] font-semibold leading-[1.15] tracking-[-0.015em] sm:text-[36px]">{name}</h1>
          <p className="s-muted mt-1 break-words text-[15px]">@{username}</p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-2.5 sm:justify-start">
            <span className="s-tag s-tag-role"><GraduationCap className="h-4 w-4" aria-hidden /> Student</span>
            {status && (
              <span className="s-soft inline-flex items-center gap-2 text-[14px]">
                <span aria-hidden className={status === 'active' ? 's-status s-status-on' : 's-status'} />
                <span><span className="sr-only">Account status: </span>{STATUS[status] ?? status}</span>
              </span>
            )}
            {me?.institutionName && (
              <span className="s-soft inline-flex min-w-0 items-center gap-2 text-[14px]"><Building2 className="h-4 w-4 shrink-0 opacity-70" aria-hidden /> {me.institutionName}</span>
            )}
          </div>
        </PhotoEditor>
      </section>

      {q.isLoading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:gap-5" aria-busy>{[0, 1].map((i) => <Skeleton key={i} className="h-72" />)}</div>
      ) : !d ? (
        <div className="s-card"><ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} /></div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:gap-5">
          <Panel level={2} icon={UserRound} title="Personal information" className="lg:!p-6">
            <dl className="s-rows-dl">
              <Row icon={UserRound} label="Full name">{d.user.fullName}</Row>
              <Row icon={AtSign} label="Username">{d.user.username}</Row>
              <Row icon={Mail} label="Email">{d.user.email ?? <span className="s-muted font-normal">Not on file</span>}</Row>
              {d.user.lastLoginAt && <Row icon={Clock} label="Last sign-in">{formatDateTime(d.user.lastLoginAt)}</Row>}
            </dl>
          </Panel>

          <Panel level={2} icon={GraduationCap} title="Academic information" className="lg:!p-6">
            <dl className="s-rows-dl">
              {me?.institutionName && <Row icon={Building2} label="Institution">{me.institutionName}</Row>}
              <Row icon={GraduationCap} label={d.classes.length > 1 ? 'Classes' : 'Class'}><Tags items={d.classes} empty="Not in a class yet" /></Row>
              <Row icon={Library} label={d.subjects.length ? `Enrolled subjects (${d.subjects.length})` : 'Enrolled subjects'}><Tags items={d.subjects} empty="No subjects yet" /></Row>
            </dl>
          </Panel>

          <Panel level={2} icon={ShieldCheck} title="Account security" className="md:col-span-2 lg:!p-6">
            <div className="flex flex-col gap-x-10 gap-y-5 md:flex-row md:items-center md:justify-between">
              <div className="s-soft min-w-0 space-y-1.5 text-[14.5px] leading-relaxed">
                <p>Change your password if you think someone else knows it.</p>
                <p>Only you, your teachers and your institution can see your results. Your details are managed by {me?.institutionName ?? 'your institution'}; ask them to correct anything that is wrong.</p>
                {d.user.createdAt && <p className="s-muted inline-flex items-center gap-2 text-[13px]"><CalendarCheck className="h-4 w-4" aria-hidden /> Account created {formatDate(d.user.createdAt)}</p>}
              </div>
              <Link to="/change-password" className="s-btn s-btn-quiet shrink-0 self-start md:self-center"><KeyRound className="h-4 w-4" aria-hidden /> Change password</Link>
            </div>
          </Panel>
        </div>
      )}
    </div>
  );
}
