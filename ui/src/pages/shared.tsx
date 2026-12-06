import type { Action, HistoryItem, PendingSwap } from "@rkw/core";
import { useApp } from "../state/app";
import { useActions } from "../state/actions";
import { useNow } from "../state/data";
import { actionTitle, safeDecode, signerName } from "../lib/describe";
import { fmtAgo } from "../lib/format";
import { fmtToken, tokenMeta } from "../lib/tokens";
import { St, TimeLeft, type Status } from "../components/ui";
import { Ic, type IconName } from "../components/Icons";

export const STATUS: Record<HistoryItem["kind"], Status> = {
  executed: "Executed",
  refused: "Refused",
  failed: "Failed",
  pending: "Waiting",
};

export function iconOf(a: Action | null): IconName {
  if (!a) return "key";
  if (a.type === "swap") return "swap";
  if (a.type === "transfer") return "send";
  if (a.type === "removeAgent") return "minus";
  if (a.type === "approve") return "check";
  return "key";
}

export const TYPE_LABEL: Record<Action["type"], string> = {
  swap: "Swap",
  transfer: "Transfer",
  addAgent: "AddAgent",
  removeAgent: "RemoveAgent",
  approve: "Approve",
  associate: "Associate",
};

export function pendingTitle(p: PendingSwap, withMin = false): string {
  if (p.action.type !== "swap") return actionTitle(p.action);
  const s = p.action;
  return withMin
    ? `Swap ${fmtToken(s.amountIn, s.tokenIn)} for at least ${fmtToken(s.minAmountOut, s.tokenOut)}`
    : `Swap ${fmtToken(s.amountIn, s.tokenIn)} for ${tokenMeta(s.tokenOut).symbol}`;
}

/** Compact queue item, as on Home. */
export function QueueItem({ p }: { p: PendingSwap }) {
  const { config } = useApp();
  const { canSign, openFlow } = useActions();
  const now = useNow(1000);
  const expired = Number(p.expiresAt) * 1000 <= now;
  return (
    <li className="li">
      <span className="tx-ic">
        <Ic name="swap" size={18} />
      </span>
      <div className="li-main">
        <div className="li-t">{pendingTitle(p)}</div>
        <div className="li-s">
          {signerName(p.signerId, config.ensName)}, <TimeLeft to={p.expiresAt} />
        </div>
      </div>
      <button
        className="btn btn-p btn-sm"
        disabled={!canSign.ok || expired}
        title={canSign.ok ? undefined : canSign.reason}
        onClick={() => openFlow({ kind: "review", action: { type: "approve", pendingId: p.pendingId } })}
      >
        Approve
      </button>
    </li>
  );
}

export function HistoryItemRow({ h }: { h: HistoryItem }) {
  const { config } = useApp();
  const now = useNow(15_000);
  const a = safeDecode(h.actionType, h.actionData);
  return (
    <li className="li">
      <span className="tx-ic">
        <Ic name={iconOf(a)} size={18} />
      </span>
      <div className="li-main">
        <div className="li-t">{actionTitle(a, h.actionType)}</div>
        <div className="li-s">
          {signerName(h.signerId, config.ensName)}, {fmtAgo(h.time, now)}
        </div>
      </div>
      <St s={STATUS[h.kind]} />
    </li>
  );
}

export function BusyNote() {
  const { canSign, busy } = useActions();
  if (!busy || canSign.ok) return null;
  return <div className="busy">An owner action is in flight. The next one can start when it is revealed.</div>;
}
