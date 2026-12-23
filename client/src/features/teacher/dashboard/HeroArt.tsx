/*
 * Hero still life for the teacher dashboard: a desk by a tall window in late-afternoon light.
 * A brass lamp, a pencil cup, a stack of books with reading glasses, a mug of tea and a potted
 * plant. Hand-built SVG in the portal palette only (forest, teal, ivory, champagne gold, mint);
 * decorative, so it is hidden from assistive technology. The only motion is the tea's steam,
 * which stops under prefers-reduced-motion.
 */

const P = {
  forest: "#062D29",
  deep: "#0B4F45",
  teal: "#087F6B",
  tealSoft: "#2E9A82",
  mint: "#D9F0E7",
  ivory: "#F7F3EA",
  paper: "#EFE6D2",
  gold: "#D5A84B",
  goldLight: "#F1D9A0",
  brass: "#B08A3E",
};

/** A leaf from (x0,y0) to (x1,y1), `w` wide at its middle, bowed by `bend` (-1..1). */
function leaf(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  w: number,
  bend = 0,
) {
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const bx = mx + nx * bend * len * 0.18;
  const by = my + ny * bend * len * 0.18;
  const a = `${(bx + nx * w).toFixed(1)} ${(by + ny * w).toFixed(1)}`;
  const b = `${(bx - nx * w).toFixed(1)} ${(by - ny * w).toFixed(1)}`;
  return {
    blade: `M${x0} ${y0} Q${a} ${x1} ${y1} Q${b} ${x0} ${y0}Z`,
    rib: `M${x0} ${y0} Q${bx.toFixed(1)} ${by.toFixed(1)} ${x1} ${y1}`,
  };
}

const LEAVES: Array<{
  to: [number, number];
  w: number;
  bend: number;
  fill: string;
  o?: number;
}> = [
  { to: [344, 92], w: 9, bend: -0.5, fill: "#1C6B55" },
  { to: [356, 70], w: 10, bend: -0.25, fill: P.tealSoft },
  { to: [386, 54], w: 11, bend: 0.1, fill: "#3FA287" },
  { to: [414, 62], w: 10, bend: 0.35, fill: P.tealSoft },
  { to: [440, 88], w: 9, bend: 0.55, fill: "#1C6B55" },
  { to: [372, 82], w: 8, bend: -0.1, fill: P.mint, o: 0.85 },
  { to: [404, 86], w: 8, bend: 0.2, fill: "#8FD1BA", o: 0.9 },
];

