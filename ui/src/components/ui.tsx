import { useState, type ReactNode } from "react";
import { hashscan } from "../lib/config";
import { fmtDuration, shortAddr } from "../lib/format";
import { useNow } from "../state/data";
import { Ic, type IconName } from "./Icons";

const AV_COLOURS = ["#12FF80", "#5FDDFF", "#FFB547", "#B79CFF", "#FF8FA3"];

/** 5x5 mirrored pattern from the address bytes, in the mock's palette. */
export function Avatar({ seed, size = 32 }: { seed: string; size?: number }) {
  const hex = seed.toLowerCase().replace(/^0x/, "").replace(/[^0-9a-f]/g, "").padEnd(40, "0");
  const colour = AV_COLOURS[parseInt(hex.slice(20, 24), 16) % AV_COLOURS.length];
  const cells: ReactNode[] = [];
  for (let y = 0; y < 5; y++)
    for (let x = 0; x < 3; x++) {
      if (parseInt(hex[1 + y * 3 + x], 16) % 2 === 0) continue;
      cells.push(<rect key={`${x}${y}`} x={x} y={y} width="1" height="1" />);
      if (x < 2) cells.push(<rect key={`m${x}${y}`} x={4 - x} y={y} width="1" height="1" />);
    }
  return (
    <svg className="av" width={size} height={size} viewBox="-1 -1 7 7" aria-hidden="true">
      <rect x="-1" y="-1" width="7" height="7" fill="#242424" />
      <g fill={colour}>{cells}</g>
    </svg>
  );
}

export function CopyBtn({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="ibtn"
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        });
      }}
    >
      <Ic name={done ? "check" : "copy"} size={15} />
    </button>
  );
}

export function ExtLink({ href, label = "Open on HashScan" }: { href: string; label?: string }) {
  return (
    <a className="ibtn" href={href} target="_blank" rel="noopener noreferrer" aria-label={label} title={label}>
      <Ic name="ext" size={15} />
    </a>
  );
}

export function TxLink({ hash }: { hash: string }) {
  return (
    <a className="link" href={hashscan.tx(hash)} target="_blank" rel="noopener noreferrer">
      {shortAddr(hash)}
    </a>
  );
}

export type Status = "Executed" | "Refused" | "Failed" | "Waiting" | "Flight";
export function St({ s, children }: { s: Status; children?: ReactNode }) {
  return <span className={`st st-${s}`}>{children ?? (s === "Flight" ? "In flight" : s)}</span>;
}

export function Countdown({ to, done = "0:00" }: { to: bigint | number; done?: string }) {
  const now = useNow(500);
  const left = Number(to) - now / 1000;
  return <span className="num">{left <= 0 ? done : fmtDuration(left)}</span>;
}

/** Time left, in the mock's words. */
export function TimeLeft({ to }: { to: bigint }) {
  const now = useNow(1000);
  const ms = Number(to) * 1000 - now;
  if (ms <= 0) return <>Expired</>;
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return <>{h ? `${h} h ${String(m).padStart(2, "0")} min left` : `${m} min ${String(s).padStart(2, "0")} s left`}</>;
}

export function Bar({ value, max }: { value: bigint; max: bigint }) {
  const pct = max === 0n ? (value > 0n ? 100 : 0) : Math.min(100, Number((value * 10_000n) / max) / 100);
  return (
    <div className={`bar ${pct > 80 ? "hi" : ""}`} role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
      <i style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Sk({ w = "100%", h }: { w?: number | string; h?: number }) {
  return <span className="sk" style={{ width: w, height: h }} />;
}

export function Empty({ icon = "inbox", title, children, card = false }: { icon?: IconName; title?: string; children?: ReactNode; card?: boolean }) {
  return (
    <div className={`${card ? "card " : ""}empty`}>
      <Ic name={icon} size={32} />
      {title && <b>{title}</b>}
      {children && <span>{children}</span>}
    </div>
  );
}

export function Note({ tone, icon = "alert", children }: { tone: "err" | "warn" | "info"; icon?: IconName; children: ReactNode }) {
  return (
    <div className={`note note-${tone}`}>
      <Ic name={icon} size={16} />
      <span>{children}</span>
    </div>
  );
}

export function TokIcon({ symbol, size }: { symbol: string; size?: number }) {
  const style = size ? { width: size, height: size, fontSize: Math.round(size * 0.45) } : undefined;
  return (
    <span className={`tok tok-${symbol}`} style={style}>
      {symbol === "HBAR" ? "ℏ" : symbol === "USDC" ? "$" : symbol.slice(0, 1)}
    </span>
  );
}
