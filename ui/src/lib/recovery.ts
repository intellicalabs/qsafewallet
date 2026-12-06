import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import {
  bytesToHex,
  concat,
  getAddress,
  getContractAddress,
  hexToBytes,
  isAddress,
  isAddressEqual,
  keccak256,
  stringToBytes,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { deriveKey, rotatingAccountAbi, ZERO_ACCOUNT } from "@rkw/core";
import { CHAIN_ID } from "./config";
import { OUTSTANDING, ownerStoreFor, type PendingKeys } from "./device";

/*
 * Recovery: 24 BIP-39 words plus a passphrase the user chooses.
 *
 *   root     = BIP-39 seed of (words, passphrase)                     64 bytes
 *   seed     = keccak256("qsafewallet/owner/v1" ++ root)              the @rkw/core owner seed
 *   fee key  = keccak256("qsafewallet/fee/v1" ++ root), hashed again until it is a valid key
 *   wallet   = address created by the fee wallet's deploy, at one of its first nonces
 *
 * The words and the passphrase are never stored or logged; the device keeps the seed and the fee key.
 */

export const OWNER_DOMAIN = "qsafewallet/owner/v1";
export const FEE_DOMAIN = "qsafewallet/fee/v1";
export const WORD_COUNT = 24;
/** A failed deploy uses a nonce, so the wallet may sit at any of the fee wallet's first few nonces. */
export const SEARCH_NONCES = 6;

export type RecoveryFailure = "words" | "format" | "missing" | "mismatch" | "waiting";

export class RecoveryError extends Error {
  override name = "RecoveryError";
  constructor(
    readonly code: RecoveryFailure,
    message: string,
  ) {
    super(message);
  }
}

export function newWords(): string[] {
  return generateMnemonic(wordlist, 256).split(" ");
}

/** Checks count, spelling and checksum, with a message that says which. Never echoes more than one word. */
export function checkWords(words: string[]): string {
  if (words.length !== WORD_COUNT) throw new RecoveryError("words", `Enter all 24 words. You entered ${words.length}.`);
  const bad = words.findIndex((w) => !wordlist.includes(w));
  if (bad >= 0) throw new RecoveryError("words", `Word ${bad + 1} is not in the word list.`);
  const phrase = words.join(" ");
  if (!validateMnemonic(phrase, wordlist)) throw new RecoveryError("words", "The words do not match each other, check for a typo.");
  return phrase;
}

/** Order of the secp256k1 group: a private key is a number from 1 to N minus 1. */
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const validKey = (k: Hex) => {
  const v = BigInt(k);
  return v > 0n && v < N;
};

function feeKeyOf(root: Uint8Array): Hex {
  let k = keccak256(concat([stringToBytes(FEE_DOMAIN), root]));
  while (!validKey(k)) k = keccak256(k);
  return k;
}

/** The keys this device stores, from the words and the passphrase. */
export function keysFromWords(phrase: string, passphrase: string): PendingKeys {
  const root = mnemonicToSeedSync(phrase, passphrase);
  return { seed: hexToBytes(keccak256(concat([stringToBytes(OWNER_DOMAIN), root]))), feeKey: feeKeyOf(root) };
}

export function feeAddressOf(keys: PendingKeys): Address {
  return privateKeyToAccount(keys.feeKey).address;
}

/** The addresses a wallet deployed by this fee wallet can have. */
export function candidates(keys: PendingKeys): Address[] {
  const from = feeAddressOf(keys);
  return Array.from({ length: SEARCH_NONCES }, (_, n) => getContractAddress({ from, nonce: BigInt(n) }));
}

/** Whether the owner key the chain holds now is the one this seed gives. */
async function answersTo(hedera: PublicClient, account: Address, seed: Uint8Array): Promise<boolean> {
  const [key, index, active] = await hedera.readContract({ address: account, abi: rotatingAccountAbi, functionName: "signers", args: [0] });
  const derived = deriveKey(seed, CHAIN_ID, index === 0n ? ZERO_ACCOUNT : account, 0, index).address;
  return active && isAddressEqual(derived, key);
}

async function hasCode(hedera: PublicClient, account: Address): Promise<boolean> {
  const code = await hedera.getCode({ address: account });
  return !!code && code !== "0x";
}

/** The wallet these keys deployed, if any: the first predicted address with code that answers to the seed. */
export async function findWallet(hedera: PublicClient, keys: PendingKeys): Promise<Address | null> {
  for (const a of candidates(keys)) {
    if (!(await hasCode(hedera, a))) continue;
    if (await answersTo(hedera, a, keys.seed)) return a;
    throw new RecoveryError("mismatch", "A wallet exists for these words, but it no longer answers to them.");
  }
  return null;
}

/** Blocks the relay scans for a waiting action: about 3 minutes of Hedera blocks. */
const SCAN_BLOCKS = 99n;

const WAITING = "An action from this wallet is waiting to finish on another device. Let it finish there, then import again.";

/** Refuses a wallet with an owner action between commit and reveal: a commit by its fee wallet after the last owner key retirement. */
async function checkNotWaiting(hedera: PublicClient, account: Address, keys: PendingKeys): Promise<void> {
  if (await ownerStoreFor(account).get(OUTSTANDING)) throw new RecoveryError("waiting", WAITING);
  const contract = { address: account, abi: rotatingAccountAbi } as const;
  const latest = await hedera.getBlockNumber({ cacheTime: 0 });
  const range = { fromBlock: latest > SCAN_BLOCKS ? latest - SCAN_BLOCKS : 0n, toBlock: latest };
  const [commits, retired] = await Promise.all([
    hedera.getContractEvents({ ...contract, ...range, eventName: "Committed", strict: true }),
    // No topic filter: the Hedera relay returns nothing for a topic of all zeros, which is the owner's signer id.
    hedera.getContractEvents({ ...contract, ...range, eventName: "KeyRetired", strict: true }),
  ]);
  const lastRetired = retired.filter((l) => l.args.signerId === 0).reduce((m, l) => (l.blockNumber > m ? l.blockNumber : m), -1n);
  const fee = feeAddressOf(keys);
  for (const c of [...commits].reverse()) {
    if (c.blockNumber <= lastRetired) break;
    const tx = await hedera.getTransaction({ hash: c.transactionHash });
    if (isAddressEqual(tx.from, fee)) throw new RecoveryError("waiting", WAITING);
  }
}

/** Import from words: find the wallet, check it on chain, return where it is. */
export async function walletFromWords(hedera: PublicClient, keys: PendingKeys): Promise<Address> {
  const account = await findWallet(hedera, keys);
  if (!account) throw new RecoveryError("missing", "No wallet found for these words and passphrase.");
  await checkNotWaiting(hedera, account, keys);
  return account;
}

function hex32(v: string, what: string): Uint8Array {
  const t = v.trim();
  const h = (t.startsWith("0x") || t.startsWith("0X") ? t.slice(2) : t).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(h)) throw new RecoveryError("format", `${what} must be 64 characters: the digits 0 to 9 and the letters a to f.`);
  return hexToBytes(`0x${h}`);
}

/** Import of a wallet made from the command line, which has no words: address, seed and fee key. */
export async function walletFromKeys(hedera: PublicClient, address: string, seed: string, feeKey: string): Promise<{ account: Address; keys: PendingKeys }> {
  const a = address.trim();
  if (!isAddress(a, { strict: false })) throw new RecoveryError("format", "The wallet address is not valid.");
  const account = getAddress(a);
  const fee = hex32(feeKey, "The fee key");
  if (!validKey(bytesToHex(fee))) throw new RecoveryError("format", "The fee key is not a valid key.");
  const keys = { seed: hex32(seed, "The seed"), feeKey: bytesToHex(fee) };
  if (!(await hasCode(hedera, account))) throw new RecoveryError("missing", "No wallet was found at this address.");
  if (!(await answersTo(hedera, account, keys.seed))) throw new RecoveryError("mismatch", "This seed does not match the wallet on chain.");
  await checkNotWaiting(hedera, account, keys);
  return { account, keys };
}
