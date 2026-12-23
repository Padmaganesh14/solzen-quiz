import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { ChevronDown, ChevronRight, KeyRound, LogOut, Menu, Moon, PanelLeftClose, PanelLeftOpen, Search, Sun, X } from 'lucide-react';
import { APP_NAME, BrandMark } from '@/components/layout/Brand';
import { initialsOf, Notifications } from '@/components/layout/AppShell';
import { navFor, type NavItem } from '@/components/layout/nav';
import { useAuth } from '@/lib/auth';
import { useMinWidth, useSidebarCollapsed, useTeacherTheme, type TeacherTheme } from './theme';
import { CommandPalette, isMac } from './CommandPalette';

/* ---------------------------------------------------------------------------------------------
 * Teacher workspace layout. Only /teacher/* renders inside it; every other role keeps AppShell.
 * Breakpoints: below md a slide-in drawer, md–lg an icon rail, lg and up a sidebar the teacher
 * can collapse to the rail (remembered). Colours come from the .t-* classes in styles.css.
 * ------------------------------------------------------------------------------------------- */

const GROUPS: Array<{ label: string; paths: string[] }> = [
  { label: 'Teaching', paths: ['/teacher/dashboard', '/teacher/materials', '/teacher/quizzes', '/teacher/assignments'] },
  { label: 'Insights', paths: ['/teacher/students', '/teacher/analytics', '/teacher/mastery', '/teacher/engagement'] },
];

/** Labels for pages below a section, for the breadcrumb. */
const SUBPAGES: Array<[RegExp, string]> = [
  [/^\/teacher\/quizzes\/create\/?$/, 'Create quiz'],
  [/^\/teacher\/quizzes\/[^/]+\/edit\/?$/, 'Edit quiz'],
  [/^\/teacher\/quizzes\/[^/]+\/explanations\/?$/, 'Explanations'],
];

/**
 * The Solzen logo exactly as the other portals draw it: the shared BrandMark (light variant, the
 * same asset and colours) and the Fraunces wordmark. Only the "Teacher Portal" caption is ours.
 */
function SidebarBrand({ compact }: { compact: boolean }) {
  return (
    <Link to="/teacher/dashboard" className={clsx('t-brand flex items-center gap-3 rounded-lg', compact && 'justify-center')} aria-label={`${APP_NAME} Teacher Portal, dashboard`}>
      <BrandMark light />
      {!compact && (
        <span className="min-w-0 leading-tight">
          <span className="t-wordmark block text-[19px] font-semibold">{APP_NAME}</span>
          <span className="t-brand-sub block text-[10.5px] font-semibold uppercase tracking-[0.18em]">Teacher Portal</span>
        </span>
      )}
    </Link>
  );
}

