import { useEffect, useState } from 'react';

export interface ChartTheme {
  primary: string;
  strong: string;
  highlight: string;
  support: string;
  grid: string;
  axis: string;
  cursor: string;
  surface: string;
  track: string;
}

const FALLBACK: ChartTheme = {
  primary: '#087f6b',
  strong: '#102a35',
  highlight: '#d5a84b',
  support: '#77838a',
  grid: '#ebe5d8',
  axis: '#5c676e',
  cursor: 'rgba(6,45,41,0.06)',
  surface: '#ffffff',
  track: '#f1ece1',
};

function read(): ChartTheme {
  if (typeof document === 'undefined') return FALLBACK;
  const cs = getComputedStyle(document.documentElement);
  const get = (k: keyof ChartTheme) => cs.getPropertyValue(`--chart-${k}`).trim() || FALLBACK[k];
  return { primary: get('primary'), strong: get('strong'), highlight: get('highlight'), support: get('support'), grid: get('grid'), axis: get('axis'), cursor: get('cursor'), surface: get('surface'), track: get('track') };
}

/**
 * Chart colours from the teacher theme's CSS variables. SVG presentation attributes can't use
 * var(), so the values are read once and re-read whenever the theme class on <html> changes.
 */
export function useChartTheme() {
  const [theme, setTheme] = useState(read);
  useEffect(() => {
    const obs = new MutationObserver(() => setTheme(read()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    setTheme(read());
    return () => obs.disconnect();
  }, []);
  return theme;
}

/** True when the user asked the OS for reduced motion. Charts then render without animation. */
export function useReducedMotion() {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

/** Shared motion settings: short, eased, never bouncy. */
export const MOTION = { duration: 450, easing: 'ease-out' as const };
