import { useEffect, useRef } from "react";

const CAP = 30;

/** Live key index last drawn per agent, so a key that changed since the last visit grows in. */
const seen = new Map<number, bigint>();

/**
 * One mark per key the agent has used, newest on the right, and the live key highlighted.
 * `used` holds the key indices found in the history already loaded; `live` is the agent's current index.
 * Only the most recent marks are drawn; the sentence gives the full count when there are more.
 */
export function Lifeline({ id, name, used, live }: { id: number; name: string; used: bigint[]; live: bigint }) {
  const prev = useRef(seen.get(id));
  const fresh = prev.current !== undefined && prev.current < live;
  useEffect(() => {
    seen.set(id, live);
  }, [id, live]);

  const past = [...new Set(used.filter((i) => i < live).map(String))].map(BigInt).sort((a, b) => (a < b ? -1 : 1)).slice(-(CAP - 1));
  const n = past.length + 1;
  const total = Number(live);
  const marks = past.map((idx, i) => (
    <rect key={idx.toString()} className="m" x={i * 12 + 4} y="9" width="4" height="14" rx="2" opacity={(0.16 + (0.6 * i) / n).toFixed(2)} />
  ));
  const x = (n - 1) * 12 + 4;
  const keyWord = (k: number) => `${k} key${k === 1 ? "" : "s"}`;
  return (
    <div className="life">
      <svg viewBox={`0 0 ${n * 12 + 2} 30`} preserveAspectRatio="xMaxYMid meet" role="img" aria-label={`${name} has used ${keyWord(total)}. Key ${total + 1} is live.`}>
        {marks}
        <rect className="halo" x={x - 5} y="1" width="14" height="28" rx="7" />
        <rect key={live.toString()} className={`lv ${fresh ? "enter" : ""}`} x={x} y="4" width="4" height="22" rx="2" />
      </svg>
      <p>
        {total > past.length ? `${keyWord(total)} used so far${past.length ? `, the latest ${past.length} shown` : ""}. ` : ""}
        One mark for each key. A new one takes over after every action.
      </p>
    </div>
  );
}
