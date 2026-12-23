import type { Config } from 'tailwindcss';

/**
 * Every colour token reads a CSS variable holding "R G B" channels, so opacity modifiers
 * (`bg-forest/40`) keep working. The default values live in `:root` in styles.css and are
 * exactly the Solzen brand colours used by the student, institution and admin areas. The
 * teacher area swaps them by putting `theme-teacher` (and optionally `theme-dark`) on <html>.
 */
const v = (name: string) => `rgb(var(--c-${name}) / <alpha-value>)`;

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Solzen brand tokens. forest-900 is the sidebar; gold is for accents, gold-600 for gold text on white.
        forest: { DEFAULT: v('forest'), 900: v('forest-900'), 700: v('forest-700'), 600: v('forest-600'), 500: v('forest-500'), 100: v('forest-100'), 50: v('forest-50') },
        gold: { DEFAULT: v('gold'), 600: v('gold-600'), 100: v('gold-100'), 50: v('gold-50') },
        ivory: v('ivory'),
        ink: { DEFAULT: v('ink'), muted: v('ink-muted'), soft: v('ink-soft') },
        line: v('line'),
        // Card and popover surface. White everywhere except the teacher dark theme.
        white: v('white'),
        success: { DEFAULT: v('success'), 50: v('success-50') },
        danger: { DEFAULT: v('danger'), 50: v('danger-50') },
        warning: { DEFAULT: v('warning'), 50: v('warning-50') },
      },
      fontFamily: {
        display: 'var(--font-display)',
        sans: ['Inter', 'system-ui', 'Segoe UI', 'sans-serif'],
      },
      boxShadow: {
        card: '0 1px 2px rgb(var(--c-shadow) / 0.04)',
        soft: '0 1px 2px rgb(var(--c-shadow) / 0.04), 0 4px 16px rgb(var(--c-shadow) / 0.06)',
        lift: '0 8px 30px rgb(var(--c-shadow) / 0.10)',
      },
      borderRadius: { xl: '0.875rem' },
      keyframes: {
        'fade-up': { from: { opacity: '0', transform: 'translateY(6px)' }, to: { opacity: '1', transform: 'none' } },
        shimmer: { '100%': { transform: 'translateX(100%)' } },
        // Used with pathLength="1" so any SVG path can be revealed.
        draw: { from: { strokeDashoffset: '1' }, to: { strokeDashoffset: '0' } },
        pop: { from: { opacity: '0', transform: 'scale(0.4)' }, to: { opacity: '1', transform: 'scale(1)' } },
        orbit: { to: { transform: 'rotate(360deg)' } },
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
      },
      animation: {
        'fade-up': 'fade-up 280ms ease-out both',
        'fade-in': 'fade-in 600ms ease-out both',
        draw: 'draw 1600ms cubic-bezier(0.65, 0, 0.35, 1) 300ms both',
        pop: 'pop 420ms cubic-bezier(0.34, 1.56, 0.64, 1) both',
        orbit: 'orbit 140s linear infinite',
      },
    },
  },
  plugins: [],
} satisfies Config;
