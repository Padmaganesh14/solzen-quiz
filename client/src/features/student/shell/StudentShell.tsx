import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { ChevronDown, ChevronRight, KeyRound, LogOut, UserCircle } from 'lucide-react';
import { Brand, BrandMark } from '@/components/layout/Brand';
import { navFor, type NavItem } from '@/components/layout/nav';
import { useAuth } from '@/lib/auth';
import { StudentAvatar, useStudentPhoto } from './StudentAvatar';
import { StudentNotifications, useDismiss } from './StudentNotifications';
import { useStudentTheme } from './theme';
import '../student.css';

const PROFILE = '/student/profile';
/** Shorter labels for the phone tab bar, where five tabs share the width. */
const TAB_LABEL: Record<string, string> = { '/student/dashboard': 'Home', '/student/quizzes': 'Quizzes', '/student/achievements': 'Awards' };
const DETAIL_TITLE: Array<[RegExp, string, string]> = [
  [/^\/student\/quizzes\/./, '/student/quizzes', 'Quiz'],
  [/^\/student\/results\/./, '/student/quizzes', 'Result'],
  [/^\/student\/practice\/./, '/student/practice', 'Practice session'],
];

/** The shared student navigation rules (Achievements hides with gamification), with portal labels. */
function useStudentNav(): NavItem[] {
  const { user } = useAuth();
  if (user?.role !== 'student') return [];
  return navFor(user).map((i) => (i.to === '/student/quizzes' ? { ...i, label: 'My Quizzes' } : i));
}

/** Full sidebar on desktop; an icon rail with accessible names on tablets and small laptops. */
function Sidebar({ items, compact }: { items: NavItem[]; compact: boolean }) {
  const { user } = useAuth();
  const photo = useStudentPhoto();
  const { pathname } = useLocation();
  // Results have no menu item of their own; they belong to My Quizzes.
  const section = DETAIL_TITLE.find(([re]) => re.test(pathname))?.[1];
  return (
    <div className="relative flex h-full flex-col">
      <div className={clsx('pb-7 pt-6', compact ? 'flex justify-center' : 'px-6')}>
        {compact ? <BrandMark light className="h-9 w-9" /> : <Brand light subtitle="Student Portal" />}
      </div>
      <nav aria-label="Main" className={clsx('flex flex-1 flex-col gap-1.5 overflow-y-auto', compact ? 'items-center px-2' : 'px-4')}>
        {items.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            title={compact ? label : undefined}
            aria-label={compact ? label : undefined}
            className={({ isActive }) => clsx('s-nav', (isActive || section === to) && 's-nav-active', compact ? 'h-12 w-12 justify-center' : 'gap-3 px-3.5 py-3')}
          >
            <Icon className="s-nav-icon h-[19px] w-[19px] shrink-0" aria-hidden />
            {!compact && <span className="truncate">{label}</span>}
          </NavLink>
        ))}
      </nav>
      {!compact && user && (
        <div className="s-side-foot mx-4 mb-5 flex items-center gap-3 px-2 pt-4">
          <StudentAvatar name={user.fullName} src={photo.data} />
          <div className="min-w-0">
            <p className="truncate text-[13.5px] font-medium leading-snug">{user.fullName}</p>
            {user.institutionName && <p className="s-side-muted mt-0.5 truncate text-[12px]">{user.institutionName}</p>}
          </div>
        </div>
      )}
    </div>
  );
}

/** Phone navigation. Profile lives in the account menu unless there is a free slot. */
function TabBar({ items }: { items: NavItem[] }) {
  const tabs = items.length > 5 ? items.filter((i) => i.to !== PROFILE) : items;
  return (
    <nav aria-label="Main" className="s-tabbar fixed inset-x-0 bottom-0 z-30 flex md:hidden">
      {tabs.map(({ to, label, icon: Icon }) => (
        <NavLink key={to} to={to} className="s-tab">
          <Icon className="h-5 w-5" aria-hidden />
          <span className="truncate">{TAB_LABEL[to] ?? label}</span>
        </NavLink>
      ))}
    </nav>
  );
}

