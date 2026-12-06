import type { Address, Hex } from "viem";
import { decodeAction, type Action } from "@rkw/core";
import { fmtToken, tokenMeta } from "./tokens";
import { shortAddr } from "./format";

export function signerName(id: number, ens: string | null): string {
  const label = id === 0 ? "owner" : `agent${id}`;
  return ens ? `${label}.${ens}` : id === 0 ? "Owner" : `Agent ${id}`;
}

export function signerLabel(id: number): string {
  return id === 0 ? "Owner" : `Agent ${id}`;
}

/** Keys are shown counted from 1. */
export const keyNo = (index: bigint) => `Key ${(index + 1n).toString()}`;

export function safeDecode(actionType: number, actionData: Hex): Action | null {
  try {
    return decodeAction(actionType, actionData);
  } catch {
    return null;
  }
}

export function actionTitle(a: Action | null, actionType?: number): string {
  if (!a) return `Unknown action (type ${actionType ?? "?"})`;
  switch (a.type) {
    case "swap":
      return `Swap ${fmtToken(a.amountIn, a.tokenIn)} for ${tokenMeta(a.tokenOut).symbol}`;
    case "transfer":
      return `Send ${fmtToken(a.amount, a.token)} to ${shortAddr(a.to)}`;
    case "addAgent":
      return `Add agent ${a.id}`;
    case "removeAgent":
      return `Remove agent ${a.id}`;
    case "approve":
      return `Approve swap #${a.pendingId.toString()}`;
    case "associate":
      return `Associate ${tokenMeta(a.token).symbol}`;
  }
}

export type Row = { label: string; value: string; mono?: boolean; address?: Address };

export function actionRows(a: Action, ens: string | null): Row[] {
  switch (a.type) {
    case "transfer":
      return [
        { label: "Token", value: tokenMeta(a.token).symbol },
        { label: "Recipient", value: a.to, mono: true, address: a.to },
        { label: "Amount", value: fmtToken(a.amount, a.token, tokenMeta(a.token).decimals) },
        { label: "Base units", value: a.amount.toString(), mono: true },
      ];
    case "swap":
      return [
        { label: "Sell", value: fmtToken(a.amountIn, a.tokenIn, tokenMeta(a.tokenIn).decimals) },
        { label: "Buy at least", value: fmtToken(a.minAmountOut, a.tokenOut, tokenMeta(a.tokenOut).decimals) },
      ];
    case "addAgent":
      return [
        { label: "Agent id", value: String(a.id) },
        { label: "Name", value: signerName(a.id, ens) },
        { label: "First key", value: a.firstKey, mono: true, address: a.firstKey },
        ...[a.a, a.b].flatMap((r) => [
          { label: `${tokenMeta(r.token).symbol} per action`, value: fmtToken(r.perAction, r.token, tokenMeta(r.token).decimals) },
          { label: `${tokenMeta(r.token).symbol} per day`, value: fmtToken(r.perDay, r.token, tokenMeta(r.token).decimals) },
        ]),
      ];
    case "removeAgent":
      return [
        { label: "Agent id", value: String(a.id) },
        { label: "Name", value: signerName(a.id, ens) },
      ];
    case "approve":
      return [{ label: "Pending swap", value: `#${a.pendingId.toString()}` }];
    case "associate":
      return [{ label: "Token", value: a.token, mono: true, address: a.token }];
  }
}

export function outcomeText(outcome: string, reason?: string): string {
  switch (outcome) {
    case "executed":
      return "Executed.";
    case "pending":
      return "Waiting for the owner's approval.";
    case "refused":
      return `Refused: ${reason ?? "unknown"}. Nothing moved.`;
    case "failed":
      return `Failed: ${reason ?? "execution_failed"}. Nothing moved.`;
    case "superseded":
      return "Another action used this key first. Signing has stopped.";
    case "removed":
      return "The signer is no longer active.";
    default:
      return outcome;
  }
}
