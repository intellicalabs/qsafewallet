import { formatUnits, getAddress, type Address, type PublicClient } from "viem";
import {
  HBAR, KeyCompromised, RevealStalled, readAccount, type Action, type Receipt, type Store, type AccountState,
} from "@rkw/core";
import type { AuditEntry, AuditSink } from "./audit.ts";
import type { DecisionSource, Decision } from "./decide.ts";
import {
  HBAR_DECIMALS,
  ORACLE_DECIMALS,
  USDC_DECIMALS,
  PriceBook,
  type Quoter,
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
  /** Pool quote used for `minAmountOut`; must point at the router the account swaps through. */
  quote: Quoter;
  prices: PriceBook;
  decider: DecisionSource;
  audit: AuditSink;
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
 * Waits for the signer to finish. A stalled reveal keeps retrying inside the signer, so the agent waits for it and
 * decides nothing meanwhile. A superseded key arrives as `KeyCompromised` and is turned back into its receipt.
 */
async function settle<T extends Receipt | null>(deps: AgentDeps, work: Promise<T>): Promise<Receipt | T> {
  try {
    return await work;
  } catch (e) {
    if (e instanceof RevealStalled) {
      deps.log("reveal stalled, still retrying");
      return settle(deps, e.completion);
    }
    if (e instanceof KeyCompromised) return e.receipt;
    throw e;
  }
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
  const receipt = await settle(deps, deps.signer.resume());
  if (receipt) {
    // A halted signer reports its superseded receipt on every resume; its entry was written when it happened.
    if (!draft && receipt.outcome === "superseded") return receipt;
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

/** Base units in one whole token. Only HBAR and the configured USDC are traded. */
function unitOf(deps: AgentDeps, token: Address): bigint {
  if (getAddress(token) === getAddress(HBAR)) return 10n ** BigInt(HBAR_DECIMALS);
  if (getAddress(token) === getAddress(deps.usdc)) return 10n ** BigInt(USDC_DECIMALS);
  throw new TickError(`no unit for token ${token}; pass minAmountOut for it`);
}

/**
 * Floor for a swap of `amountIn`: the quote for one whole `tokenIn`, scaled to `amountIn`, less slippage.
 * The real amount is never quoted, so the trade size does not reach the relay before its commit (SPEC section 6
 * rule 4). Price impact on the real size is not in this figure; `slippageBps` is what covers it.
 */
async function minAmountOutFor(deps: AgentDeps, req: SwapRequest): Promise<bigint> {
  const unit = unitOf(deps, req.tokenIn);
  const perUnit = await deps.quote(req.tokenIn, req.tokenOut, unit);
  return (perUnit * req.amountIn * (10_000n - deps.slippageBps)) / (unit * 10_000n);
}

/** Signs one swap through `submit` and writes its audit entry. `minAmountOut` defaults to `minAmountOutFor`. */
export async function executeSwap(deps: AgentDeps, req: SwapRequest, p: PriceReading): Promise<Receipt> {
  const minAmountOut = req.minAmountOut ?? (await minAmountOutFor(deps, req));
  const action: Action = { type: "swap", tokenIn: req.tokenIn, tokenOut: req.tokenOut, amountIn: req.amountIn, minAmountOut };
  const draft: Draft = {
    action: { tokenIn: req.tokenIn, tokenOut: req.tokenOut, amountIn: req.amountIn.toString(), minAmountOut: minAmountOut.toString() },
    why: req.why,
    inputs: inputsOf(p),
  };
  await saveDraft(deps.store, draft);
  deps.log(`submit: swap ${req.amountIn} of ${req.tokenIn} for ${req.tokenOut}, min ${minAmountOut}`);
  const receipt = await settle(deps, deps.signer.submit(action));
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
  const now = BigInt(p.pool.time);
  const symbolOf = (t: Address) => (getAddress(t) === getAddress(HBAR) ? "HBAR" : getAddress(t) === getAddress(deps.usdc) ? "USDC" : t);
  const decimalsOf = (t: Address) => (getAddress(t) === getAddress(HBAR) ? HBAR_DECIMALS : USDC_DECIMALS);
  const amount = (t: Address, v: bigint) => ({ base: v, display: formatUnits(v, decimalsOf(t)) });
  // The contract counts a spent total only while its window is open, so a lapsed total is shown as zero.
  const limits = (me?.rules ?? []).map((rule) => {
    const s = me?.spent?.find((x) => getAddress(x.token) === getAddress(rule.token));
    const spentToday = s && now < s.windowStart + 86_400n ? s.amount : 0n;
    return {
      sell: symbolOf(rule.token),
      token: rule.token,
      perAction: amount(rule.token, rule.perAction),
      perDay: amount(rule.token, rule.perDay),
      spentToday: amount(rule.token, spentToday),
      leftToday: amount(rule.token, rule.perDay > spentToday ? rule.perDay - spentToday : 0n),
    };
  });
  // Full trade that brings the USDC share to 50 percent at the pool price, in base units of the token sold.
  const gapUsdc = hbarValueUsdc > usdc ? (hbarValueUsdc - usdc) / 2n : (usdc - hbarValueUsdc) / 2n;
  const sellHbar = hbarValueUsdc > usdc;
  const fullIn = sellHbar ? (gapUsdc * 10n ** BigInt(HBAR_DECIMALS)) / p.pool.usdcPerHbar : gapUsdc;
  const sellToken = sellHbar ? HBAR : deps.usdc;
  const oracleUsdc = p.oracle ? (p.oracle.answer * 10n ** BigInt(USDC_DECIMALS)) / 10n ** BigInt(ORACLE_DECIMALS) : null;
  const poolVsOracleBps =
    oracleUsdc === null || oracleUsdc === 0n ? null : Number(((p.pool.usdcPerHbar - oracleUsdc) * 10_000n) / oracleUsdc);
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
    rebalance: {
      sell: symbolOf(sellToken),
      tokenIn: sellToken,
      tokenOut: sellHbar ? deps.usdc : HBAR,
      full: amount(sellToken, fullIn),
      half: amount(sellToken, fullIn / 2n),
      quarter: amount(sellToken, fullIn / 4n),
    },
    policy: { limits },
    pendingForOwner: state.pending.filter((x) => x.signerId === deps.agentId && x.expiresAt > now),
    prices: {
      poolUsdcPerHbar: poolPriceText(p.pool),
      poolSamples: p.samples.map((s) => ({ time: new Date(s.time * 1000).toISOString(), usdcPerHbar: poolPriceText(s) })),
      poolMovePercent: (poolMoveBps(p.samples) / 100).toFixed(2),
      // The oracle is context only: a failed read is shown as null with its error, and the tick goes on.
      oracleUsdPerHbar: p.oracle ? formatUnits(p.oracle.answer, ORACLE_DECIMALS) : null,
      oracleUpdatedAt: p.oracle ? new Date(Number(p.oracle.updatedAt) * 1000).toISOString() : null,
      ...(p.oracleError !== undefined ? { oracleError: p.oracleError } : {}),
      poolVsOraclePercent: poolVsOracleBps === null ? null : (poolVsOracleBps / 100).toFixed(2),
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

  if (p.oracleError !== undefined) deps.log(`oracle unavailable: ${p.oracleError}`);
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

