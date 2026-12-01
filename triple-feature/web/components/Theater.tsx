"use client";

import { motion, useReducedMotion } from "motion/react";
import { useSyncExternalStore, type ReactNode } from "react";

const wide = () => window.matchMedia("(min-width: 768px)").matches;
const onResize = (cb: () => void) => {
  window.addEventListener("resize", cb);
  return () => window.removeEventListener("resize", cb);
};

/**
 * A theater seen from the seats. Closed: the curtain is drawn, lit by a spotlight, and the page sits on it.
 * Open: the curtains part (3D: they fold up toward the sides and swing back a little) and the page plays on the
 * screen behind them. `backdrop` is projected under the page (a film's still on its pick page).
 */
export function Theater({ open, backdrop, children }: { open: boolean; backdrop?: ReactNode; children: ReactNode }) {
  return (
    <div className={`theater ${open ? "is-open" : ""}`}>
      <div className="hall" aria-hidden />
      <div className="beam" aria-hidden />

      {open ? (
        <div className="screen">
          <div className="screen-backdrop">{backdrop}</div>
          {/* waits for the curtains to clear before the first frame shows */}
          <motion.div className="screen-scroll" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 1.3, duration: 0.8 }}>
            {children}
          </motion.div>
        </div>
      ) : null}

      <div className="curtains" aria-hidden>
        <Curtain side="left" open={open} />
        <Curtain side="right" open={open} />
      </div>
      <div className="spot" aria-hidden />
      <div className="valance" aria-hidden />
      <Seats />
      <div className="grain" aria-hidden />

      {!open && <div className="stage-front">{children}</div>}
    </div>
  );
}

function Curtain({ side, open }: { side: "left" | "right"; open: boolean }) {
  const reduced = useReducedMotion();
  const isWide = useSyncExternalStore(onResize, wide, () => true);
  const s = side === "left" ? 1 : -1;
  // Bunched width when open: a sliver on phones (the screen needs the room), a fuller drape on desktop
  const bunch = isWide ? 0.15 : 0.08;
  return (
    <motion.div
      className={`curtain curtain-${side}`}
      initial={false}
      animate={
        open
          ? { scaleX: bunch, rotateY: s * 14, skewY: [0, s * -1.5, 0] }
          : { scaleX: 1, rotateY: 0, skewY: [0, s * 1, 0] }
      }
      transition={reduced ? { duration: 0 } : { duration: open ? 2.6 : 1.7, ease: [0.72, 0, 0.24, 1] }}
    >
      <div className="folds" />
      {/* the gathered side reads darker: folds pressed together catch less light */}
      <motion.div className="gather" initial={false} animate={{ opacity: open ? 1 : 0 }} transition={{ duration: reduced ? 0 : 2.2 }} />
    </motion.div>
  );
}

/**
 * Three rows of seat backs in front of you, drawn in perspective toward the screen: each back is extruded (its padded
 * top and the side facing the middle show, more so toward the edges), shaded like rounded velvet, and lit along the
 * top by the screen. The art is wider than a phone: a phone sees the middle seats close up, a desktop the whole row.
 */
const VP_X = 700; // the screen's center: seat depth recedes toward it
type Tone = "near" | "far";
type Row = { spacing: number; w: number; top: number; depth: number; tone: Tone };
const ROWS: Row[] = [
  { spacing: 100, w: 90, top: 64, depth: 9, tone: "far" },
  { spacing: 122, w: 110, top: 102, depth: 13, tone: "far" },
  { spacing: 150, w: 136, top: 150, depth: 19, tone: "near" },
];
const BOTTOM = 330; // below the frame: only the tops of the backs are ever in view

const backPath = (l: number, top: number, w: number) => {
  const r = l + w;
  const rad = w * 0.3;
  return `M${l} ${BOTTOM} L${l} ${top + rad} Q${l} ${top} ${l + rad} ${top - 2} L${r - rad} ${top - 2} Q${r} ${top} ${r} ${top + rad} L${r} ${BOTTOM} Z`;
};

function Seat({ cx, row }: { cx: number; row: Row }) {
  const { w, top, depth, tone } = row;
  const l = cx - w / 2;
  const back = backPath(l, top, w);
  // The far side of the back shifts toward the middle and up (the vanishing point is the screen)
  const dx = ((VP_X - cx) / VP_X) * depth * 1.1;
  const dy = depth * 0.6;
  const steps = 7;
  const pad = w * 0.07;
  return (
    <g>
      {/* thickness: copies stepping back toward the screen */}
      {Array.from({ length: steps }, (_, i) => steps - i).map((i) => (
        <path key={i} d={back} transform={`translate(${(dx * i) / steps} ${(-dy * i) / steps})`} fill={`url(#seat-ext-${tone})`} />
      ))}
      <path d={back} fill={`url(#seat-velvet-${tone})`} />
      <path d={back} fill="url(#seat-shade)" />
      {/* padded roll along the top, with a seam under it */}
      <rect x={l + pad} y={top + pad * 0.6} width={w - pad * 2} height={w * 0.2} rx={w * 0.1} fill="url(#seat-roll)" />
      <path d={`M${l + pad * 1.4} ${top + pad * 0.6 + w * 0.22} H${l + w - pad * 1.4}`} stroke="#000" strokeOpacity="0.55" strokeWidth="2" />
      {/* tufted panel */}
      <rect x={l + w * 0.2} y={top + w * 0.36} width={w * 0.6} height={BOTTOM} rx={w * 0.08} fill="none" stroke="#000" strokeOpacity="0.4" strokeWidth="2" />
      <path d={back} fill="none" stroke="url(#seat-rim)" strokeWidth="1.2" />
    </g>
  );
}