function ProfileMenu() {
  const { user, logout } = useAuth();
  const photo = useStudentPhoto();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const root = useDismiss(open, () => setOpen(false));
  useEffect(() => setOpen(false), [pathname]);
  if (!user) return null;
  return (
    <div className="relative" ref={root}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={`Account menu for ${user.fullName}`} className="s-account flex min-h-[44px] items-center gap-2.5 py-1 pl-1 pr-2">
        <StudentAvatar name={user.fullName} src={photo.data} />
        <span className="hidden max-w-[160px] truncate text-[14px] font-medium sm:block">{user.fullName}</span>
        <ChevronDown className="s-muted h-4 w-4" aria-hidden />
      </button>
      {open && (
        <div className="s-pop absolute right-0 z-40 mt-2 w-60 py-1.5">
          <div className="s-rule-b mb-1.5 px-4 pb-3 pt-2">
            <p className="truncate text-[14px] font-semibold">{user.fullName}</p>
            <p className="s-muted truncate text-[12.5px]">{user.username}</p>
          </div>
          <Link to={PROFILE} className="s-menu-item">
            <UserCircle className="h-4 w-4" aria-hidden /> Profile
          </Link>
          <Link to="/change-password" className="s-menu-item">
            <KeyRound className="h-4 w-4" aria-hidden /> Change password
          </Link>
          <button
            type="button"
            onClick={async () => {
              await logout();
              navigate('/', { replace: true });
            }}
            className="s-menu-item s-menu-danger"
          >
            <LogOut className="h-4 w-4" aria-hidden /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}

function Crumbs({ items }: { items: NavItem[] }) {
  const { pathname } = useLocation();
  const detail = DETAIL_TITLE.find(([re]) => re.test(pathname));
  const section = items.find((i) => (detail ? i.to === detail[1] : pathname.startsWith(i.to)));
  if (!section) return null;
  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1.5 text-[14px]">
        <li aria-current={detail ? undefined : 'page'} className={clsx('truncate', !detail && 'font-semibold')}>
          {detail ? <Link to={section.to} className="s-crumb">{section.label}</Link> : section.label}
        </li>
        {detail && (
          <>
            <li aria-hidden className="s-muted"><ChevronRight className="h-3.5 w-3.5" /></li>
            <li aria-current="page" className="truncate font-semibold">{detail[2]}</li>
          </>
        )}
      </ol>
    </nav>
  );
}

/**
 * Layout for the Student Portal only. The examination page renders a fixed, full-screen overlay
 * at z-45 from inside <main>, so <main> must never get a transform, opacity animation or
 * z-index of its own: that would trap the overlay underneath the navigation.
 */
export function StudentShell() {
  const { user } = useAuth();
  const { pathname, search } = useLocation();
  // Same condition StudentQuizPage uses to show the examination.
  const exam = /^\/student\/quizzes\/[^/]+\/?$/.test(pathname) && Boolean(new URLSearchParams(search).get('attempt'));
  useStudentTheme(user?.role === 'student' && !exam);
  const items = useStudentNav();
  return (
    <div className="s-shell min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-white focus:px-3 focus:text-forest-900 focus:py-2">
        Skip to content
      </a>
      <aside className="s-side fixed inset-y-0 left-0 z-40 hidden w-[248px] xl:block">
        <Sidebar items={items} compact={false} />
      </aside>
      <aside className="s-side fixed inset-y-0 left-0 z-40 hidden w-[80px] md:block xl:hidden">
        <Sidebar items={items} compact />
      </aside>
      <div className="md:pl-[80px] xl:pl-[248px]">
        <header className="s-header sticky top-0 z-30 flex h-16 items-center gap-2 px-4 sm:px-6 lg:px-8">
          <Link to="/student/dashboard" aria-label="Solzen dashboard" className="mr-1 md:hidden">
            <BrandMark light className="h-8 w-8" />
          </Link>
          <div className="min-w-0 flex-1"><Crumbs items={items} /></div>
          <StudentNotifications />
          <ProfileMenu />
        </header>
        <main id="main" className="mx-auto w-full max-w-[1280px] px-3 pb-28 pt-4 sm:px-6 md:pb-12 lg:px-8 lg:pt-6">
          <Outlet />
        </main>
      </div>
      <TabBar items={items} />
    </div>
  );
}
