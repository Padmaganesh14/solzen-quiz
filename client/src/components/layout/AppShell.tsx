import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Award, Bell, ChevronDown, KeyRound, LogOut, Menu, Rocket, X, type LucideIcon } from 'lucide-react';
import { Brand, BrandMark } from './Brand';
import { navFor, ROLE_LABEL } from './nav';
import { useAuth } from '@/lib/auth';
import { api } from '@/lib/api';
import { formatRelative } from '@/lib/format';

export function initialsOf(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('');
}

/**
 * Shared by every role (student, teacher, institution, admin). Colours come from the
 * `.app-sidebar*` classes in styles.css. `compact` renders the icon-only tablet rail,
 * where labels become tooltips and accessible names.
 */
function SidebarNav({ onNavigate, compact }: { onNavigate?: () => void; compact?: boolean }) {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <nav aria-label="Main" className="flex flex-col gap-1">
      {navFor(user).map(({ to, label, icon: Icon }) => (
        <NavLink
          key={to}
          to={to}
          onClick={onNavigate}
          title={compact ? label : undefined}
          aria-label={compact ? label : undefined}
          className={clsx('app-sidebar-link', compact ? 'h-11 w-11 justify-center' : 'gap-3 px-3 py-2.5')}
        >
          <span aria-hidden className="app-sidebar-indicator" />
          <Icon className="app-sidebar-icon h-[18px] w-[18px] shrink-0" aria-hidden />
          {!compact && <span className="truncate">{label}</span>}
        </NavLink>
      ))}
    </nav>
  );
}

function SidebarIdentity({ compact }: { compact?: boolean }) {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <div className={clsx('app-sidebar-divider flex items-center border-t', compact ? 'justify-center py-4' : 'gap-3 px-5 py-4')} title={compact ? `${user.fullName} · ${ROLE_LABEL[user.role]}` : undefined}>
      <span className="app-sidebar-avatar grid h-9 w-9 shrink-0 place-items-center rounded-full text-[12.5px] font-semibold">{initialsOf(user.fullName)}</span>
      {!compact && (
        <div className="min-w-0 leading-tight">
          <p className="truncate text-[13.5px] font-medium">{user.fullName}</p>
          <p className="app-sidebar-muted truncate text-[12px]">
            {ROLE_LABEL[user.role]} · {user.username}
          </p>
        </div>
      )}
    </div>
  );
}

function SidebarBody({ onNavigate, compact }: { onNavigate?: () => void; compact?: boolean }) {
  const { user } = useAuth();
  return (
    <div className="flex h-full flex-col">
      <div className={clsx('pb-6 pt-5', compact ? 'flex justify-center' : 'px-5')}>
        {compact ? <BrandMark light className="h-9 w-9" /> : <Brand light subtitle={user?.institutionName ?? (user ? ROLE_LABEL[user.role] : undefined)} />}
      </div>
      <div className={clsx('flex-1 overflow-y-auto', compact ? 'flex justify-center px-2' : 'px-3')}>
        <div className={compact ? '' : 'w-full'}>
          {!compact && <p className="app-sidebar-muted mb-2 px-3 text-[11px] font-semibold uppercase tracking-[0.14em]">Menu</p>}
          <SidebarNav onNavigate={onNavigate} compact={compact} />
        </div>
      </div>
      <SidebarIdentity compact={compact} />
    </div>
  );
}

interface NotificationItem {
  id: string;
  type?: string;
  title: string;
  body?: string;
  link?: string;
  readAt?: string | null;
  createdAt: string;
}

/** Icons for notification types that deserve one (gamification celebrations). */
const NOTIFICATION_ICONS: Record<string, { icon: LucideIcon; className: string }> = {
  badge_earned: { icon: Award, className: 'bg-gold-50 text-gold-600' },
  level_up: { icon: Rocket, className: 'bg-forest-50 text-forest' },
};

