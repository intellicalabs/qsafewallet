import { decodeFunctionData, toEventSelector, type Address, type Hex } from "viem";
import { commitOf, digestOf, rotatingAccountAbi } from "@rkw/core";
import { CHAIN_ID } from "./config";

export class MirrorError extends Error {
  override name = "MirrorError";
}

async function getJson(url: string): Promise<unknown> {
  const r = await fetch(url);
  if (!r.ok) throw new MirrorError(`Mirror node answered ${r.status} for ${new URL(url).pathname}`);
  return r.json();
}

const COMMITTED_TOPIC = toEventSelector("Committed(bytes32,uint64)");

/**
 * The history gives only the reveal transaction. The commit is found by rebuilding c from
 * the reveal's input and looking up its Committed log.
 */
export async function findCommitTx(mirrorUrl: string, account: Address, revealTx: Hex): Promise<Hex | null> {
  const res = (await getJson(`${mirrorUrl}/api/v1/contracts/results/${revealTx}`)) as { function_parameters?: Hex };
  if (!res.function_parameters) throw new MirrorError("Reveal input not found on the mirror node");
  const call = decodeFunctionData({ abi: rotatingAccountAbi, data: res.function_parameters });
  if (call.functionName !== "reveal") throw new MirrorError(`Transaction is not a reveal: ${call.functionName}`);
  const [signerId, index, nextKey, actionType, actionData, salt, signature] = call.args as unknown as [
    number, bigint, Address, number, Hex, Hex, Hex,
  ];
  const digest = digestOf({ chainId: CHAIN_ID, account, signerId: Number(signerId), index, nextKey, actionType: Number(actionType), salt, actionData });
  const c = commitOf(digest, signature);
  const logs = (await getJson(
    `${mirrorUrl}/api/v1/contracts/${account}/results/logs?topic0=${COMMITTED_TOPIC}&topic1=${c}&limit=1&order=asc`,
  )) as { logs?: { transaction_hash?: Hex }[] };
  return logs.logs?.[0]?.transaction_hash ?? null;
}

export type AuditEntry = {
  v: 1;
  agentId: number;
  account: Address;
  index: string;
  why: string;
  outcome: string;
  reason?: string;
  pendingId?: string;
  commitTx?: Hex;
  revealTx?: Hex;
  time?: string;
};

function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** Latest audit entries, keyed by `${agentId}:${index}` and by `p:${pendingId}`. Malformed messages are skipped. */
export async function readAudit(mirrorUrl: string, topicId: string, account: Address): Promise<Map<string, AuditEntry>> {
  const res = (await getJson(`${mirrorUrl}/api/v1/topics/${topicId}/messages?order=desc&limit=100`)) as {
    messages?: { message: string }[];
  };
  const out = new Map<string, AuditEntry>();
  for (const m of res.messages ?? []) {
    let e: AuditEntry;
    try {
      e = JSON.parse(decodeBase64Utf8(m.message)) as AuditEntry;
    } catch {
      continue;
    }
    if (e?.v !== 1 || typeof e.agentId !== "number" || typeof e.index !== "string") continue;
    if (e.account && e.account.toLowerCase() !== account.toLowerCase()) continue;
    const key = `${e.agentId}:${e.index}`;
    if (!out.has(key)) out.set(key, e);
    if (e.pendingId && !out.has(`p:${e.pendingId}`)) out.set(`p:${e.pendingId}`, e);
  }
  return out;
}
