import { useCallback, useLayoutEffect, useState } from 'react';

export type TeacherTheme = 'light' | 'dark';

const THEME_KEY = 'solzen.teacher.theme';
const SIDEBAR_KEY = 'solzen.teacher.sidebar';

function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode or storage disabled: the choice simply isn't remembered.
  }
}

/**
 * Puts the teacher palette on <html> while the teacher workspace is mounted, so dialogs and
 * toasts rendered in portals are themed too, and takes it off again on unmount (sign-out,
 * or a non-teacher landing on a /teacher URL). Light is the default; the choice persists.
 */
export function useTeacherTheme(active: boolean) {
  const [theme, setThemeState] = useState<TeacherTheme>(() => (read(THEME_KEY) === 'dark' ? 'dark' : 'light'));

  useLayoutEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    root.classList.add('theme-teacher');
    root.classList.toggle('theme-dark', theme === 'dark');
    return () => root.classList.remove('theme-teacher', 'theme-dark');
  }, [active, theme]);

  const setTheme = useCallback((next: TeacherTheme) => {
    write(THEME_KEY, next);
    setThemeState(next);
  }, []);
  const toggleTheme = useCallback(() => setTheme(theme === 'dark' ? 'light' : 'dark'), [theme, setTheme]);
  return { theme, setTheme, toggleTheme };
}

/** Desktop sidebar collapsed state, remembered between visits. */
export function useSidebarCollapsed() {
  const [collapsed, setCollapsedState] = useState(() => read(SIDEBAR_KEY) === 'collapsed');
  const setCollapsed = useCallback((next: boolean) => {
    write(SIDEBAR_KEY, next ? 'collapsed' : 'expanded');
    setCollapsedState(next);
  }, []);
  return { collapsed, setCollapsed };
}

/** True when the viewport is at least `px` wide. */
export function useMinWidth(px: number) {
  const query = `(min-width: ${px}px)`;
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useLayoutEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return matches;
}
