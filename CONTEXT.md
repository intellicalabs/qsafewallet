# qsafewallet: build context

Shared facts for anyone working on qsafewallet: layout, the public API of `@rkw/core` and the testnet addresses. Design is in `SPEC.md`.

## Layout

```
contracts/   Foundry. src/IRotatingAccount.sol (shared interface, do not change), src/RotatingAccount.sol, test/
packages/core/   package @rkw/core
agent/       package @rkw/agent
cli/         package @rkw/cli
names/       package @rkw/names (ENS gateway)
ui/          package @rkw/ui (Vite, React)
```

One Bun workspace. TypeScript, ES modules, strict. Run a file with `bun run <file>`. Test with `bun test <file>`.
Installed: `viem`, `@noble/curves`, `@noble/hashes`, `@hiero-ledger/sdk`, `@anthropic-ai/sdk`.
Contracts: `cd contracts && forge build`, `forge test --match-test <name>`. Solidity 0.8.24, `via_ir = true`, optimizer on.

## The ABI

`contracts/src/IRotatingAccount.sol` is the source of truth. `@rkw/core` exports it as `rotatingAccountAbi`.

## @rkw/core public API (packages/core/src/index.ts re-exports all)

```ts
// keys.ts  (SPEC section 5)
export const ZERO_ACCOUNT: Address
export function deriveKey(seed: Uint8Array, chainId: number, account: Address, signerId: number, i: bigint):
  { privateKey: Hex, address: Address }
export function newSeed(): Uint8Array            // 32 random bytes

// action.ts  (SPEC sections 4.2 and 4.4)
export type Rule = { token: Address, perAction: bigint, perDay: bigint }
export type Action =
  | { type: "swap", tokenIn: Address, tokenOut: Address, amountIn: bigint, minAmountOut: bigint }
  | { type: "transfer", token: Address, to: Address, amount: bigint }
  | { type: "addAgent", id: number, firstKey: Address, a: Rule, b: Rule }
  | { type: "removeAgent", id: number }
  | { type: "approve", pendingId: bigint }
  | { type: "associate", token: Address }
export const ACTION_TYPE: { swap: 1, transfer: 2, addAgent: 3, removeAgent: 4, approve: 6, associate: 9 }
export function encodeAction(a: Action): { actionType: number, actionData: Hex }
export function decodeAction(actionType: number, actionData: Hex): Action
export function domainOf(chainId: number, account: Address): Hex
export function digestOf(p: { chainId: number, account: Address, signerId: number, index: bigint,
  nextKey: Address, actionType: number, salt: Hex, actionData: Hex }): Hex
export function signDigest(digest: Hex, privateKey: Hex): Hex   // 65 bytes r||s||v, v 27 or 28, low s
export function commitOf(digest: Hex, signature: Hex): Hex
export function newSalt(): Hex

// abi.ts
export const rotatingAccountAbi   // as const, every item of IRotatingAccount
export const routerAbi            // getAmountsOut, swapExactETHForTokens, swapExactTokensForETH
export const erc20Abi             // balanceOf, decimals, symbol, transfer, approve, allowance

// networks.ts
export const HBAR: Address        // the zero address
export const hederaTestnet: {
  chainId: 296, rpcUrl: string, mirrorUrl: string,
  router: Address, whbar: Address, usdc: Address, sauce: Address, chainlinkHbarUsd: Address }
export function tinybarToWei(t: bigint): bigint   // times 10^10
export function weiToTinybar(w: bigint): bigint

// store.ts  (SPEC section 5)
export interface Store { get(name: string): Promise<Uint8Array | null>
  set(name: string, value: Uint8Array): Promise<void>; delete(name: string): Promise<void> }
export function fileStore(path: string): Store      // one JSON file, mode 0600
export function browserStore(prefix: string): Store // localStorage
export function memoryStore(): Store

// client.ts  (SPEC section 6)
export type Outcome = "executed" | "pending" | "refused" | "failed" | "superseded" | "removed"
export type Receipt = { index: bigint, commitTx: Hex, revealTx: Hex, outcome: Outcome,
  reason?: string, pendingId?: bigint, received?: bigint }
export type SubmitEvent = { state: "signed" | "committed" | "revealing" | "done", c: Hex, readyAt?: bigint }
export function createSigner(p: { store: Store, publicClient: PublicClient, walletClient: WalletClient,
  account: Address, signerId: number, seedName?: string, onEvent?: (e: SubmitEvent) => void }):
  { submit(action: Action): Promise<Receipt>, resume(): Promise<Receipt | null>,
    address(): Promise<Address> }   // address of the current key, checked against the chain

// chain.ts  (reads)
export type SignerState = { id: number, key: Address, index: bigint, active: boolean,
  rules?: [Rule, Rule], spent?: { token: Address, amount: bigint, windowStart: bigint }[] }
export type PendingSwap = { pendingId: bigint, signerId: number, createdAt: bigint, expiresAt: bigint, action: Action }
export type AccountState = { account: Address, wait: bigint, retired: bigint,
  balances: { token: Address, amount: bigint }[], owner: SignerState, agents: SignerState[], pending: PendingSwap[] }
export function readAccount(publicClient: PublicClient, account: Address, tokens: Address[]): Promise<AccountState>
export function quote(publicClient: PublicClient, tokenIn: Address, tokenOut: Address, amountIn: bigint): Promise<bigint>
export type HistoryItem = { tx: Hex, time: bigint, signerId: number, index: bigint, retiredKey: Address,
  nextKey: Address, kind: "executed" | "refused" | "failed" | "pending", actionType: number, actionData: Hex,
  reason?: string, result?: Hex, pendingId?: bigint }
export function readHistory(mirrorUrl: string, account: Address): Promise<HistoryItem[]>  // newest first
```

Store names: the seed is under `seed`, the outstanding action under `outstanding`.
The fee payer is the `walletClient`'s account. Amounts are `bigint` in base units. HBAR amounts are tinybars inside
the contract and in every `Action`. Only the transaction `value` field is in wei (use `tinybarToWei`).

## Testnet addresses (long zero form, from the mirror node)

| Item | Hedera id | EVM address |
|---|---|---|
| SaucerSwap V1 router | 0.0.19264 | 0x0000000000000000000000000000000000004b40 |
| WHBAR token | 0.0.15058 | 0x0000000000000000000000000000000000003ad2 |
| USDC | 0.0.5449 | 0x0000000000000000000000000000000000001549 |
| SAUCE | 0.0.1183558 | 0x0000000000000000000000000000000000120f46 |
| Chainlink HBAR/USD | | 0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a |

RPC `https://testnet.hashio.io/api`. Mirror `https://testnet.mirrornode.hedera.com`. Chain id 296.

## Environment variables

See SPEC.md section 10. Every process reads them from `.env` at the repository root (Bun loads it).
