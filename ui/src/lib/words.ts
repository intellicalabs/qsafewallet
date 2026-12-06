/* Plain sentences for the interface. Nothing technical here: keys, hashes and ids live behind Details. */
import { decodeAbiParameters, type Hex } from "viem";
import type { AccountState, Action, HistoryItem, PendingSwap } from "@rkw/core";
import { fmtToken, tokenMeta } from "./tokens";
import { safeDecode } from "./describe";
import { shortAddr } from "./format";

export type Names = (id: number) => string;

export const defaultName: Names = (id) => (id === 0 ? "You" : `Agent ${id}`);

/** A refusal reason from the contract, said plainly. The raw reason stays in Details. */
export function plainReason(reason: string | undefined, who: string): string {
  const r = (reason ?? "").toLowerCase();
  if (/token|pair|not_allowed|allowed/.test(r)) return `${who} may only trade its two tokens. Nothing moved.`;
  if (/day|daily/.test(r)) return `It was over ${who}'s daily limit. Nothing moved.`;
  if (/per_action|limit|over/.test(r)) return `It was over ${who}'s limit per trade. Nothing moved.`;
  if (/slippage|min|price|amount_out|insufficient_output/.test(r)) return `The price moved past the limit ${who} set. Nothing moved.`;
  if (/balance|insufficient/.test(r)) return "There was not enough in the wallet. Nothing moved.";
  if (/expired/.test(r)) return "It expired first. Nothing moved.";
  return "Nothing moved.";
}

export function receivedOf(result: Hex | undefined): bigint | null {
  if (!result || result === "0x") return null;
  try {
    return decodeAbiParameters([{ type: "uint256" }], result)[0];
  } catch {
    return null;
  }
}

export type Result = "Done" | "Refused" | "Failed" | "Waiting" | "Approved" | "Expired" | "Cancelled";

export type Line = {
  id: string;
  item: HistoryItem;
  action: Action | null;
  time: number;
  /** The sentence shown in lists. */
  text: string;
  /** The short title of the row sheet. */
  head: string;
  result: Result;
  why?: string;
  /** For an approval line: the agent whose swap it concerns. */
  agentId?: number;
};

function swapWords(a: Extract<Action, { type: "swap" }>, received: bigint | null): string {
  const out = received !== null ? fmtToken(received, a.tokenOut) : tokenMeta(a.tokenOut).symbol;
  return `${fmtToken(a.amountIn, a.tokenIn)} for ${out}`;
}

/** Turns the history into sentences, newest first. Approvals and requests are matched by pending id. */
export function lines(history: HistoryItem[], account: AccountState | null, name: Names): Line[] {
  const requests = new Map<string, HistoryItem>();
  const approvals = new Map<string, HistoryItem>();
  for (const h of history) {
    if (h.kind === "pending" && h.pendingId !== undefined) requests.set(h.pendingId.toString(), h);
    const a = h.signerId === 0 ? safeDecode(h.actionType, h.actionData) : null;
    if (a?.type === "approve") approvals.set(a.pendingId.toString(), h);
  }
  return history.map((h) => {
    const a = safeDecode(h.actionType, h.actionData);
    const id = `${h.tx}:${h.signerId}:${h.index}`;
    const time = Number(h.time) * 1000;
    const who = name(h.signerId);
    const base = { id, item: h, action: a, time };
    const res: Result = h.kind === "executed" ? "Done" : h.kind === "refused" ? "Refused" : h.kind === "failed" ? "Failed" : "Waiting";
    if (h.signerId === 0) {
      if (!a) return { ...base, text: "You signed an action", head: "Signed an action", result: res };
      switch (a.type) {
        case "transfer":
          return { ...base, text: `You sent ${fmtToken(a.amount, a.token)} to ${shortAddr(a.to)}`, head: res === "Done" ? `Sent ${fmtToken(a.amount, a.token)}` : `Tried to send ${fmtToken(a.amount, a.token)}`, result: res, why: res === "Done" ? undefined : plainReason(h.reason, "You") };
        case "swap":
          return { ...base, text: `You swapped ${swapWords(a, receivedOf(h.result))}`, head: res === "Done" ? `Swapped ${swapWords(a, receivedOf(h.result))}` : `Tried to swap ${swapWords(a, receivedOf(h.result))}`, result: res };
        case "addAgent":
          return { ...base, text: `You added ${name(a.id)} as an agent`, head: res === "Done" ? `Added ${name(a.id)}` : `Tried to add ${name(a.id)}`, result: res };
        case "removeAgent":
          return { ...base, text: `You removed ${name(a.id)}`, head: res === "Done" ? `Removed ${name(a.id)}` : `Tried to remove ${name(a.id)}`, result: res };
        case "associate":
          return { ...base, text: `You turned on ${tokenMeta(a.token).symbol} for this wallet`, head: res === "Done" ? `Turned on ${tokenMeta(a.token).symbol}` : `Tried to turn on ${tokenMeta(a.token).symbol}`, result: res };
        case "approve": {
          const req = requests.get(a.pendingId.toString());
          const ra = req ? safeDecode(req.actionType, req.actionData) : null;
          const agent = req ? name(req.signerId) : "an agent";
          const what = ra?.type === "swap" ? `${agent}'s swap of ${swapWords(ra, receivedOf(h.result))}` : `${agent}'s request`;
          return {
            ...base,
            text: res === "Done" ? `You approved ${what}` : `Your approval of ${what} did not go through`,
            head: `${res === "Done" ? "Approved" : "Tried to approve"} ${ra?.type === "swap" ? swapWords(ra, receivedOf(h.result)) : "a request"}`,
            result: res === "Done" ? "Approved" : res,
            why: res === "Done" ? undefined : plainReason(h.reason, agent),
            agentId: req?.signerId,
          };
        }
      }
    }
    if (a?.type !== "swap") return { ...base, text: `${who} signed an action`, head: "Signed an action", result: res };
    const words = swapWords(a, receivedOf(h.result));
    if (h.kind === "executed") return { ...base, text: `${who} swapped ${words}`, head: `Swapped ${words}`, result: res };
    if (h.kind === "refused")
      return { ...base, text: `${who} tried to swap ${words}`, head: `Refused a swap of ${words}`, result: res, why: plainReason(h.reason, who) };
    if (h.kind === "failed")
      return { ...base, text: `${who}'s swap of ${words} did not go through`, head: `Tried to swap ${words}`, result: res, why: plainReason(h.reason, who) };
    const pid = h.pendingId?.toString() ?? "";
    const waiting = !!account?.pending.some((p) => p.pendingId.toString() === pid);
    const approved = approvals.has(pid);
    const agentOff = account ? account.agents.some((x) => x.id === h.signerId && !x.active) : false;
    const r: Result = waiting ? "Waiting" : approved ? "Approved" : agentOff ? "Cancelled" : "Expired";
    return { ...base, text: `${who} asked to swap ${words}`, head: `Asked to swap ${words}`, result: r, agentId: h.signerId };
  });
}