function SidebarNav({ items, compact, onNavigate }: { items: NavItem[]; compact: boolean; onNavigate?: () => void }) {
  return (
    <nav aria-label="Teacher" className="flex flex-col gap-6">
      {GROUPS.map((g) => {
        const groupItems = g.paths.map((p) => items.find((i) => i.to === p)).filter((i): i is NavItem => !!i);
        if (!groupItems.length) return null;
        return (
          <div key={g.label}>
            {compact ? <div aria-hidden className="t-rule mx-auto mb-3 h-px w-6" /> : <p className="t-group mb-2 px-3 text-[10.5px] font-semibold uppercase tracking-[0.16em]">{g.label}</p>}
            <ul className="flex flex-col gap-0.5">
              {groupItems.map(({ to, label, icon: Icon }) => (
                <li key={to}>
                  <NavLink to={to} onClick={onNavigate} aria-label={compact ? label : undefined} className={clsx('t-link group', compact ? 'mx-auto h-11 w-11 justify-center' : 'h-10 gap-3 px-3')}>
                    <span aria-hidden className="t-indicator" />
                    <Icon className="t-icon h-[18px] w-[18px] shrink-0" strokeWidth={1.75} aria-hidden />
                    {compact ? <span aria-hidden className="t-tip">{label}</span> : <span className="truncate">{label}</span>}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

/** Initials of the institution's real name, e.g. "Greenfield Tuition Centre" -> "GT". */
function orgInitials(name: string) {
  return initialsOf(name.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim() || name);
}

function SidebarFooter({ compact }: { compact: boolean }) {
  const { user } = useAuth();
  if (!user) return null;
  const institution = user.institutionName;
  const badge = (
    <span className="t-org-badge grid h-9 w-9 shrink-0 place-items-center rounded-lg text-[12px] font-semibold tracking-wide" aria-hidden>
      {institution ? orgInitials(institution) : initialsOf(user.fullName)}
    </span>
  );
  if (compact)
    return (
      <div className="t-rule-top flex justify-center py-4" title={institution ? `${institution} · ${user.fullName}` : user.fullName}>
        {badge}
        <span className="sr-only">{institution ?? user.fullName}</span>
      </div>
    );
  return (
    <div className="t-rule-top px-4 py-4">
      <div className="t-org flex items-center gap-3 rounded-xl px-3 py-3">
        {badge}
        <span className="min-w-0 leading-tight">
          <span className="block truncate text-[13px] font-semibold text-white">{institution ?? 'Your institution'}</span>
          <span className="t-muted mt-0.5 block truncate text-[11.5px]">Signed in as {user.username}</span>
        </span>
      </div>
    </div>
  );
}

function Sidebar({ compact, onNavigate, children }: { compact: boolean; onNavigate?: () => void; children?: ReactNode }) {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <div className="flex h-full flex-col">
      <div className={clsx('flex h-16 shrink-0 items-center', compact ? 'justify-center' : 'px-5')}>
        <SidebarBrand compact={compact} />
        {children}
      </div>
      <div className={clsx('flex-1 pb-6 pt-4', compact ? 'overflow-visible px-2' : 'overflow-y-auto px-3')}>
        <SidebarNav items={navFor(user)} compact={compact} onNavigate={onNavigate} />
      </div>
      <SidebarFooter compact={compact} />
    </div>
  );
}

/** Closes a popover on outside click or Escape, returning focus to its trigger on Escape. */
function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return { open, setOpen, ref, trigger };
}

function ThemeSwitch({ theme, onChange }: { theme: TeacherTheme; onChange: (t: TeacherTheme) => void }) {
  return (
    <div role="radiogroup" aria-label="Appearance" className="grid grid-cols-2 gap-1 rounded-lg bg-ivory p-1">
      {(
        [
          ['light', 'Light', Sun],
          ['dark', 'Dark', Moon],
        ] as const
      ).map(([value, label, Icon]) => (
        <button
          key={value}
          role="radio"
          aria-checked={theme === value}
          onClick={() => onChange(value)}
          className={clsx(
            'flex h-8 items-center justify-center gap-1.5 rounded-md text-[12.5px] font-medium transition-colors',
            theme === value ? 'bg-white text-ink shadow-card ring-1 ring-line' : 'text-ink-muted hover:text-ink',
          )}
        >
          <Icon className="h-3.5 w-3.5" aria-hidden /> {label}
        </button>
      ))}
    </div>
  );
}

function AccountMenu({ theme, onThemeChange }: { theme: TeacherTheme; onThemeChange: (t: TeacherTheme) => void }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { open, setOpen, ref, trigger } = usePopover();
  if (!user) return null;
  return (
    <div className="relative" ref={ref}>
      <button
        ref={trigger}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        className="flex items-center gap-2.5 rounded-xl py-1 pl-1 pr-2 transition-colors hover:bg-ink/[0.05]"
      >
        <span className="t-avatar-solid grid h-8 w-8 place-items-center rounded-full text-[12px] font-semibold">{initialsOf(user.fullName)}</span>
        <span className="hidden text-left leading-tight sm:block">
          <span className="block max-w-[160px] truncate text-[13.5px] font-semibold text-ink">{user.fullName}</span>
          <span className="block text-[11.5px] text-ink-muted">Teacher</span>
        </span>
        <ChevronDown className={clsx('h-4 w-4 text-ink-muted transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div role="menu" aria-label="Account" className="absolute right-0 z-40 mt-2 w-72 overflow-hidden rounded-xl border border-line bg-white shadow-lift animate-fade-up">
          <div className="flex items-center gap-3 border-b border-line px-4 py-3.5">
            <span className="t-avatar-solid grid h-10 w-10 shrink-0 place-items-center rounded-full text-[13px] font-semibold">{initialsOf(user.fullName)}</span>
            <div className="min-w-0 leading-tight">
              <p className="truncate text-[14px] font-semibold text-ink">{user.fullName}</p>
              <p className="mt-0.5 truncate text-[12px] text-ink-muted">
                {user.username}
                {user.institutionName ? ` · ${user.institutionName}` : ''}
              </p>
            </div>
          </div>
          <div className="border-b border-line px-4 py-3">
            <p className="eyebrow mb-2">Appearance</p>
            <ThemeSwitch theme={theme} onChange={onThemeChange} />
          </div>
          <div className="py-1">
            <Link role="menuitem" to="/change-password" onClick={() => setOpen(false)} className="flex items-center gap-2.5 px-4 py-2.5 text-[14px] text-ink hover:bg-ivory">
              <KeyRound className="h-4 w-4 text-ink-muted" aria-hidden /> Change password
            </Link>
            <button
              role="menuitem"
              onClick={async () => {
                await logout();
                navigate('/', { replace: true });
              }}
              className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-[14px] text-danger hover:bg-danger-50"
            >
              <LogOut className="h-4 w-4" aria-hidden /> Sign out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Breadcrumb({ items }: { items: NavItem[] }) {
  const { pathname } = useLocation();
  const section = items.filter((i) => pathname.startsWith(i.to)).sort((a, b) => b.to.length - a.to.length)[0];
  if (!section) return null;
  const isRoot = pathname.replace(/\/$/, '') === section.to;
  const sub = isRoot ? null : (SUBPAGES.find(([re]) => re.test(pathname))?.[1] ?? 'Details');
  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1.5 text-[13.5px]">
        <li className="hidden whitespace-nowrap text-ink-muted xl:block">Teacher Portal</li>
        <li aria-hidden className="hidden text-ink-muted/60 xl:block">
          <ChevronRight className="h-3.5 w-3.5" />
        </li>
        <li className={clsx(sub ? 'truncate' : 'whitespace-nowrap', sub ? 'text-ink-muted' : 'font-semibold text-ink')} aria-current={sub ? undefined : 'page'}>
          {sub ? (
            <Link to={section.to} className="hover:text-forest">
              {section.label}
            </Link>
          ) : (
            section.label
          )}
        </li>
        {sub && (
          <>
            <li aria-hidden className="text-ink-muted/60">
              <ChevronRight className="h-3.5 w-3.5" />
            </li>
            <li aria-current="page" className="truncate font-semibold text-ink">
              {sub}
            </li>
          </>
        )}
      </ol>
    </nav>
  );
}

function IconButton({ label, onClick, children, className, pressed }: { label: string; onClick: () => void; children: ReactNode; className?: string; pressed?: boolean }) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      className={clsx('grid h-9 w-9 place-items-center rounded-lg text-ink-soft transition-colors hover:bg-ink/[0.05] hover:text-ink', className)}
    >
      {children}
    </button>
  );
}

function MobileDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
      <div className="t-backdrop absolute inset-0 animate-fade-in" onClick={onClose} />
      <div className="t-sidebar t-drawer absolute inset-y-0 left-0 w-[288px] max-w-[86vw] shadow-lift">
        <Sidebar compact={false} onNavigate={onClose}>
          <button ref={closeRef} onClick={onClose} aria-label="Close navigation" className="t-ghost ml-auto grid h-9 w-9 place-items-center rounded-lg">
            <X className="h-5 w-5" aria-hidden />
          </button>
        </Sidebar>
      </div>
    </div>
  );
}

export function TeacherShell() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const { theme, setTheme, toggleTheme } = useTeacherTheme(user?.role === 'teacher');
  const { collapsed, setCollapsed } = useSidebarCollapsed();
  const isDesktop = useMinWidth(1024);
  const [drawer, setDrawer] = useState(false);
  const [search, setSearch] = useState(false);
  useEffect(() => setDrawer(false), [pathname]);
  // Ctrl/Cmd+K, or "/" when not typing, opens search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setSearch((v) => !v);
      } else if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setSearch(true);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // md–lg always shows the icon rail; lg and up follows the teacher's choice.
  const compact = !isDesktop || collapsed;
  const items = user ? navFor(user) : [];

  return (
    <div className="t-shell min-h-screen bg-ivory text-ink">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-md focus:bg-white focus:px-3 focus:py-2">
        Skip to content
      </a>

      <aside className={clsx('t-sidebar fixed inset-y-0 left-0 z-40 hidden transition-[width] duration-200 ease-out md:block', compact ? 'w-[80px]' : 'w-[264px]')} aria-label="Sidebar">
        <Sidebar compact={compact} />
      </aside>

      <MobileDrawer open={drawer} onClose={() => setDrawer(false)} />
      <CommandPalette open={search} onClose={() => setSearch(false)} pages={items} />

      <div className={clsx('transition-[padding] duration-200 ease-out', compact ? 'md:pl-[80px]' : 'md:pl-[264px]')}>
        <header className="t-header sticky top-0 z-30 flex h-16 items-center gap-2 px-4 sm:px-6 lg:px-8">
          <IconButton label="Open navigation" onClick={() => setDrawer(true)} className="-ml-1 md:hidden">
            <Menu className="h-5 w-5" aria-hidden />
          </IconButton>
          {isDesktop && (
            <IconButton label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={() => setCollapsed(!collapsed)} className="-ml-2 hidden md:grid">
              {collapsed ? <PanelLeftOpen className="h-[18px] w-[18px]" aria-hidden /> : <PanelLeftClose className="h-[18px] w-[18px]" aria-hidden />}
            </IconButton>
          )}
          {isDesktop && <span aria-hidden className="mx-1 h-5 w-px bg-line" />}
          <div className="min-w-0 flex-1 md:min-w-max">
            <Breadcrumb items={items} />
          </div>
          <button
            type="button"
            onClick={() => setSearch(true)}
            aria-label="Search"
            aria-keyshortcuts={isMac() ? 'Meta+K' : 'Control+K'}
            className="t-search hidden h-9 w-[320px] min-w-[150px] shrink items-center gap-2.5 rounded-xl px-3 text-left text-[13.5px] text-ink-muted md:flex"
          >
            <Search className="h-4 w-4 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 truncate">Search quizzes, students…</span>
            <kbd className="t-kbd shrink-0">{isMac() ? '⌘ K' : 'Ctrl K'}</kbd>
          </button>
          <IconButton label="Search" onClick={() => setSearch(true)} className="md:hidden">
            <Search className="h-[18px] w-[18px]" aria-hidden />
          </IconButton>
          <IconButton label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} onClick={toggleTheme}>
            {theme === 'dark' ? <Sun className="h-[18px] w-[18px]" aria-hidden /> : <Moon className="h-[18px] w-[18px]" aria-hidden />}
          </IconButton>
          <Notifications />
          <span aria-hidden className="mx-1 hidden h-6 w-px bg-line sm:block" />
          <AccountMenu theme={theme} onThemeChange={setTheme} />
        </header>
        <main id="main" className="mx-auto w-full max-w-[1320px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
