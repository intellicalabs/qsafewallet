import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { bytesToHex, hexToBytes, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { browserStore, deriveKey, ZERO_ACCOUNT, type SignerState, type Store } from "@rkw/core";
import { useApp } from "./app";
import { CHAIN_ID } from "../lib/config";

export class KeyImportError extends Error {
  override name = "KeyImportError";
}

const SEED = "seed";
const OUTSTANDING = "outstanding";
const FEE_PAYER = "key";

export function parseKey32(input: string, what: string): Uint8Array {
  const t = input.trim().replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{64}$/.test(t)) throw new KeyImportError(`${what} must be 32 bytes of hex (64 characters).`);
  return hexToBytes(`0x${t}`);
}

/** Address of the owner's key at `index`. Key 0 of the owner is derived with the zero account (SPEC section 5). */
export function ownerKeyAddress(seed: Uint8Array, account: Address, index: bigint): Address {
  return deriveKey(seed, CHAIN_ID, index === 0n ? ZERO_ACCOUNT : account, 0, index).address;
}

type FeePayer = { key: Hex; address: Address };

type KeysCtx = {
  loaded: boolean;
  ownerStore: Store;
  seedPresent: boolean;
  outstanding: boolean;
  feePayer: FeePayer | null;
  importSeed(input: string, owner: SignerState): Promise<void>;
  forgetSeed(): Promise<void>;
  importFeePayer(input: string): Promise<void>;
  forgetFeePayer(): Promise<void>;
  reload(): Promise<void>;
};

const Ctx = createContext<KeysCtx | null>(null);

export function KeysProvider({ children }: { children: ReactNode }) {
  const { config } = useApp();
  const prefix = `rotor:${config.account.toLowerCase()}`;
  const ownerStore = useMemo(() => browserStore(`${prefix}:owner:`), [prefix]);
  const feeStore = useMemo(() => browserStore(`${prefix}:feepayer:`), [prefix]);

  const [loaded, setLoaded] = useState(false);
  const [seedPresent, setSeedPresent] = useState(false);
  const [outstanding, setOutstanding] = useState(false);
  const [feePayer, setFeePayer] = useState<FeePayer | null>(null);

  const reload = useCallback(async () => {
    const [seed, out, fee] = await Promise.all([ownerStore.get(SEED), ownerStore.get(OUTSTANDING), feeStore.get(FEE_PAYER)]);
    setSeedPresent(!!seed);
    setOutstanding(!!out);
    if (fee) {
      const key = bytesToHex(fee);
      setFeePayer({ key, address: privateKeyToAccount(key).address });
    } else setFeePayer(null);
    setLoaded(true);
  }, [ownerStore, feeStore]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const importSeed = useCallback(
    async (input: string, owner: SignerState) => {
      const seed = parseKey32(input, "The owner seed");
      if (await ownerStore.get(OUTSTANDING)) throw new KeyImportError("An action is outstanding. It must finish before the seed changes.");
      const derived = ownerKeyAddress(seed, config.account, owner.index);
      if (derived.toLowerCase() !== owner.key.toLowerCase())
        throw new KeyImportError(
          `This seed does not control the account. It gives ${derived} for key ${owner.index + 1n}, the chain holds ${owner.key}.`,
        );
      await ownerStore.set(SEED, seed);
      await reload();
    },
    [ownerStore, config.account, reload],
  );

  const forgetSeed = useCallback(async () => {
    if (await ownerStore.get(OUTSTANDING)) throw new KeyImportError("An action is outstanding. It must finish before the seed is removed.");
    await ownerStore.delete(SEED);
    await reload();
  }, [ownerStore, reload]);

  const importFeePayer = useCallback(
    async (input: string) => {
      const key = parseKey32(input, "The fee payer key");
      try {
        privateKeyToAccount(bytesToHex(key));
      } catch {
        throw new KeyImportError("The fee payer key is not a valid secp256k1 private key.");
      }
      await feeStore.set(FEE_PAYER, key);
      await reload();
    },
    [feeStore, reload],
  );

  const forgetFeePayer = useCallback(async () => {
    await feeStore.delete(FEE_PAYER);
    await reload();
  }, [feeStore, reload]);

  const value: KeysCtx = { loaded, ownerStore, seedPresent, outstanding, feePayer, importSeed, forgetSeed, importFeePayer, forgetFeePayer, reload };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useKeys(): KeysCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useKeys outside KeysProvider");
  return v;
}
