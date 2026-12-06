import { useEffect, useState } from "react";
import type { Address } from "viem";
import { normalize } from "viem/ens";
import { useApp } from "./app";
import { ENS_POLL_MS } from "../lib/config";
import { errText } from "../lib/format";

export type EnsRecord = {
  address: Address | null;
  texts: Record<string, string | null>;
  error?: string;
  checkedAt: number;
};

/**
 * Resolves names on Sepolia through CCIP-Read, polled. `texts` lists text record keys to read for every name.
 * Returns null for a name not yet resolved.
 */
export function useEns(names: string[], texts: string[] = []): Record<string, EnsRecord> {
  const { sepolia } = useApp();
  const [records, setRecords] = useState<Record<string, EnsRecord>>({});
  const nameKey = names.join("|");
  const textKey = texts.join("|");

  useEffect(() => {
    if (!sepolia || names.length === 0) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const resolveOne = async (name: string): Promise<[string, EnsRecord]> => {
      try {
        const n = normalize(name);
        const [address, ...vals] = await Promise.all([
          sepolia.getEnsAddress({ name: n }),
          ...texts.map((key) => sepolia.getEnsText({ name: n, key }).catch(() => null)),
        ]);
        const t: Record<string, string | null> = {};
        texts.forEach((k, i) => (t[k] = (vals[i] as string | null) ?? null));
        return [name, { address: (address as Address | null) ?? null, texts: t, checkedAt: Date.now() }];
      } catch (e) {
        return [name, { address: null, texts: {}, error: errText(e), checkedAt: Date.now() }];
      }
    };
    const loop = async () => {
      const results = await Promise.all(names.map(resolveOne));
      if (stopped) return;
      setRecords((prev) => {
        const next = { ...prev };
        for (const [n, r] of results) next[n] = r;
        return next;
      });
      timer = setTimeout(loop, ENS_POLL_MS);
    };
    void loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // nameKey and textKey stand for the arrays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sepolia, nameKey, textKey]);

  return records;
}