export function HeroArt({ className }: { className?: string }) {
  const stem: [number, number] = [392, 172];
  return (
    <svg
      viewBox="0 0 480 280"
      preserveAspectRatio="xMaxYMax meet"
      aria-hidden
      focusable="false"
      className={className}
    >
      <defs>
        <linearGradient id="ha-pane" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={P.mint} stopOpacity="0.16" />
          <stop offset="1" stopColor={P.mint} stopOpacity="0.03" />
        </linearGradient>
        <linearGradient id="ha-beam" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={P.ivory} stopOpacity="0.1" />
          <stop offset="1" stopColor={P.ivory} stopOpacity="0" />
        </linearGradient>
        <linearGradient id="ha-cone" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={P.goldLight} stopOpacity="0.32" />
          <stop offset="1" stopColor={P.gold} stopOpacity="0" />
        </linearGradient>
        <radialGradient id="ha-pool" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor={P.gold} stopOpacity="0.34" />
          <stop offset="1" stopColor={P.gold} stopOpacity="0" />
        </radialGradient>
        <linearGradient id="ha-desk" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#0C3A34" />
          <stop offset="1" stopColor="#05231F" />
        </linearGradient>
        <linearGradient id="ha-pot" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#E8DEC8" />
          <stop offset="0.6" stopColor="#D8CBAE" />
          <stop offset="1" stopColor="#B9AA88" />
        </linearGradient>
        <linearGradient id="ha-mug" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor={P.ivory} />
          <stop offset="1" stopColor="#D9CFBA" />
        </linearGradient>
      </defs>

      {/* Window with arched top and the light it throws onto the desk. */}
      <g>
        <path d="M300 176V60a70 70 0 0 1 140 0v116Z" fill="url(#ha-pane)" />
        <path
          d="M300 176V60a70 70 0 0 1 140 0v116Z"
          fill="none"
          stroke={P.mint}
          strokeOpacity="0.16"
          strokeWidth="3"
        />
        <path
          d="M370 -10v186M300 98h140"
          stroke={P.mint}
          strokeOpacity="0.14"
          strokeWidth="2.5"
        />
        <path
          d="M292 176h156"
          stroke={P.mint}
          strokeOpacity="0.2"
          strokeWidth="4"
          strokeLinecap="round"
        />
        <path d="M300 178h140l-36 42H226Z" fill="url(#ha-beam)" />
      </g>

      {/* Framed print on the wall. */}
      <g>
        <rect
          x="34"
          y="30"
          width="72"
          height="54"
          rx="3"
          fill="#0A3C35"
          stroke={P.gold}
          strokeOpacity="0.55"
          strokeWidth="2"
        />
        <rect
          x="41"
          y="37"
          width="58"
          height="40"
          rx="1.5"
          fill={P.paper}
          opacity="0.92"
        />
        <path
          d="M41 70c10-9 18-13 26-8s14 1 20-5 9-3 12-1v21H41Z"
          fill={P.teal}
          opacity="0.75"
        />
        <path d="M41 77c12-6 22-8 34-4s16 0 24-3v7H41Z" fill={P.deep} />
        <circle cx="84" cy="49" r="5" fill={P.gold} opacity="0.9" />
      </g>

      {/* Lamp light: a cone and a warm pool on the desk. */}
      <ellipse cx="176" cy="222" rx="118" ry="16" fill="url(#ha-pool)" />
      <path d="M138 126 176 110 252 220H104Z" fill="url(#ha-cone)" />

      {/* Desk. */}
      <rect x="0" y="220" width="480" height="60" fill="url(#ha-desk)" />
      <path d="M0 220.5h480" stroke={P.ivory} strokeOpacity="0.14" />
      <path d="M0 229h480" stroke="#000" strokeOpacity="0.18" />

      {/* Brass lamp. */}
      <g>
        <ellipse cx="74" cy="221" rx="30" ry="4" fill="#000" opacity="0.28" />
        <path d="M50 220c0-6 10-9 24-9s24 3 24 9Z" fill="#0F2E2A" />
        <path
          d="M54 216c4-2 11-3 20-3"
          stroke={P.goldLight}
          strokeOpacity="0.35"
          strokeWidth="1.5"
          fill="none"
        />
        <path
          d="M74 212 98 140 150 116"
          stroke={P.brass}
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
        <path
          d="M74 212 98 140 150 116"
          stroke={P.goldLight}
          strokeOpacity="0.35"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
        <circle cx="98" cy="140" r="5" fill={P.brass} />
        <circle cx="74" cy="212" r="4" fill={P.brass} />
        <path d="M138 104 166 94 190 124 140 140Z" fill={P.gold} />
        <path
          d="M140 140 190 124"
          stroke={P.goldLight}
          strokeWidth="3"
          strokeLinecap="round"
        />
        <path d="M138 104 166 94 170 99 144 110Z" fill="#fff" opacity="0.18" />
        <circle cx="166" cy="134" r="5" fill={P.goldLight} />
      </g>

      {/* Pencil cup. */}
      <g>
        <ellipse
          cx="128"
          cy="221"
          rx="14"
          ry="2.5"
          fill="#000"
          opacity="0.25"
        />
        <path
          d="M120 170 115 150M128 168 129 144M135 170 142 152"
          strokeWidth="3.5"
          strokeLinecap="round"
          fill="none"
          stroke={P.paper}
        />
        <path
          d="M115 150 114 146M129 144 129 140M142 152 143.5 148"
          strokeWidth="3.5"
          strokeLinecap="round"
          stroke={P.forest}
        />
        <path
          d="M120 170 117.5 160"
          strokeWidth="3.5"
          strokeLinecap="round"
          stroke={P.gold}
        />
        <path
          d="M135 170 138.5 161"
          strokeWidth="3.5"
          strokeLinecap="round"
          stroke={P.teal}
        />
        <rect x="114" y="166" width="28" height="54" rx="4" fill={P.deep} />
        <rect
          x="114"
          y="166"
          width="9"
          height="54"
          rx="4"
          fill="#fff"
          opacity="0.06"
        />
        <path
          d="M114 176h28"
          stroke={P.gold}
          strokeOpacity="0.55"
          strokeWidth="1.5"
        />
      </g>

      {/* Book stack with reading glasses. */}
      <g>
        <ellipse cx="222" cy="221" rx="62" ry="3" fill="#000" opacity="0.3" />
        {/* bottom: teal */}
        <rect x="164" y="198" width="118" height="22" rx="2.5" fill={P.teal} />
        <rect x="266" y="200" width="14" height="18" rx="1" fill={P.ivory} />
        <path
          d="M266 204h14M266 208h14M266 212h14"
          stroke="#CFC4AC"
          strokeWidth="0.8"
        />
        <path
          d="M172 198v22M178 198v22"
          stroke={P.goldLight}
          strokeOpacity="0.6"
          strokeWidth="1.5"
        />
        {/* middle: paper */}
        <rect x="174" y="180" width="100" height="18" rx="2.5" fill={P.paper} />
        <rect x="174" y="180" width="12" height="18" rx="2" fill={P.gold} />
        <path
          d="M196 189h40"
          stroke="#B9AD92"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        {/* top: deep forest */}
        <rect x="168" y="164" width="108" height="16" rx="2.5" fill="#0E5E52" />
        <rect x="262" y="166" width="12" height="12" rx="1" fill={P.ivory} />
        <path d="M262 170h12M262 174h12" stroke="#CFC4AC" strokeWidth="0.8" />
        <path
          d="M180 172h46"
          stroke={P.gold}
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <path d="M168 168.5h94" stroke="#fff" strokeOpacity="0.1" />
        {/* glasses */}
        <g fill="none" stroke={P.ivory} strokeWidth="2" strokeLinecap="round">
          <ellipse cx="206" cy="158" rx="10" ry="5.5" />
          <ellipse cx="232" cy="158" rx="10" ry="5.5" />
          <path d="M216 157.5q3-3 6 0M196 157l-8 6M242 157l8 5" />
        </g>
        <ellipse
          cx="206"
          cy="158"
          rx="8"
          ry="3.8"
          fill={P.mint}
          opacity="0.12"
        />
        <ellipse
          cx="232"
          cy="158"
          rx="8"
          ry="3.8"
          fill={P.mint}
          opacity="0.12"
        />
      </g>

      {/* Mug of tea with steam. */}
      <g>
        <ellipse cx="312" cy="221" rx="20" ry="3" fill="#000" opacity="0.28" />
        <path
          d="M326 196c11 0 11 16 0 16"
          stroke={P.paper}
          strokeWidth="4"
          fill="none"
        />
        <rect
          x="298"
          y="188"
          width="30"
          height="32"
          rx="5"
          fill="url(#ha-mug)"
        />
        <ellipse cx="313" cy="189" rx="15" ry="3" fill="#C9BDA3" />
        <ellipse cx="313" cy="189.5" rx="12" ry="2" fill="#8A6A2E" />
        <path
          d="M304 202h18"
          stroke={P.teal}
          strokeWidth="3"
          strokeLinecap="round"
          opacity="0.85"
        />
        <g
          className="t-steam"
          fill="none"
          stroke={P.ivory}
          strokeWidth="2"
          strokeLinecap="round"
        >
          <path d="M308 180c-4-6 4-9 0-16" />
          <path d="M318 178c-4-6 4-9 0-15" />
        </g>
      </g>

      {/* Potted plant. */}
      <g>
        {LEAVES.map((l, i) => {
          const { blade, rib } = leaf(
            stem[0],
            stem[1],
            l.to[0],
            l.to[1],
            l.w,
            l.bend,
          );
          return (
            <g key={i} opacity={l.o ?? 1}>
              <path d={blade} fill={l.fill} />
              <path
                d={rib}
                stroke={P.forest}
                strokeOpacity="0.35"
                strokeWidth="1"
                fill="none"
              />
            </g>
          );
        })}
        <ellipse cx="392" cy="221" rx="30" ry="3.5" fill="#000" opacity="0.3" />
        <path d="M368 178h48l-6 42h-36Z" fill="url(#ha-pot)" />
        <rect x="364" y="172" width="56" height="10" rx="2.5" fill="#EFE6D2" />
        <path
          d="M371 196h42"
          stroke={P.gold}
          strokeOpacity="0.7"
          strokeWidth="1.5"
        />
      </g>

      {/* Loose sheet and pencil at the front of the desk. */}
      <g>
        <path
          d="M206 236 286 232 296 250 214 256Z"
          fill={P.ivory}
          opacity="0.92"
        />
        <path
          d="M222 240l52-2.5M224 245l56-2.8M226 250l40-2"
          stroke="#BFB49B"
          strokeWidth="1"
        />
        <path
          d="M300 246 352 238"
          stroke={P.gold}
          strokeWidth="4"
          strokeLinecap="round"
        />
        <path
          d="M352 238 358 237"
          stroke={P.paper}
          strokeWidth="4"
          strokeLinecap="round"
        />
        <path
          d="M300 246 296 246.6"
          stroke={P.forest}
          strokeWidth="4"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}
