import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { PendingSwap } from "@rkw/core";
import { useApp } from "./app";
import { useData } from "./data";

/* Approval requests the owner chose to ignore. Kept on this device only: the request stays on chain and expires by itself. */

const key = (account: string) => `qsafewallet:${account.toLowerCase()}:ignored`;
const listeners = new Set<() => void>();
const cache = new Map<string, string>();

/** Drops the in memory copy after the wallet's local data is removed. */
export function forgetIgnored(account: string): void {
  cache.delete(key(account));
}

function read(account: string): string {
  const k = key(account);
  let raw = cache.get(k);
  if (raw === undefined) {
    try {
      raw = localStorage.getItem(k) ?? "[]";
    } catch {
      raw = "[]";
    }
    cache.set(k, raw);
  }
  return raw;
}

function parse(raw: string): Set<string> {
  try {
    const v: unknown = JSON.parse(raw);
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useIgnored(): { ignored: Set<string>; ignore(pendingId: bigint): void } {
  const { config } = useApp();
  const raw = useSyncExternalStore(subscribe, () => read(config.account));
  const ignored = useMemo(() => parse(raw), [raw]);
  const ignore = useCallback(
    (pendingId: bigint) => {
      const next = parse(read(config.account));
      next.add(pendingId.toString());
      const s = JSON.stringify([...next]);
      cache.set(key(config.account), s);
      try {
        localStorage.setItem(key(config.account), s);
      } catch {
        // Storage may be blocked; the request stays hidden for this session.
      }
      listeners.forEach((l) => l());
    },
    [config.account],
  );
  return { ignored, ignore };
}

/** The pending requests that still wait for the owner: everything on chain minus what was ignored here. */
export function useWaiting(): PendingSwap[] | null {
  const { account } = useData();
  const { ignored } = useIgnored();
  return useMemo(() => (account ? account.pending.filter((p) => !ignored.has(p.pendingId.toString())) : null), [account, ignored]);
}
