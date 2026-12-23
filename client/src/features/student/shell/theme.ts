import { useLayoutEffect } from 'react';

/**
 * Puts the student theme on <html> while the Student Portal is mounted, so dialogs rendered in
 * portals are themed too, and removes it on unmount. Every rule in student.css is scoped to
 * this class (or to an `s-` class used only here), so other roles are never affected. The shell
 * passes false while an examination is open, which keeps that screen exactly as it was.
 */
export function useStudentTheme(active: boolean) {
  useLayoutEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    root.classList.add('theme-student');
    return () => root.classList.remove('theme-student');
  }, [active]);
}
