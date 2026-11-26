import clsx from 'clsx';

/**
 * Editorial line illustration for the brand panel: an arched library window, a stack of
 * books and a progress line that draws in once on load. All strokes share one weight and
 * one baseline. Motion is decorative only and is disabled under prefers-reduced-motion.
 */
const GOLD = '#C5A15B';
const IVORY = '#F8F7F2';
const STROKE = 1.25;

// Progress points (x, y). The last point is the highlighted "today".
const POINTS: Array<[number, number]> = [
  [246, 196],
  [284, 170],
  [318, 182],
  [356, 138],
  [392, 148],
  [436, 92],
];
const linePath = POINTS.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
const areaPath = `${linePath} L436 236 L246 236 Z`;

export function LoginIllustration({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 480 280" fill="none" className={clsx('overflow-visible', className)} role="img" aria-label="Illustration: a library window, a stack of books and a rising progress line">
      <defs>
        <linearGradient id="li-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={GOLD} stopOpacity="0.16" />
          <stop offset="1" stopColor={GOLD} stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Slow orbit behind the chart */}
      <g className="origin-[340px_150px] animate-orbit motion-reduce:animate-none" aria-hidden>
        <circle cx="340" cy="150" r="118" stroke={GOLD} strokeOpacity="0.14" strokeWidth="1" strokeDasharray="2 7" />
        <circle cx="458" cy="150" r="3" fill={GOLD} fillOpacity="0.55" />
      </g>
      <circle cx="340" cy="150" r="78" stroke={IVORY} strokeOpacity="0.06" strokeWidth="1" aria-hidden />

      {/* Arched window */}
      <g stroke={GOLD} strokeWidth={STROKE} strokeLinecap="round" aria-hidden>
        <path d="M44 252V108a66 66 0 0 1 132 0v144" strokeOpacity="0.6" />
        <path d="M62 252V112a48 48 0 0 1 96 0v140" strokeOpacity="0.28" />
        <path d="M110 64v188M62 150h96M62 200h96" strokeOpacity="0.2" />
      </g>

      {/* Book stack, resting on the baseline */}
      <g strokeWidth={STROKE} aria-hidden>
        <rect x="196" y="232" width="200" height="20" rx="2.5" fill={IVORY} fillOpacity="0.05" stroke={IVORY} strokeOpacity="0.35" />
        <rect x="208" y="212" width="172" height="20" rx="2.5" fill={GOLD} fillOpacity="0.14" stroke={GOLD} strokeOpacity="0.7" />
        <path d="M222 232v20M372 212v20M226 212v20" stroke={IVORY} strokeOpacity="0.22" />
        <path d="M384 232v20" stroke={GOLD} strokeOpacity="0.4" />
      </g>

      {/* Chart axis and gridlines */}
      <g stroke={IVORY} strokeWidth="1" aria-hidden>
        <path d="M246 236H448" strokeOpacity="0.14" />
        <path d="M246 188H448M246 140H448M246 92H448" strokeOpacity="0.06" />
      </g>

      {/* Area wash and progress line */}
      <path d={areaPath} fill="url(#li-area)" className="animate-fade-in [animation-delay:900ms]" aria-hidden />
      <path
        d={linePath}
        pathLength={1}
        strokeDasharray="1"
        stroke={GOLD}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="animate-draw"
        aria-hidden
      />
      <g aria-hidden>
        {POINTS.slice(0, -1).map(([x, y], i) => (
          <circle
            key={x}
            cx={x}
            cy={y}
            r="4"
            fill="#123E35"
            stroke={GOLD}
            strokeWidth="1.5"
            className="animate-pop"
            style={{ transformOrigin: `${x}px ${y}px`, animationDelay: `${450 + i * 230}ms` }}
          />
        ))}
        <g className="animate-pop" style={{ transformOrigin: '436px 92px', animationDelay: '1650ms' }}>
          <circle cx="436" cy="92" r="11" fill={GOLD} fillOpacity="0.16" />
          <circle cx="436" cy="92" r="5.5" fill={GOLD} />
        </g>
      </g>

      <path d="M24 252H456" stroke={IVORY} strokeOpacity="0.2" strokeWidth="1" aria-hidden />
    </svg>
  );
}
