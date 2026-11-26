import type { Config } from 'tailwindcss';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Solzen brand tokens. forest-900 is the sidebar; gold is for accents, gold-600 for gold text on white.
        forest: { DEFAULT: '#103F35', 900: '#0B332C', 700: '#164A3F', 600: '#1F5C50', 500: '#2C7465', 100: '#E3EDE9', 50: '#F0F5F3' },
        gold: { DEFAULT: '#D5AE62', 600: '#8F6B26', 100: '#F5EBD6', 50: '#FBF6EC' },
        ivory: '#F7F6F1',
        // muted is a touch darker than #77837F so small text keeps 4.5:1 contrast on ivory.
        ink: { DEFAULT: '#182B27', muted: '#66716D', soft: '#4E5A56' },
        line: '#E6E3DC',
        success: { DEFAULT: '#1E7A4C', 50: '#E8F4EE' },
        danger: { DEFAULT: '#B4232C', 50: '#FBECEC' },
        warning: { DEFAULT: '#9A6400', 50: '#FDF3E1' },
      },
      fontFamily: {
        display: ['Fraunces', 'Georgia', 'serif'],
        sans: ['Inter', 'system-ui', 'Segoe UI', 'sans-serif'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(16,63,53,0.04)',
        soft: '0 1px 2px rgba(16,63,53,0.04), 0 4px 16px rgba(16,63,53,0.06)',
        lift: '0 8px 30px rgba(16,63,53,0.10)',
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
