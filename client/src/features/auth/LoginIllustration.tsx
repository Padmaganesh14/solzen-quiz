import { useEffect, useState } from 'react';
import clsx from 'clsx';

/**
 * Brand-panel illustration: an open book lit from within, drawn by hand in SVG.
 * The pages carry a small geometry figure and a plotted curve, and faint mathematical
 * symbols drift above them.
 *
 * On mount it plays once (about 4.5 s): the book opens from nearly closed, two pages turn
 * right to left, a brief gold glow marks the final spread, then the curve draws itself.
 * Afterwards only the gentle ambient motion continues. The final frame is the static
 * artwork, unchanged. SVG cannot render CSS 3D, so each page turn morphs a curved page
 * outline with SMIL <animate> (no library). SMIL ignores prefers-reduced-motion, so the
 * turning pages are not rendered at all for reduced-motion users; the CSS parts are turned
 * off in styles.css (`.lp-open-*`, `.lp-*-late`).
 */
const GOLD = '#D5A84B';
const IVORY = '#F7F3EA';
const DEEP = '#062D29';
const INK = '#0B4438';
const SERIF = 'Fraunces, Georgia, serif';

// Page outlines share one spine (x = 280). The outer edges sit a little lower than the
// spine so the book reads as lying open, viewed slightly from above.
const LEFT_PAGE = 'M280 128C232 104 142 98 62 118L50 300C130 284 220 290 280 318Z';
const RIGHT_PAGE = 'M280 128C328 104 418 98 498 118L510 300C430 284 340 290 280 318Z';
const LEFT_COVER = 'M280 140C228 116 136 110 50 130L34 314C122 297 218 302 280 334Z';
const RIGHT_COVER = 'M280 140C332 116 424 110 510 130L526 314C438 297 342 302 280 334Z';

// A turning page's outline at five moments, from lying on the right page to lying on the
// left. Every frame has the same commands (M C L C Z) so SMIL can interpolate between them.
const TURN_FRAMES = [
  RIGHT_PAGE,
  'M280 128C322 96 410 70 462 86L470 270C410 262 330 284 280 318Z', // lifting, outer edge curls up
  'M280 128C288 100 300 66 312 52L318 236C306 262 290 290 280 318Z', // upright over the spine
  'M280 128C238 96 150 70 98 86L90 270C150 262 230 284 280 318Z', // falling to the left
  LEFT_PAGE,
].join(';');
const TURN_DURATION = 0.7; // seconds per page turn
const TURNS = [1.45, 2.5]; // start times (s): after the opening, with a short pause between
const REVEAL = 3.2; // the final spread is revealed: gold glow, then the curve draws

const EASE4 = '0.45 0 0.55 1;0.45 0 0.55 1;0.45 0 0.55 1;0.45 0 0.55 1';