export function Notifications() {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  const q = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api.get<{ items: NotificationItem[]; unread: number }>('/notifications'),
    refetchInterval: 60_000,
  });
  const markRead = useMutation({
    mutationFn: (id: string) => api.post(`/notifications/${id}/read`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const markAll = useMutation({
    mutationFn: () => api.post('/notifications/read-all'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const unread = q.data?.unread ?? 0;
  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}
        aria-expanded={open}
        className="relative grid h-9 w-9 place-items-center rounded-lg text-ink-soft hover:bg-forest-50 hover:text-forest"
      >
        <Bell className="h-[18px] w-[18px]" />
        {unread > 0 && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-gold ring-2 ring-white" />}
      </button>
      {open && (
        <div className="absolute right-0 z-40 mt-2 w-[min(92vw,360px)] overflow-hidden rounded-xl border border-line bg-white shadow-lift animate-fade-up">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <p className="text-[14px] font-semibold">Notifications</p>
            {unread > 0 && (
              <button onClick={() => markAll.mutate()} className="text-[12.5px] font-medium text-forest hover:underline">
                Mark all read
              </button>
            )}
          </div>
          <ul className="max-h-[360px] overflow-y-auto">
            {q.data?.items.length ? (
              q.data.items.map((n) => (
                <li key={n.id}>
                  <button
                    onClick={() => {
                      setOpen(false);
                      if (!n.readAt) markRead.mutate(n.id);
                      if (n.link) navigate(n.link);
                    }}
                    className={clsx('flex w-full gap-3 border-b border-line/60 px-4 py-3 text-left hover:bg-forest-50/60', !n.readAt && 'bg-gold-50/40')}
                  >
                    {n.type && NOTIFICATION_ICONS[n.type] && (() => {
                      const { icon: Icon, className } = NOTIFICATION_ICONS[n.type];
                      return (
                        <span className={clsx('mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full', className)}>
                          <Icon className="h-4 w-4" aria-hidden />
                        </span>
                      );
                    })()}
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13.5px] font-medium">{n.title}</span>
                      {n.body && <span className="mt-0.5 line-clamp-2 block text-[12.5px] text-ink-muted">{n.body}</span>}
                      <span className="mt-1 block text-[11.5px] text-ink-muted">{formatRelative(n.createdAt)}</span>
                    </span>
                  </button>
                </li>
              ))
            ) : (
              <li className="px-4 py-8 text-center text-[13.5px] text-ink-muted">You’re all caught up.</li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

function ProfileMenu() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  if (!user) return null;
  const initials = initialsOf(user.fullName);
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu" className="flex items-center gap-2 rounded-lg py-1 pl-1 pr-2 hover:bg-forest-50">
        <span className="grid h-8 w-8 place-items-center rounded-full bg-forest text-[12px] font-semibold text-gold">{initials}</span>
        <span className="hidden text-left leading-tight sm:block">
          <span className="block max-w-[160px] truncate text-[13.5px] font-medium">{user.fullName}</span>
          <span className="block text-[11.5px] text-ink-muted">{ROLE_LABEL[user.role]}</span>
        </span>
        <ChevronDown className="h-4 w-4 text-ink-muted" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-40 mt-2 w-56 overflow-hidden rounded-xl border border-line bg-white py-1 shadow-lift animate-fade-up">
          <div className="border-b border-line px-4 py-2.5 sm:hidden">
            <p className="truncate text-[13.5px] font-medium">{user.fullName}</p>
            <p className="text-[12px] text-ink-muted">{ROLE_LABEL[user.role]}</p>
          </div>
          <Link role="menuitem" to="/change-password" onClick={() => setOpen(false)} className="flex items-center gap-2.5 px-4 py-2.5 text-[14px] hover:bg-forest-50">
            <KeyRound className="h-4 w-4 text-ink-muted" /> Change password
          </Link>
          <button
            role="menuitem"
            onClick={async () => {
              await logout();
              navigate('/', { replace: true });
            }}
            className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-[14px] text-danger hover:bg-danger-50"
          >
            <LogOut className="h-4 w-4" /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}

function useCurrentTitle() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const items = user ? navFor(user) : [];
  const match = items.filter((i) => pathname.startsWith(i.to)).sort((a, b) => b.to.length - a.to.length)[0];
  return { section: match?.label, sectionTo: match?.to, isRoot: match?.to === pathname };
}

export function AppShell() {
  const { user } = useAuth();
  const [drawer, setDrawer] = useState(false);
  const { section, sectionTo, isRoot } = useCurrentTitle();
  const { pathname } = useLocation();
  useEffect(() => setDrawer(false), [pathname]);

  return (
    <div data-campus={user?.role === 'institution' || undefined} className="min-h-screen bg-ivory">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-white focus:px-3 focus:py-2">
        Skip to content
      </a>
      <aside className="app-sidebar fixed inset-y-0 left-0 z-40 hidden w-[256px] lg:block">
        <SidebarBody />
      </aside>
      <aside className="app-sidebar fixed inset-y-0 left-0 z-40 hidden w-[76px] md:block lg:hidden">
        <SidebarBody compact />
      </aside>

      {drawer && (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <div className="absolute inset-0 bg-forest/40" onClick={() => setDrawer(false)} />
          <div className="app-sidebar absolute inset-y-0 left-0 w-[280px] max-w-[85vw] shadow-lift animate-fade-up">
            <button onClick={() => setDrawer(false)} aria-label="Close navigation" className="absolute right-3 top-4 rounded-md p-1.5 text-ivory/70 hover:bg-white/10">
              <X className="h-5 w-5" />
            </button>
            <SidebarBody onNavigate={() => setDrawer(false)} />
          </div>
        </div>
      )}

      <div className="md:pl-[76px] lg:pl-[256px]">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-line bg-ivory/85 px-4 backdrop-blur-md sm:px-6 lg:px-8">
          <button onClick={() => setDrawer(true)} aria-label="Open navigation" className="-ml-1 rounded-md p-2 text-ink-soft hover:bg-forest-50 md:hidden">
            <Menu className="h-5 w-5" />
          </button>
          <nav aria-label="Breadcrumb" className="min-w-0 flex-1 truncate text-[14px]">
            {section && sectionTo && (
              <ol className="flex items-center gap-1.5">
                <li className={clsx(isRoot ? 'font-semibold text-ink' : 'text-ink-muted')}>{isRoot ? section : <Link to={sectionTo} className="hover:text-forest">{section}</Link>}</li>
                {!isRoot && (
                  <>
                    <li aria-hidden className="text-ink-muted/60">/</li>
                    <li className="truncate font-semibold text-ink">Details</li>
                  </>
                )}
              </ol>
            )}
          </nav>
          <Notifications />
          <ProfileMenu />
        </header>
        <main id="main" className="mx-auto w-full max-w-[1320px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
