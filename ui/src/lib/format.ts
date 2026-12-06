import { formatUnits, parseUnits } from "viem";

export class AmountError extends Error {
  override name = "AmountError";
}

function group(int: string): string {
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function fmtAmount(v: bigint, decimals: number, maxFraction = 4): string {
  const neg = v < 0n;
  const s = formatUnits(neg ? -v : v, decimals);
  const [i, f = ""] = s.split(".");
  let frac = f.slice(0, maxFraction).replace(/0+$/, "");
  if (!frac && f && /[1-9]/.test(f) && i === "0")
    return `${neg ? "-" : ""}<${maxFraction > 0 ? `0.${"0".repeat(maxFraction - 1)}1` : "1"}`;
  return `${neg ? "-" : ""}${group(i)}${frac ? "." + frac : ""}`;
}

export function fmtUsd(base6: bigint): string {
  const cents = base6 / 10_000n;
  const i = cents / 100n;
  const c = (cents % 100n).toString().padStart(2, "0");
  return `$${group(i.toString())}.${c}`;
}

export function parseAmount(input: string, decimals: number): bigint {
  const t = input.trim().replace(/,/g, "");
  if (!t) throw new AmountError("Enter an amount.");
  if (!/^\d*\.?\d*$/.test(t) || t === ".") throw new AmountError("Enter a number.");
  const frac = t.split(".")[1] ?? "";
  if (frac.length > decimals) throw new AmountError(`At most ${decimals} decimals.`);
  return parseUnits(t, decimals);
}

export function shortAddr(a: string, lead = 6, tail = 4): string {
  return a.length <= lead + tail + 1 ? a : `${a.slice(0, lead)}…${a.slice(-tail)}`;
}

export function fmtTime(sec: bigint | number): string {
  const d = new Date(Number(sec) * 1000);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function fmtAgo(sec: bigint | number, nowMs = Date.now()): string {
  const s = Math.max(0, Math.round(nowMs / 1000 - Number(sec)));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.ceil(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${m}:${String(r).padStart(2, "0")}`;
}

export function errText(e: unknown): string {
  if (e && typeof e === "object") {
    const short = (e as { shortMessage?: unknown }).shortMessage;
    if (typeof short === "string" && short) return short;
    const msg = (e as { message?: unknown }).message;
    if (typeof msg === "string" && msg) return msg;
  }
  return String(e);
}
