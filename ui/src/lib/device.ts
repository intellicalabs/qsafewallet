import { bytesToHex, getAddress, hexToBytes, isAddress, type Address, type Hex } from "viem";
import { browserStore, type Store } from "@rkw/core";

/*
 * What this device holds. One wallet per device.
 *
 * Before the wallet exists (creating): the seed, the fee wallet key and the deploy record live in
 * the pending slot. Once the deploy is verified, the seed and the fee key are copied under the
 * wallet, read back, then the wallet address is set, and only then is the pending slot cleared.
 *
 *   qsafewallet:account                         wallet address of this device
 *   ["qsafewallet:pending:", name]              seed, feePayer, deploy (before the wallet exists)
 *   ["qsafewallet:<account>:owner:", name]      seed, feePayer, outstanding, core records
 *   qsafewallet:<account>:backed-up             "1" once "Your wallet is ready" was passed
 *   qsafewallet:<account>:banners, :ignored     per wallet UI state
 */

export class DeviceError extends Error {
  override name = "DeviceError";
}

export const ACCOUNT_KEY = "qsafewallet:account";
const PENDING_PREFIX = "qsafewallet:pending:";
export const SEED = "seed";
export const FEE_PAYER = "feePayer";
export const OUTSTANDING = "outstanding";
const DEPLOY = "deploy";

export const walletPrefix = (account: Address) => `qsafewallet:${account.toLowerCase()}`;
export const ownerStoreFor = (account: Address): Store => browserStore(`${walletPrefix(account)}:owner:`);
export const pendingStore = (): Store => browserStore(PENDING_PREFIX);
const backedUpKey = (account: Address) => `${walletPrefix(account)}:backed-up`;

export type Device = { account: Address | null; backedUp: boolean };

/** Reads the device state. A malformed address is an error, not an empty device. */
export function readDevice(): Device {
  const raw = localStorage.getItem(ACCOUNT_KEY);
  if (raw === null) return { account: null, backedUp: false };
  if (!isAddress(raw, { strict: false })) throw new DeviceError(`The wallet address saved on this device is not valid: ${raw}`);
  const account = getAddress(raw);
  return { account, backedUp: localStorage.getItem(backedUpKey(account)) === "1" };
}

export function markBackedUp(account: Address): void {
  localStorage.setItem(backedUpKey(account), "1");
  if (localStorage.getItem(backedUpKey(account)) !== "1") throw new DeviceError("This browser did not save the setting.");
}

function sameBytes(a: Uint8Array | null, b: Uint8Array): boolean {
  return !!a && a.length === b.length && a.every((x, i) => x === b[i]);
}

/** Writes a value and reads it back, so a key is never assumed saved. */
async function put(store: Store, name: string, value: Uint8Array): Promise<void> {
  await store.set(name, value);
  if (!sameBytes(await store.get(name), value)) throw new DeviceError("This browser did not keep a key it was given. Nothing else was changed.");
}

function locks(): LockManager {
  const l = globalThis.navigator?.locks;
  if (!l) throw new DeviceError("This page is not served securely. Open the wallet over https or on localhost.");
  return l;
}

export type PendingKeys = { seed: Uint8Array; feeKey: Hex };

/** The keys of a wallet being created, if any. */
export async function readPending(): Promise<PendingKeys | null> {
  const s = pendingStore();
  const [seed, fee] = await Promise.all([s.get(SEED), s.get(FEE_PAYER)]);
  if (!seed && !fee) return null;
  if (!seed || seed.length !== 32 || !fee || fee.length !== 32) throw new DeviceError("The keys of the wallet being created are unreadable.");
  return { seed, feeKey: bytesToHex(fee) };
}

/**
 * Stores the keys of a wallet about to be created, under a lock so two tabs agree. A different pair
 * already waiting is never overwritten: its fee wallet may hold funds.
 */
export async function storePending(keys: PendingKeys): Promise<void> {
  await locks().request("qsafewallet:pending", async () => {
    const had = await readPending();
    if (had) {
      if (sameBytes(had.seed, keys.seed) && had.feeKey === keys.feeKey) return;
      throw new DeviceError("Another wallet is already being created on this device. Go back and continue it.");
    }
    const s = pendingStore();
    await put(s, SEED, keys.seed);
    await put(s, FEE_PAYER, hexToBytes(keys.feeKey));
  });
}

/** A signed deploy transaction, saved before it is sent so a retry sends the same one. */
export type DeployRecord = { raw: Hex; hash: Hex; nonce: number; from: Address };

export async function readDeploy(): Promise<DeployRecord | null> {
  const b = await pendingStore().get(DEPLOY);
  if (!b) return null;
  const v = JSON.parse(new TextDecoder().decode(b)) as DeployRecord;
  if (typeof v.raw !== "string" || typeof v.hash !== "string" || !Number.isSafeInteger(v.nonce) || !isAddress(v.from))
    throw new DeviceError("The saved create transaction is unreadable.");
  return v;
}

export async function writeDeploy(r: DeployRecord): Promise<void> {
  await put(pendingStore(), DEPLOY, new TextEncoder().encode(JSON.stringify(r)));
}

export async function clearDeploy(): Promise<void> {
  await pendingStore().delete(DEPLOY);
}

/**
 * Stores a wallet on this device: seed and fee key under the wallet, each read back, then the
 * wallet address. Refuses to replace a different key already held for that wallet.
 */
export async function adopt(raw: Address, keys: PendingKeys, backedUp: boolean): Promise<void> {
  const account = getAddress(raw);
  const cur = localStorage.getItem(ACCOUNT_KEY);
  if (cur !== null && cur.toLowerCase() !== account.toLowerCase()) throw new DeviceError("This device already holds another wallet.");
  const s = ownerStoreFor(account);
  const fee = hexToBytes(keys.feeKey);
  for (const [name, value] of [
    [SEED, keys.seed],
    [FEE_PAYER, fee],
  ] as const) {
    const had = await s.get(name);
    if (had && !sameBytes(had, value)) throw new DeviceError("This device already holds a different key for this wallet.");
    if (!had) await put(s, name, value);
  }
  if (backedUp) markBackedUp(account);
  localStorage.setItem(ACCOUNT_KEY, account);
  if (localStorage.getItem(ACCOUNT_KEY) !== account) throw new DeviceError("This browser did not save the wallet address.");
}

/** Clears the pending slot once its keys are held under the wallet. */
export async function dropPendingFor(account: Address): Promise<void> {
  const p = await readPending();
  if (!p) return;
  const s = ownerStoreFor(account);
  if (!sameBytes(await s.get(SEED), p.seed) || !sameBytes(await s.get(FEE_PAYER), hexToBytes(p.feeKey))) return;
  const ps = pendingStore();
  await ps.delete(DEPLOY);
  await ps.delete(FEE_PAYER);
  await ps.delete(SEED);
}

/** Removes every trace of the wallet from this device and returns it to setup. */
export async function removeWallet(account: Address): Promise<void> {
  await locks().request(`qsafewallet:remove`, async () => {
    if (await ownerStoreFor(account).get(OUTSTANDING))
      throw new DeviceError("An action is still finishing. Wait for it to finish, then remove the wallet.");
    const prefix = walletPrefix(account);
    const storeTag = JSON.stringify([`${prefix}:owner:`, ""]).slice(0, -3);
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith(`${prefix}:`) || k.startsWith(storeTag))) doomed.push(k);
    }
    localStorage.removeItem(ACCOUNT_KEY);
    for (const k of doomed) localStorage.removeItem(k);
  });
}
