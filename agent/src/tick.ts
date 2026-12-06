import { formatUnits, getAddress, type Address, type PublicClient } from "viem";
import { HBAR, quote, readAccount, type Action, type Receipt, type Store, type AccountState } from "@rkw/core";
import { AuditLog, type AuditEntry } from "./audit.ts";
import { Decider, type Decision } from "./decide.ts";
import {
  HBAR_DECIMALS,
  ORACLE_DECIMALS,
  USDC_DECIMALS,
  PriceBook,
  oraclePriceText,
  poolMoveBps,
  poolPriceText,
  type PriceReading,
} from "./prices.ts";

export type Signer = { submit(action: Action): Promise<Receipt>; resume(): Promise<Receipt | null> };

export type AgentDeps = {
  publicClient: PublicClient;
  signer: Signer;
  store: Store;
  account: Address;
  agentId: number;
  usdc: Address;
  slippageBps: bigint;
  prices: PriceBook;
  decider: Decider;
  audit: AuditLog;
  log: (msg: string) => void;
};

export type SwapRequest = { tokenIn: Address; tokenOut: Address; amountIn: bigint; minAmountOut?: bigint; why: string };

export type TickResult =
  | { kind: "resumed"; receipt: Receipt }
  | { kind: "waiting"; why: string }
  | { kind: "hold"; why: string }
  | { kind: "swap"; receipt: Receipt };

export class TickError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TickError";
  }
}

/** Written to the agent's store before `submit`, so a restart can still write the audit entry. */
type Draft = {
  action: AuditEntry["action"];
  why: string;
  inputs: AuditEntry["inputs"];
  receipt?: { index: string; commitTx: AuditEntry["commitTx"]; revealTx: AuditEntry["revealTx"];
    outcome: AuditEntry["outcome"]; reason?: string; pendingId?: string };
};

const DRAFT = "auditDraft";

async function loadDraft(store: Store): Promise<Draft | null> {
  const raw = await store.get(DRAFT);
  return raw ? (JSON.parse(new TextDecoder().decode(raw)) as Draft) : null;
}

async function saveDraft(store: Store, d: Draft): Promise<void> {
  await store.set(DRAFT, new TextEncoder().encode(JSON.stringify(d)));
}

function receiptFields(r: Receipt): NonNullable<Draft["receipt"]> {
  return {
    index: r.index.toString(),
    commitTx: r.commitTx,
    revealTx: r.revealTx,
    outcome: r.outcome,
    ...(r.reason !== undefined ? { reason: r.reason } : {}),
    ...(r.pendingId !== undefined ? { pendingId: r.pendingId.toString() } : {}),
  };
}

/** Writes the audit entry for a finished action, then clears the draft. */
async function finish(deps: AgentDeps, draft: Draft, receipt: Receipt): Promise<void> {
  const withReceipt: Draft = { ...draft, receipt: receiptFields(receipt) };
  await saveDraft(deps.store, withReceipt);
  await writeEntry(deps, withReceipt);
}

async function writeEntry(deps: AgentDeps, d: Draft): Promise<void> {
  if (!d.receipt) throw new TickError("draft has no receipt");
  const entry: AuditEntry = {
    v: 1,
    agentId: deps.agentId,
    account: deps.account,
    index: d.receipt.index,
    action: d.action,
    why: d.why,
    inputs: d.inputs,
    outcome: d.receipt.outcome,
    ...(d.receipt.reason !== undefined ? { reason: d.receipt.reason } : {}),
    ...(d.receipt.pendingId !== undefined ? { pendingId: d.receipt.pendingId } : {}),
    commitTx: d.receipt.commitTx,
    revealTx: d.receipt.revealTx,
    time: new Date().toISOString(),
  };
  const { topicSequence } = await deps.audit.recordAction(entry);
  await deps.store.delete(DRAFT);
  deps.log(`audit: index ${entry.index} ${entry.outcome}, topic sequence ${topicSequence}`);
}

/**
 * Finishes whatever a previous run left: an outstanding action in the signer, or an audit entry not yet written.
 * Returns the receipt when an outstanding action was finished here.
 */
export async function recover(deps: AgentDeps): Promise<Receipt | null> {
  const draft = await loadDraft(deps.store);
  if (draft?.receipt) {
    await writeEntry(deps, draft);
    return null;
  }
  const receipt = await deps.signer.resume();
  if (receipt) {
    if (!draft) throw new TickError(`resumed index ${receipt.index} has no audit draft in the store`);
    await finish(deps, draft, receipt);
    return receipt;
  }
  if (draft) {
    // submit failed before the client recorded anything, so nothing was signed.
    deps.log("discarding audit draft with no outstanding action");
    await deps.store.delete(DRAFT);
  }
  return null;
}