function Arm({ cx, row }: { cx: number; row: Row }) {
  const { w, top, depth, tone } = row;
  const aw = w * 0.13;
  const at = top + w * 0.62;
  const dx = ((VP_X - cx) / VP_X) * depth * 1.1;
  const dy = depth * 0.7;
  const box = `M${cx - aw / 2} ${BOTTOM} V${at + 6} Q${cx - aw / 2} ${at} ${cx} ${at} Q${cx + aw / 2} ${at} ${cx + aw / 2} ${at + 6} V${BOTTOM} Z`;
  return (
    <g>
      {[4, 3, 2, 1].map((i) => (
        <path key={i} d={box} transform={`translate(${(dx * i) / 4} ${(-dy * i) / 4})`} fill={`url(#seat-ext-${tone})`} />
      ))}
      <path d={box} fill="#0b0304" stroke="url(#seat-rim)" strokeWidth="1" />
    </g>
  );
}

function Seats() {
  return (
    <svg className="seats" viewBox="0 0 1400 280" preserveAspectRatio="xMidYMax slice" aria-hidden>
      <defs>
        {/* rounded velvet: dark at the sides, fuller in the middle */}
        <linearGradient id="seat-velvet-near" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#100306" />
          <stop offset="0.22" stopColor="#3f0b15" />
          <stop offset="0.5" stopColor="#5c1220" />
          <stop offset="0.78" stopColor="#3f0b15" />
          <stop offset="1" stopColor="#0c0204" />
        </linearGradient>
        <linearGradient id="seat-velvet-far" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#090203" />
          <stop offset="0.25" stopColor="#2a070e" />
          <stop offset="0.5" stopColor="#3b0c15" />
          <stop offset="0.75" stopColor="#2a070e" />
          <stop offset="1" stopColor="#070102" />
        </linearGradient>
        {/* the depth faces: the top catches the screen light, the side falls into shadow */}
        <linearGradient id="seat-ext-near" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#4a1c1c" />
          <stop offset="0.12" stopColor="#2c0b0f" />
          <stop offset="0.45" stopColor="#120305" />
          <stop offset="1" stopColor="#050101" />
        </linearGradient>
        <linearGradient id="seat-ext-far" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#371614" />
          <stop offset="0.14" stopColor="#260a0d" />
          <stop offset="0.5" stopColor="#0b0203" />
          <stop offset="1" stopColor="#030001" />
        </linearGradient>
        <linearGradient id="seat-shade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffdcae" stopOpacity="0.05" />
          <stop offset="0.18" stopColor="#ffdcae" stopOpacity="0" />
          <stop offset="0.55" stopColor="#000" stopOpacity="0.35" />
          <stop offset="1" stopColor="#000" stopOpacity="0.85" />
        </linearGradient>
        <linearGradient id="seat-roll" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffdcae" stopOpacity="0.06" />
          <stop offset="0.5" stopColor="#ffdcae" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.35" />
        </linearGradient>
        <linearGradient id="seat-rim" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: "var(--rim-light)", stopOpacity: 0.28 }} />
          <stop offset="0.3" style={{ stopColor: "var(--rim-light)", stopOpacity: 0 }} />
        </linearGradient>
        {/* velvet nap: fine noise darkening the fabric unevenly, so it reads matte instead of smooth plastic */}
        <filter id="velvet" x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency="1.1" numOctaves="2" seed="4" result="noise" />
          <feColorMatrix in="noise" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -0.9 0.55" result="speckle" />
          <feComposite in="speckle" in2="SourceAlpha" operator="in" result="nap" />
          <feMerge>
            <feMergeNode in="SourceGraphic" />
            <feMergeNode in="nap" />
          </feMerge>
        </filter>
        <linearGradient id="row-shadow" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.75" />
        </linearGradient>
      </defs>
      {ROWS.map((row, r) => {
        const n = Math.ceil(VP_X / row.spacing) + 1;
        const xs = Array.from({ length: n * 2 + 1 }, (_, i) => VP_X + (i - n) * row.spacing + (r % 2 ? row.spacing / 2 : 0));
        // seats further from the middle first, so nearer-the-middle seats overlap their extruded sides correctly
        const order = [...xs].sort((a, b) => Math.abs(b - VP_X) - Math.abs(a - VP_X));
        return (
          <g key={r} filter="url(#velvet)">
            {order.map((cx) => (
              <Seat key={cx} cx={cx} row={row} />
            ))}
            {order.map((cx) => (
              <Arm key={`a${cx}`} cx={cx + row.spacing / 2} row={row} />
            ))}
            {/* the next row forward stands in this row's shadow */}
            {r < ROWS.length - 1 && <rect x="0" y={ROWS[r + 1].top - 30} width="1400" height={BOTTOM} fill="url(#row-shadow)" />}
          </g>
        );
      })}
    </svg>
  );
}