/** Past approvals: what you approved, and requests that ended without one. */
export function pastApprovals(all: Line[]): Line[] {
  return all
    .filter((l) => (l.item.signerId === 0 && l.action?.type === "approve") || (l.item.kind === "pending" && (l.result === "Expired" || l.result === "Cancelled")))
    .map((l) => {
      if (l.item.signerId !== 0) {
        const tail = l.result === "Expired" ? "expired before you approved it" : "was cancelled";
        const [who, words] = l.text.split(" asked to swap ");
        return { ...l, text: `${who}'s swap of ${words} ${tail}` };
      }
      return l;
    });
}

export function pendingWords(p: PendingSwap, name: Names): { agent: string; ask: string; min: string; short: string } {
  const agent = name(p.signerId);
  if (p.action.type !== "swap") return { agent, ask: `${agent} wants to act.`, min: "", short: `${agent} wants to act` };
  const s = p.action;
  return {
    agent,
    short: `${agent} wants to swap ${fmtToken(s.amountIn, s.tokenIn)} for ${tokenMeta(s.tokenOut).symbol}`,
    ask: `${agent} wants to swap ${fmtToken(s.amountIn, s.tokenIn)} for at least ${fmtToken(s.minAmountOut, s.tokenOut)}.`,
    min: `${fmtToken(s.amountIn, s.tokenIn)} for at least ${fmtToken(s.minAmountOut, s.tokenOut)}`,
  };
}

/** Title for an action the owner signs, as the progress sheet shows it. */
export function actionDoing(a: Action | null, name: Names): string {
  if (!a) return "Finishing your last action";
  switch (a.type) {
    case "transfer":
      return `Sending ${fmtToken(a.amount, a.token)}`;
    case "swap":
      return `Swapping ${fmtToken(a.amountIn, a.tokenIn)}`;
    case "addAgent":
      return `Adding ${name(a.id)}`;
    case "removeAgent":
      return `Removing ${name(a.id)}`;
    case "approve":
      return "Approving the swap";
    case "associate":
      return `Turning on ${tokenMeta(a.token).symbol}`;
  }
}

/** Title for the progress sheet once the action has finished: a verb in the past. */
export function actionDoneTitle(a: Action | null, name: Names): string {
  if (!a) return "Finished";
  switch (a.type) {
    case "transfer":
      return `Sent ${fmtToken(a.amount, a.token)}`;
    case "swap":
      return `Swapped ${fmtToken(a.amountIn, a.tokenIn)}`;
    case "addAgent":
      return `Added ${name(a.id)}`;
    case "removeAgent":
      return `Removed ${name(a.id)}`;
    case "approve":
      return "Approved";
    case "associate":
      return `Turned on ${tokenMeta(a.token).symbol}`;
  }
}

export function actionDone(a: Action | null, name: Names): string {
  if (!a) return "Your last action finished.";
  switch (a.type) {
    case "transfer":
      return `Sent ${fmtToken(a.amount, a.token)}.`;
    case "swap":
      return "Swapped.";
    case "addAgent":
      return `${name(a.id)} is trading.`;
    case "removeAgent":
      return `${name(a.id)} is removed.`;
    case "approve":
      return "Approved.";
    case "associate":
      return `${tokenMeta(a.token).symbol} is on.`;
  }
}

export function dayLabel(t: number): string {
  const d = new Date(t);
  const n = new Date();
  const k = (x: Date) => x.toDateString();
  if (k(d) === k(n)) return "Today";
  const y = new Date(n);
  y.setDate(n.getDate() - 1);
  if (k(d) === k(y)) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
}

export const clock = (t: number) => new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

export function when(t: number): string {
  const d = dayLabel(t);
  return d === "Today" ? clock(t) : `${d}, ${clock(t)}`;
}

export function expiresIn(ms: number): string {
  if (ms <= 0) return "Expired";
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return h ? `Expires in ${h} h ${m} min` : `Expires in ${m} min`;
}