function inputsOf(p: PriceReading): AuditEntry["inputs"] {
  return { poolPrice: poolPriceText(p.pool), oraclePrice: oraclePriceText(p.oracle) };
}

/** Signs one swap through `submit` and writes its audit entry. `minAmountOut` defaults to the quote less slippage. */
export async function executeSwap(deps: AgentDeps, req: SwapRequest, p: PriceReading): Promise<Receipt> {
  let minAmountOut = req.minAmountOut;
  if (minAmountOut === undefined) {
    const out = await quote(deps.publicClient, req.tokenIn, req.tokenOut, req.amountIn);
    minAmountOut = (out * (10_000n - deps.slippageBps)) / 10_000n;
  }
  const action: Action = { type: "swap", tokenIn: req.tokenIn, tokenOut: req.tokenOut, amountIn: req.amountIn, minAmountOut };
  const draft: Draft = {
    action: { tokenIn: req.tokenIn, tokenOut: req.tokenOut, amountIn: req.amountIn.toString(), minAmountOut: minAmountOut.toString() },
    why: req.why,
    inputs: inputsOf(p),
  };
  await saveDraft(deps.store, draft);
  deps.log(`submit: swap ${req.amountIn} of ${req.tokenIn} for ${req.tokenOut}, min ${minAmountOut}`);
  const receipt = await deps.signer.submit(action);
  await finish(deps, draft, receipt);
  return receipt;
}

function readingsFor(deps: AgentDeps, state: AccountState, p: PriceReading) {
  const me = state.agents.find((a) => a.id === deps.agentId);
  const bal = (t: Address) => state.balances.find((b) => getAddress(b.token) === getAddress(t))?.amount ?? 0n;
  const hbar = bal(HBAR);
  const usdc = bal(deps.usdc);
  const hbarValueUsdc = (hbar * p.pool.usdcPerHbar) / 10n ** BigInt(HBAR_DECIMALS);
  const total = hbarValueUsdc + usdc;
  const usdcShareBps = total === 0n ? 0 : Number((usdc * 10_000n) / total);
  return {
    time: new Date(p.pool.time * 1000).toISOString(),
    units: {
      HBAR: { address: HBAR, decimals: HBAR_DECIMALS, note: "amounts in tinybars" },
      USDC: { address: deps.usdc, decimals: USDC_DECIMALS },
    },
    balances: {
      HBAR: { base: hbar, display: formatUnits(hbar, HBAR_DECIMALS) },
      USDC: { base: usdc, display: formatUnits(usdc, USDC_DECIMALS) },
    },
    value: {
      hbarInUsdc: formatUnits(hbarValueUsdc, USDC_DECIMALS),
      totalInUsdc: formatUnits(total, USDC_DECIMALS),
      usdcSharePercent: (usdcShareBps / 100).toFixed(2),
    },
    policy: { rules: me?.rules ?? null, spent: me?.spent ?? null },
    pendingForOwner: state.pending.filter((x) => x.signerId === deps.agentId),
    prices: {
      poolUsdcPerHbar: poolPriceText(p.pool),
      poolSamples: p.samples.map((s) => ({ time: new Date(s.time * 1000).toISOString(), usdcPerHbar: poolPriceText(s) })),
      poolMovePercent: (poolMoveBps(p.samples) / 100).toFixed(2),
      oracleUsdPerHbar: formatUnits(p.oracle.answer, ORACLE_DECIMALS),
      oracleUpdatedAt: new Date(Number(p.oracle.updatedAt) * 1000).toISOString(),
    },
  };
}

/** One tick: read, decide, act, record. */
export async function tick(deps: AgentDeps): Promise<TickResult> {
  const resumed = await recover(deps);
  if (resumed) return { kind: "resumed", receipt: resumed };

  const [state, p] = await Promise.all([readAccount(deps.publicClient, deps.account, [HBAR, deps.usdc]), deps.prices.read()]);
  const me = state.agents.find((a) => a.id === deps.agentId);
  if (!me || !me.active) return { kind: "waiting", why: `agent ${deps.agentId} is not active on chain` };

  const readings = readingsFor(deps, state, p);
  const decision: Decision = await deps.decider.decide(readings);
  if (decision.kind === "hold") {
    await deps.audit.recordHold({
      v: 1, kind: "hold", agentId: deps.agentId, account: deps.account, why: decision.why,
      inputs: inputsOf(p), time: new Date().toISOString(),
    });
    return { kind: "hold", why: decision.why };
  }
  const receipt = await executeSwap(deps, decision, p);
  return { kind: "swap", receipt };
}

