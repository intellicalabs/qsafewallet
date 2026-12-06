import { useNow } from "../../state/data";

export type ActionPhase = "seal" | "wait" | "turn";

const RING = 226.2;

/**
 * The picture at the top of the progress sheet: the sealed promise, the wait ring, then the key turning.
 * The ring follows the real wait: `readyAt` from the signer's events when known, else the commit time plus
 * the account's wait, else a full ring. Under reduced motion it steps instead of sliding.
 */
export function ActionPicture({ phase, readyAt, committedAt, waitSecs }: { phase: ActionPhase; readyAt?: bigint; committedAt?: number; waitSecs: number }) {
  const now = useNow(phase === "wait" ? 250 : 60_000);
  const total = Math.max(1, waitSecs) * 1000;
  const left = readyAt !== undefined ? Number(readyAt) * 1000 - now : committedAt !== undefined ? committedAt + total - now : total;
  const frac = Math.min(1, Math.max(0, 1 - left / total));
  const say = phase === "seal" ? "Your action is sealed." : phase === "wait" ? "Waiting before it is opened." : "Your key has turned to the next one.";
  return (
    <div className="pg">
      <svg viewBox="0 0 88 88" role="img" aria-label={say}>
        {phase === "seal" ? (
          <>
            <g className="pg-seal">
              <circle cx="44" cy="44" r="32" fill="#dfe8dc" stroke="#26503a" strokeWidth="1.5" />
              <circle cx="44" cy="44" r="25" fill="none" stroke="#26503a" strokeWidth="1" strokeDasharray="2 2.6" />
            </g>
            <path className="pg-check" pathLength={24} d="M34 44.5l7 7 13-14" fill="none" stroke="#26503a" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          </>
        ) : phase === "wait" ? (
          <>
            <circle cx="44" cy="44" r="36" fill="none" stroke="#e2d9c9" strokeWidth="3" />
            <circle className="pg-ring" cx="44" cy="44" r="36" fill="none" stroke="#26503a" strokeWidth="3" strokeLinecap="round" style={{ strokeDashoffset: (RING * frac).toFixed(1) }} />
            <circle cx="44" cy="44" r="20" fill="#dfe8dc" />
            <path d="M37 44.5l5 5 9-10" fill="none" stroke="#26503a" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </>
        ) : (
          <>
            <circle className="pg-next" cx="44" cy="44" r="36" fill="none" stroke="#26503a" strokeWidth="1.5" />
            <g className="pg-key">
              <circle cx="32" cy="44" r="9" fill="#26503a" />
              <path d="M41 44h22M57 44v6M62 44v4" fill="none" stroke="#26503a" strokeWidth="2.4" strokeLinecap="round" />
            </g>
          </>
        )}
      </svg>
    </div>
  );
}
