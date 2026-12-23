import type { ReactNode } from 'react';
import { useAuth } from '@/lib/auth';
import { useStudentTheme } from './theme';
import '../student.css';

/**
 * Gives a page shared by every role (such as /change-password) the student theme, for students
 * only. Other roles get the page back exactly as it was, with no extra markup or class.
 */
export function StudentThemed({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const student = user?.role === 'student';
  useStudentTheme(student);
  return student ? <div className="s-shell s-page min-h-screen">{children}</div> : <>{children}</>;
}
