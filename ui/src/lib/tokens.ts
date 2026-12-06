import type { Address } from "viem";
import { HBAR, hederaTestnet as net } from "@rkw/core";
import { fmtAmount, shortAddr } from "./format";

export type TokenMeta = { address: Address; symbol: string; name: string; decimals: number; known: boolean };

export const TOKENS: TokenMeta[] = [
  { address: HBAR, symbol: "HBAR", name: "Hedera", decimals: 8, known: true },
  { address: net.usdc, symbol: "USDC", name: "USD Coin", decimals: 6, known: true },
  { address: net.sauce, symbol: "SAUCE", name: "SaucerSwap", decimals: 6, known: true },
];

/** Tokens the account balances are read for. */
export const BALANCE_TOKENS: Address[] = [HBAR, net.usdc];

/** Tokens an agent rule may name besides HBAR. */
export const RULE_TOKENS: TokenMeta[] = TOKENS.filter((t) => t.address !== HBAR);

export function tokenMeta(address: Address): TokenMeta {
  const hit = TOKENS.find((t) => t.address.toLowerCase() === address.toLowerCase());
  return hit ?? { address, symbol: shortAddr(address), name: "Unknown token", decimals: 0, known: false };
}

export function fmtToken(amount: bigint, token: Address, maxFraction = 4): string {
  const m = tokenMeta(token);
  return `${fmtAmount(amount, m.decimals, maxFraction)} ${m.symbol}`;
}

export const isHbar = (a: Address) => a.toLowerCase() === HBAR.toLowerCase();
export const sameAddr = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase();
