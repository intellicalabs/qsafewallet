import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { bytesToHex, hexToBytes, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { browserStore, deriveKey, ZERO_ACCOUNT, type SignerState, type Store } from "@rkw/core";
import { useApp } from "./app";
import { CHAIN_ID } from "../lib/config";

export class KeyImportError extends Error {
  override name = "KeyImportError";
}

const SEED = "seed";
const OUTSTANDING = "outstanding";
const FEE_PAYER = "feePayer";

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
  reload(): Promise<void>;
};

const Ctx = createContext<KeysCtx | null>(null);

export function KeysProvider({ children }: { children: ReactNode }) {
  const { config } = useApp();
  const prefix = `qsafewallet:${config.account.toLowerCase()}`;
  const ownerStore = useMemo(() => browserStore(`${prefix}:owner:`), [prefix]);

  const [loaded, setLoaded] = useState(false);
  const [seedPresent, setSeedPresent] = useState(false);
  const [outstanding, setOutstanding] = useState(false);
  const [feePayer, setFeePayer] = useState<FeePayer | null>(null);

  const reload = useCallback(async () => {
    const [seed, out] = await Promise.all([ownerStore.get(SEED), ownerStore.get(OUTSTANDING)]);
    setSeedPresent(!!seed);
    setOutstanding(!!out);
    // The wallet assigns its own fee wallet: generated once in this browser, never pasted.
    // Generation runs under a Web Lock and reads the key back after the write, so two tabs opened
    // at once agree on one key instead of each writing its own.
    let fee = await ownerStore.get(FEE_PAYER);
    if (!fee) {
      const make = async () => {
        if (!(await ownerStore.get(FEE_PAYER))) await ownerStore.set(FEE_PAYER, hexToBytes(generatePrivateKey()));
        return ownerStore.get(FEE_PAYER);
      };
      const locks = globalThis.navigator?.locks;
      fee = locks ? await locks.request(`${prefix}:fee-payer`, make) : await make();
    }
    if (!fee || fee.length !== 32) throw new KeyImportError("The fee wallet key in this browser is unreadable.");
    const key = bytesToHex(fee);
    setFeePayer({ key, address: privateKeyToAccount(key).address });
    setLoaded(true);
  }, [ownerStore, prefix]);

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
      // Ask the browser to keep this site's storage under pressure. The user has confirmed a backup elsewhere.
      await globalThis.navigator?.storage?.persist?.().catch(() => false);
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

  const value: KeysCtx = { loaded, ownerStore, seedPresent, outstanding, feePayer, importSeed, forgetSeed, reload };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useKeys(): KeysCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useKeys outside KeysProvider");
  return v;
}