function usePrefersReducedMotion() {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const update = () => setReduced(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return reduced;
}

/** One page turning right to left, with its shading and the shadows it casts. */
function TurningPage({ begin }: { begin: number }) {
  const timing = { begin: `${begin}s`, dur: `${TURN_DURATION}s`, fill: 'freeze' as const };
  const shape = <animate attributeName="d" values={TURN_FRAMES} keyTimes="0;0.25;0.5;0.75;1" calcMode="spline" keySplines={EASE4} {...timing} />;
  return (
    <g aria-hidden>
      {/* Shadow cast on the right page as the page lifts, then on the left page as it lands */}
      <path d={RIGHT_PAGE} fill="url(#lp-turn-shadow-r)" opacity="0">
        <animate attributeName="opacity" values="0;0.55;0.3;0;0" keyTimes="0;0.3;0.5;0.62;1" {...timing} />
      </path>
      <path d={LEFT_PAGE} fill="url(#lp-turn-shadow-l)" opacity="0">
        <animate attributeName="opacity" values="0;0;0.3;0.5;0" keyTimes="0;0.4;0.55;0.8;1" {...timing} />
      </path>
      {/* The paper itself: fades in as it peels off, fades into the left page as it lands */}
      <path d={RIGHT_PAGE} fill="url(#lp-turn-face)" stroke="#BBAE8F" strokeOpacity="0.6" strokeWidth="0.6" opacity="0">
        {shape}
        <animate attributeName="opacity" values="0;1;1;1;0" keyTimes="0;0.1;0.5;0.9;1" {...timing} />
      </path>
      {/* Shading: darkest while the page stands upright, as it turns away from the light */}
      <path d={RIGHT_PAGE} fill="#4A3C22" opacity="0">
        {shape}
        <animate attributeName="opacity" values="0;0.06;0.3;0.1;0" keyTimes="0;0.25;0.5;0.75;1" {...timing} />
      </path>
    </g>
  );
}

// Symbols floating above the book: [glyph, x, y, size, opacity, delay (s)]
const SYMBOLS: Array<[string, number, number, number, number, number]> = [
  ['π', 92, 58, 30, 0.28, 0],
  ['∑', 452, 50, 28, 0.24, 1.2],
  ['√x', 186, 34, 20, 0.22, 2.1],
  ['∞', 372, 28, 22, 0.2, 0.6],
  ['x²', 520, 96, 18, 0.2, 1.8],
  ['Δ', 30, 116, 18, 0.18, 2.6],
  ['÷', 316, 70, 16, 0.16, 3.1],
];

// Light motes rising from the gutter.
const MOTES: Array<[number, number, number, number]> = [
  [262, 92, 1.8, 0.2],
  [300, 70, 1.4, 0.9],
  [246, 54, 1.2, 1.6],
  [322, 104, 2, 2.3],
  [284, 40, 1.1, 3],
];

/** A line of "text", bowed slightly toward the spine like a real page. */
function textLine(x1: number, x2: number, y: number, side: 'l' | 'r') {
  const mid = (x1 + x2) / 2;
  // The end nearest the spine dips, following the curve of the page.
  return side === 'l' ? `M${x1} ${y}Q${mid} ${y - 4} ${x2} ${y + 4}` : `M${x1} ${y + 4}Q${mid} ${y - 4} ${x2} ${y}`;
}

export function LoginIllustration({ className }: { className?: string }) {
  const reduced = usePrefersReducedMotion();
  return (
    <svg
      viewBox="0 0 560 400"
      fill="none"
      className={clsx('overflow-visible', className)}
      role="img"
      aria-label="Illustration: an open book glowing softly, with mathematical symbols rising from its pages"
    >
      <defs>
        <radialGradient id="lp-glow" cx="0.5" cy="0.62" r="0.55">
          <stop offset="0" stopColor={GOLD} stopOpacity="0.42" />
          <stop offset="0.45" stopColor={GOLD} stopOpacity="0.12" />
          <stop offset="1" stopColor={GOLD} stopOpacity="0" />
        </radialGradient>
        <linearGradient id="lp-rays" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor={GOLD} stopOpacity="0.32" />
          <stop offset="1" stopColor={GOLD} stopOpacity="0" />
        </linearGradient>
        <linearGradient id="lp-page-l" x1="50" y1="0" x2="280" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#FFFDF8" />
          <stop offset="0.7" stopColor="#F6F0E2" />
          <stop offset="1" stopColor="#DCD1B8" />
        </linearGradient>
        <linearGradient id="lp-page-r" x1="510" y1="0" x2="280" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#FFFDF8" />
          <stop offset="0.7" stopColor="#F4EDDD" />
          <stop offset="1" stopColor="#D6CAAE" />
        </linearGradient>
        <linearGradient id="lp-cover" x1="0" y1="110" x2="0" y2="334" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#11594A" />
          <stop offset="1" stopColor={INK} />
        </linearGradient>
        <linearGradient id="lp-gutter" x1="262" y1="0" x2="298" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#8C7B57" stopOpacity="0" />
          <stop offset="0.5" stopColor="#6E5F40" stopOpacity="0.45" />
          <stop offset="1" stopColor="#8C7B57" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="lp-turn-face" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FFFDF8" />
          <stop offset="1" stopColor="#EDE5D2" />
        </linearGradient>
        <linearGradient id="lp-turn-shadow-r" x1="280" y1="0" x2="470" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#3B2F1A" stopOpacity="0.55" />
          <stop offset="1" stopColor="#3B2F1A" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="lp-turn-shadow-l" x1="280" y1="0" x2="90" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#3B2F1A" stopOpacity="0.55" />
          <stop offset="1" stopColor="#3B2F1A" stopOpacity="0" />
        </linearGradient>
        <radialGradient id="lp-shadow" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#000" stopOpacity="0.45" />
          <stop offset="1" stopColor="#000" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Ambient light and a slow orbit, behind everything */}
      <ellipse cx="280" cy="190" rx="270" ry="200" fill="url(#lp-glow)" className="lp-glow" aria-hidden />
      {/* Brief gold bloom behind the book when the final spread is revealed */}
      {!reduced && (
        <ellipse cx="280" cy="200" rx="250" ry="180" fill="url(#lp-glow)" opacity="0" aria-hidden>
          <animate attributeName="opacity" values="0;0.95;0" keyTimes="0;0.35;1" begin={`${REVEAL}s`} dur="1.1s" fill="freeze" />
        </ellipse>
      )}
      <g className="origin-[280px_200px] animate-orbit motion-reduce:animate-none" aria-hidden>
        <circle cx="280" cy="200" r="196" stroke={GOLD} strokeOpacity="0.14" strokeDasharray="2 8" />
        <circle cx="476" cy="200" r="2.6" fill={GOLD} fillOpacity="0.6" />
      </g>
      <path d="M118 210a162 162 0 0 1 324 0" stroke={IVORY} strokeOpacity="0.07" aria-hidden />

      {/* Rays fanning up from the gutter */}
      <g stroke="url(#lp-rays)" strokeWidth="1" strokeLinecap="round" className="lp-rays" aria-hidden>
        {[-62, -40, -22, -8, 8, 22, 40, 62].map((deg) => {
          const r = (deg * Math.PI) / 180;
          return <path key={deg} d={`M280 150L${280 + Math.sin(r) * 170} ${150 - Math.cos(r) * 150}`} />;
        })}
      </g>

      {/* Floating symbols */}
      <g fontFamily={SERIF} fill={IVORY} aria-hidden>
        {SYMBOLS.map(([glyph, x, y, size, opacity, delay]) => (
          <text key={glyph} x={x} y={y} fontSize={size} fillOpacity={opacity} textAnchor="middle" fontStyle="italic" className="lp-float" style={{ animationDelay: `${delay}s` }}>
            {glyph}
          </text>
        ))}
      </g>
      <g fill={GOLD} aria-hidden>
        {MOTES.map(([x, y, r, delay]) => (
          <circle key={`${x}-${y}`} cx={x} cy={y} r={r} fillOpacity="0.7" className="lp-float" style={{ animationDelay: `${delay}s` }} />
        ))}
      </g>

      {/* Drop shadow under the book */}
      <ellipse cx="280" cy="346" rx="240" ry="20" fill="url(#lp-shadow)" className="lp-open-cover" aria-hidden />

      {/* Cover: opens first, from nearly closed */}
      <g className="lp-open-cover" aria-hidden>
        <path d={LEFT_COVER} fill="url(#lp-cover)" stroke={GOLD} strokeOpacity="0.55" strokeWidth="1" />
        <path d={RIGHT_COVER} fill="url(#lp-cover)" stroke={GOLD} strokeOpacity="0.55" strokeWidth="1" />
        <path d="M280 140V334" stroke={DEEP} strokeWidth="3" />
      </g>

      {/* Page block: stacked leaves give the book its thickness; follows the cover */}
      <g className="lp-open-pages" aria-hidden>
        {[10, 7, 4].map((dy, i) => (
          <g key={dy} transform={`translate(0 ${dy})`}>
            <path d={LEFT_PAGE} fill={['#CFC3A6', '#DDD3BB', '#E9E1CE'][i]} stroke="#BBAE8F" strokeOpacity="0.5" strokeWidth="0.6" />
            <path d={RIGHT_PAGE} fill={['#CFC3A6', '#DDD3BB', '#E9E1CE'][i]} stroke="#BBAE8F" strokeOpacity="0.5" strokeWidth="0.6" />
          </g>
        ))}
      </g>

      {/* Open pages */}
      <g className="lp-open-pages" aria-hidden>
        <path d={LEFT_PAGE} fill="url(#lp-page-l)" />
        <path d={RIGHT_PAGE} fill="url(#lp-page-r)" />
        <path d="M262 124C268 200 268 260 262 316L298 316C292 260 292 200 298 124Z" fill="url(#lp-gutter)" />
        <path d="M280 128V318" stroke="#9C8B66" strokeOpacity="0.55" strokeWidth="0.8" />
      </g>

      {/* Left page: heading, text and a geometry figure (appears as the pages spread) */}
      <g className="lp-open-content" aria-hidden>
        <text x="96" y="146" fontFamily={SERIF} fontSize="11" fontStyle="italic" fill={INK} fillOpacity="0.75">
          Chapter 3 · Geometry
        </text>
        <g stroke="#A99C7E" strokeOpacity="0.55" strokeWidth="2.2" strokeLinecap="round">
          {[164, 176, 188].map((y, i) => (
            <path key={y} d={textLine(94, i === 2 ? 210 : 252, y, 'l')} />
          ))}
          {[214, 226, 238, 250, 262].map((y, i) => (
            <path key={y} d={textLine(186, i === 4 ? 230 : 254, y, 'l')} />
          ))}
        </g>
        <g stroke={INK} strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="132" cy="238" r="34" strokeOpacity="0.55" />
          <path d="M104 257L160 257L132 204Z" strokeOpacity="0.8" />
          <path d="M132 204V257" strokeOpacity="0.35" strokeDasharray="2 3" />
          <path d="M114 257a18 18 0 0 0 -3 -9" stroke={GOLD} strokeWidth="1.6" />
        </g>
        <circle cx="132" cy="238" r="1.8" fill={INK} fillOpacity="0.7" />
      </g>

      {/* Right page: a formula, text and a plotted curve */}
      <g className="lp-open-content" aria-hidden>
        <text x="318" y="150" fontFamily={SERIF} fontSize="15" fontStyle="italic" fill={INK} fillOpacity="0.82">
          a² + b² = c²
        </text>
        <g stroke="#A99C7E" strokeOpacity="0.55" strokeWidth="2.2" strokeLinecap="round">
          {[170, 182].map((y, i) => (
            <path key={y} d={textLine(308, i === 1 ? 420 : 470, y, 'r')} />
          ))}
        </g>
        <g stroke={INK} strokeLinecap="round">
          <path d="M322 278H474M322 278V200" strokeOpacity="0.6" strokeWidth="1.1" />
          <path d="M346 278v3M370 278v3M394 278v3M418 278v3M442 278v3M322 254h-3M322 230h-3" strokeOpacity="0.45" />
          <path d="M346 200V278M370 200V278M394 200V278M418 200V278M442 200V278M322 254H474M322 230H474" strokeOpacity="0.07" />
        </g>
        <path d="M330 274C360 270 380 250 398 226S436 200 466 206" stroke={GOLD} strokeWidth="2" strokeLinecap="round" pathLength={1} strokeDasharray="1" className="lp-draw-late" />
        <g fill={IVORY} stroke={GOLD} strokeWidth="1.4">
          <circle cx="398" cy="226" r="3.2" className="lp-pop-late" style={{ animationDelay: '4.2s' }} />
          <circle cx="466" cy="206" r="3.2" className="lp-pop-late" style={{ animationDelay: '4.55s' }} />
        </g>
      </g>

      {/* Light rising from the gutter as the final spread is revealed */}
      {!reduced && (
        <ellipse cx="280" cy="206" rx="130" ry="120" fill="url(#lp-glow)" opacity="0" aria-hidden>
          <animate attributeName="opacity" values="0;0.6;0" keyTimes="0;0.3;1" begin={`${REVEAL}s`} dur="1.2s" fill="freeze" />
        </ellipse>
      )}

      {/* Two pages turn once, right to left, after the book opens */}
      {!reduced && TURNS.map((t) => <TurningPage key={t} begin={t} />)}

      {/* Ribbon bookmark */}
      <g className="lp-open-pages" aria-hidden>
        <path d="M288 312L288 368L295 360L302 368L302 306Z" fill={GOLD} />
        <path d="M288 312L302 306" stroke="#A9822F" strokeWidth="1" />
      </g>
    </svg>
  );
}
