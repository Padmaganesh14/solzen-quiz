import {
  BarChart3,
  BookOpen,
  Bot,
  Brain,
  Building2,
  CalendarCheck,
  ClipboardList,
  FileText,
  Flame,
  GraduationCap,
  LayoutDashboard,
  LineChart,
  ScrollText,
  Settings,
  Shapes,
  Target,
  Trophy,
  UserCircle,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { Role, SessionUser } from '@portal/shared';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Hidden when the institution has turned gamification off. */
  gamification?: boolean;
}

export const NAV: Record<Role, NavItem[]> = {
  student: [
    { to: '/student/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/student/quizzes', label: 'My quizzes', icon: ClipboardList },
    { to: '/student/practice', label: 'Practice', icon: Brain },
    { to: '/student/progress', label: 'Progress', icon: LineChart },
    { to: '/student/achievements', label: 'Achievements', icon: Trophy, gamification: true },
    { to: '/student/profile', label: 'Profile', icon: UserCircle },
  ],
  teacher: [
    { to: '/teacher/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/teacher/materials', label: 'Materials', icon: FileText },
    { to: '/teacher/quizzes', label: 'Quizzes', icon: ClipboardList },
    { to: '/teacher/assignments', label: 'Assignments', icon: CalendarCheck },
    { to: '/teacher/students', label: 'Students', icon: GraduationCap },
    { to: '/teacher/analytics', label: 'Analytics', icon: BarChart3 },
    { to: '/teacher/mastery', label: 'Mastery', icon: Target },
    { to: '/teacher/engagement', label: 'Engagement', icon: Flame, gamification: true },
  ],
  institution: [
    { to: '/institution/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/institution/students', label: 'Students', icon: GraduationCap },
    { to: '/institution/teachers', label: 'Teachers', icon: Users },
    { to: '/institution/classes', label: 'Classes', icon: Shapes },
    { to: '/institution/subjects', label: 'Subjects', icon: BookOpen },
    { to: '/institution/reports', label: 'Reports', icon: BarChart3 },
    { to: '/institution/settings', label: 'Settings', icon: Settings },
  ],
  admin: [
    { to: '/admin/dashboard', label: 'Overview', icon: LayoutDashboard },
    { to: '/admin/institutions', label: 'Institutions', icon: Building2 },
    { to: '/admin/users', label: 'Users', icon: Users },
    { to: '/admin/ai-usage', label: 'AI & cache', icon: Bot },
    { to: '/admin/audit-logs', label: 'Audit logs', icon: ScrollText },
    { to: '/admin/settings', label: 'Settings', icon: Settings },
  ],
};

export function navFor(user: SessionUser): NavItem[] {
  return NAV[user.role].filter((i) => !i.gamification || user.gamificationEnabled !== false);
}

export const ROLE_LABEL: Record<Role, string> = {
  student: 'Student',
  teacher: 'Teacher',
  institution: 'Institution',
  admin: 'Platform admin',
};
