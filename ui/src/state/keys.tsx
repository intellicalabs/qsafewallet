import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { bytesToHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { deriveKey, ZERO_ACCOUNT, type Store } from "@rkw/core";
import { useApp } from "./app";
import { CHAIN_ID } from "../lib/config";
import { FEE_PAYER, OUTSTANDING, ownerStoreFor, SEED } from "../lib/device";
import { errText } from "../lib/format";

export class KeyReadError extends Error {
  override name = "KeyReadError";
}

/** Address of the owner's key at `index`. Key 0 of the owner is derived with the zero account (SPEC section 5). */
export function ownerKeyAddress(seed: Uint8Array, account: Address, index: bigint): Address {
  return deriveKey(seed, CHAIN_ID, index === 0n ? ZERO_ACCOUNT : account, 0, index).address;
}

type FeePayer = { key: Hex; address: Address };

type KeysCtx = {
  loaded: boolean;
  /** Set when the keys of this wallet cannot be read on this device. */
  error: string | null;
  ownerStore: Store;
  seedPresent: boolean;
  outstanding: boolean;
  feePayer: FeePayer | null;
  reload(): Promise<void>;
};

const Ctx = createContext<KeysCtx | null>(null);

export function KeysProvider({ children }: { children: ReactNode }) {
  const { config } = useApp();
  const ownerStore = useMemo(() => ownerStoreFor(config.account), [config.account]);

  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seedPresent, setSeedPresent] = useState(false);
  const [outstanding, setOutstanding] = useState(false);
  const [feePayer, setFeePayer] = useState<FeePayer | null>(null);

  const reload = useCallback(async () => {
    try {
      const [seed, out, fee] = await Promise.all([ownerStore.get(SEED), ownerStore.get(OUTSTANDING), ownerStore.get(FEE_PAYER)]);
      setSeedPresent(!!seed && seed.length === 32);
      setOutstanding(!!out);
      // The fee wallet key was stored with the wallet when it was created or imported; it is never made up here.
      if (!fee || fee.length !== 32) throw new KeyReadError("The fee credit key of this wallet is missing on this device.");
      const key = bytesToHex(fee);
      setFeePayer({ key, address: privateKeyToAccount(key).address });
      setError(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoaded(true);
    }
  }, [ownerStore]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const value: KeysCtx = { loaded, error, ownerStore, seedPresent, outstanding, feePayer, reload };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useKeys(): KeysCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useKeys outside KeysProvider");
  return v;
}
