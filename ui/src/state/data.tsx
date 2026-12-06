import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Address, PublicClient } from "viem";
import { HBAR, hederaTestnet as net, quote, readAccount, readHistory, type AccountState, type HistoryItem } from "@rkw/core";
import { useApp } from "./app";
import { useKeys } from "./keys";
import { AUDIT_POLL_MS, FEE_IDLE_POLL_MS, FEE_POLL_MS, POLL_MS, PRICE_POLL_MS } from "../lib/config";
import { BALANCE_TOKENS } from "../lib/tokens";
import { errText } from "../lib/format";
import { readAudit, type AuditEntry } from "../lib/mirror";

/** Pool price of one HBAR, in USDC base units. */
const ONE_HBAR = 100_000_000n;

type Errors = { account?: string; history?: string; price?: string; feePayer?: string; audit?: string };

type DataCtx = {
  account: AccountState | null;
  history: HistoryItem[] | null;
  hbarPrice: bigint | null;
  feePayerWei: bigint | null;
  audit: Map<string, AuditEntry>;
  errors: Errors;
  updatedAt: number | null;
  refresh(): void;
};

const Ctx = createContext<DataCtx | null>(null);

export function DataProvider({ children }: { children: ReactNode }) {
  const { config, hedera } = useApp();
  const { feePayer } = useKeys();
  const [account, setAccount] = useState<AccountState | null>(null);
  const [history, setHistory] = useState<HistoryItem[] | null>(null);
  const [hbarPrice, setHbarPrice] = useState<bigint | null>(null);
  const [audit, setAudit] = useState<Map<string, AuditEntry>>(new Map());
  const [errors, setErrors] = useState<Errors>({});
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const inFlight = useRef(false);
  const priceAt = useRef(0);
  const feeAddr = feePayer?.address ?? null;

  const again = useRef(false);
  const tick = useCallback(async (): Promise<void> => {
    // A refresh asked for while a read runs, such as the one after an action ends, runs once more after it.
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    try {
      const wantPrice = Date.now() - priceAt.current >= PRICE_POLL_MS;
      const [a, h, p] = await Promise.allSettled([
        readAccount(hedera, config.account, BALANCE_TOKENS),
        readHistory(config.mirrorUrl, config.account),
        wantPrice ? quote(hedera, HBAR, net.usdc, ONE_HBAR) : Promise.resolve(null),
      ]);
      const next: Errors = {};
      if (a.status === "fulfilled") setAccount(a.value);
      else next.account = errText(a.reason);
      if (h.status === "fulfilled") setHistory(h.value);
      else next.history = errText(h.reason);
      if (p.status === "fulfilled") {
        if (p.value !== null) {
          setHbarPrice(p.value);
          priceAt.current = Date.now();
        }
      } else next.price = errText(p.reason);
      setErrors((prev) => ({ ...next, price: wantPrice ? next.price : prev.price, audit: prev.audit, feePayer: prev.feePayer }));
      if (a.status === "fulfilled") setUpdatedAt(Date.now());
    } finally {
      inFlight.current = false;
    }
    if (again.current) {
      again.current = false;
      await tick();
    }
  }, [hedera, config.account, config.mirrorUrl]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Polling stops while the tab is hidden and reads at once when it is shown again.
    const loop = async () => {
      clearTimeout(timer);
      if (document.hidden) return;
      await tick();
      if (!stopped && !document.hidden) timer = setTimeout(loop, POLL_MS);
    };
    const onVisible = () => {
      if (!document.hidden && !stopped) void loop();
    };
    document.addEventListener("visibilitychange", onVisible);
    void loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [tick]);

  // The fee wallet balance is polled faster, so funding it shows up at once.
  const fee = useFeeBalance(hedera, feeAddr, 1n);
  const feePayerWei = fee.wei;
  useEffect(() => setErrors((prev) => ({ ...prev, feePayer: fee.error ?? undefined })), [fee.error]);

  useEffect(() => {
    const topic = config.auditTopicId;
    if (!topic) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const loop = async () => {
      try {
        const m = await readAudit(config.mirrorUrl, topic, config.account);
        if (!stopped) {
          setAudit(m);
          setErrors((prev) => ({ ...prev, audit: undefined }));
        }
      } catch (e) {
        if (!stopped) setErrors((prev) => ({ ...prev, audit: errText(e) }));
      }
      if (!stopped) timer = setTimeout(loop, AUDIT_POLL_MS);
    };
    void loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [config.auditTopicId, config.mirrorUrl, config.account]);

  const refresh = useCallback(() => void tick(), [tick]);

  return (
    <Ctx.Provider value={{ account, history, hbarPrice, feePayerWei, audit, errors, updatedAt, refresh }}>{children}</Ctx.Provider>
  );
}

export function useData(): DataCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useData outside DataProvider");
  return v;
}

/**
 * Balance of the fee wallet, read every few seconds while it is below `fastBelow` (the funding
 * screens) and every 15 seconds otherwise. Stops while the tab is hidden.
 */
export function useFeeBalance(hedera: PublicClient, address: Address | null, fastBelow: bigint): { wei: bigint | null; error: string | null } {
  const [wei, setWei] = useState<bigint | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setWei(null);
    setError(null);
    if (!address) return;
    let stopped = false;
    let fast = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const loop = async () => {
      clearTimeout(timer);
      if (document.hidden) return;
      try {
        const v = await hedera.getBalance({ address });
        if (!stopped) {
          fast = v < fastBelow;
          setWei(v);
          setError(null);
        }
      } catch (e) {
        if (!stopped) setError(errText(e));
      }
      if (!stopped && !document.hidden) timer = setTimeout(loop, fast ? FEE_POLL_MS : FEE_IDLE_POLL_MS);
    };
    const onVisible = () => {
      if (!document.hidden && !stopped) void loop();
    };
    document.addEventListener("visibilitychange", onVisible);
    void loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [hedera, address, fastBelow]);
  return { wei, error };
}

/** Re-renders every `ms` and returns the current time in ms. */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function balanceOf(account: AccountState | null, token: string): bigint | null {
  if (!account) return null;
  const b = account.balances.find((x) => x.token.toLowerCase() === token.toLowerCase());
  return b ? b.amount : 0n;
}

/** Value in USDC base units at the pool price. Null while the price is unknown. */
export function totalValue(account: AccountState | null, hbarPrice: bigint | null): bigint | null {
  if (!account || hbarPrice === null) return null;
  const hbar = balanceOf(account, HBAR) ?? 0n;
  const usdc = balanceOf(account, net.usdc) ?? 0n;
  return (hbar * hbarPrice) / ONE_HBAR + usdc;
}

export function valueOf(token: string, amount: bigint, hbarPrice: bigint | null): bigint | null {
  if (token.toLowerCase() === HBAR.toLowerCase()) return hbarPrice === null ? null : (amount * hbarPrice) / ONE_HBAR;
  if (token.toLowerCase() === net.usdc.toLowerCase()) return amount;
  return null;
}
