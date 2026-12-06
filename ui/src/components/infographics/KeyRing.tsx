import type { CSSProperties } from "react";

/* A ring of eight keys. The key at the top signs once, retires, and the next takes its place.
   The static classes are the still frame shown under reduced motion; the CSS in mock.css adds the turn. */
export function KeyRing() {
  const keys = Array.from({ length: 8 }, (_, i) => {
    const th = i * 45;
    const r = (th * Math.PI) / 180;
    const x = 120 + 84 * Math.sin(r);
    const y = 120 - 84 * Math.cos(r);
    const st = i === 0 ? "live" : i >= 5 ? "used" : "";
    return (
      <g key={i} transform={`translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${th})`}>
        <g className={`kr-k ${st}`} style={{ "--d": `${2 * i - 16}s` } as CSSProperties}>
          <circle className="bow" cx="0" cy="-4" r="7" stroke="currentColor" strokeWidth="2" />
          <path d="M0 3v15M0 11h5M0 15.5h4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </g>
      </g>
    );
  });
  return (
    <figure className="ig ig-ring">
      <svg viewBox="0 0 240 240" role="img" aria-label="A ring of keys. The key at the top signs once, retires, and the next key takes its place.">
        <circle cx="120" cy="120" r="84" fill="none" stroke="#e2d9c9" strokeWidth="1.5" />
        <circle className="kr-pulse" cx="120" cy="32" r="14" fill="none" stroke="#26503a" strokeWidth="1.5" />
        <g className="kr-spin">{keys}</g>
        <circle cx="120" cy="120" r="26" fill="none" stroke="#cfc4b0" strokeWidth="1.2" strokeDasharray="2 3" />
        <path d="M110 121l7 7 14-15" fill="none" stroke="#26503a" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <figcaption>Every key is used once.</figcaption>
    </figure>
  );
}
