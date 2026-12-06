import { getAddress, isAddress, type Address } from "viem";
import { hederaTestnet as net } from "@rkw/core";

export class ConfigError extends Error {
  override name = "ConfigError";
}

export type Config = {
  account: Address;
  rpcUrl: string;
  mirrorUrl: string;
  sepoliaRpcUrl: string | null;
  ensName: string | null;
  auditTopicId: string | null;
  /** Settings that were not set and took the core library's testnet value. Shown in Settings. */
  defaulted: string[];
};

function clean(v: string | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

function stripSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

export function loadConfig(): Config {
  const env = import.meta.env;
  const raw = clean(env.VITE_ACCOUNT);
  if (!raw) throw new ConfigError("VITE_ACCOUNT is not set.");
  if (!isAddress(raw, { strict: false })) throw new ConfigError(`VITE_ACCOUNT is not an EVM address: ${raw}`);

  const defaulted: string[] = [];
  let rpcUrl = clean(env.VITE_RPC_URL);
  if (!rpcUrl) {
    rpcUrl = net.rpcUrl;
    defaulted.push("VITE_RPC_URL");
  }
  let mirrorUrl = clean(env.VITE_MIRROR_URL);
  if (!mirrorUrl) {
    mirrorUrl = net.mirrorUrl;
    defaulted.push("VITE_MIRROR_URL");
  }

  const topic = clean(env.VITE_AUDIT_TOPIC_ID);
  if (topic && !/^\d+\.\d+\.\d+$/.test(topic)) throw new ConfigError(`VITE_AUDIT_TOPIC_ID is not a Hedera id: ${topic}`);

  return {
    account: getAddress(raw),
    rpcUrl,
    mirrorUrl: stripSlash(mirrorUrl),
    sepoliaRpcUrl: clean(env.VITE_SEPOLIA_RPC_URL),
    ensName: clean(env.VITE_ENS_NAME)?.toLowerCase() ?? null,
    auditTopicId: topic,
    defaulted,
  };
}

export const CHAIN_ID = 296;
/**
 * The Hedera relay allows about 100 eth_call a minute per IP, shared with the agent. One account
 * read costs 6 eth_call, plus 4 per agent and 1 per pending id ever created, so the idle UI polls
 * every 30 seconds and the pool price every 5 minutes, and stops while the tab is hidden.
 */
export const POLL_MS = 30_000;
export const PRICE_POLL_MS = 300_000;
/** Fee wallet balance (eth_getBalance): fast only while it is empty, that is on the funding screen. */
export const FEE_POLL_MS = 3_000;
export const FEE_IDLE_POLL_MS = 15_000;
/** Below this the fee wallet shows a low balance warning. A token sale costs about 2.7 HBAR. */
export const FEE_LOW_WEI = 5n * 10n ** 18n;
export const FAUCET_URL = "https://portal.hedera.com/faucet";
export const ENS_POLL_MS = 15_000;
export const AUDIT_POLL_MS = 30_000;

export const hashscan = {
  tx: (hash: string) => `https://hashscan.io/testnet/transaction/${hash}`,
  contract: (addr: string) => `https://hashscan.io/testnet/contract/${addr}`,
  account: (addr: string) => `https://hashscan.io/testnet/account/${addr}`,
  topic: (id: string) => `https://hashscan.io/testnet/topic/${id}`,
};
