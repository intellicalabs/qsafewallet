import { appendFile } from "node:fs/promises";
import type { Address, Hex } from "viem";
import { Client, PrivateKey, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import type { Outcome } from "@rkw/core";

/** SPEC section 7. */
export type AuditEntry = {
  v: 1;
  agentId: number;
  account: Address;
  index: string;
  action: { tokenIn: Address; tokenOut: Address; amountIn: string; minAmountOut: string };
  why: string;
  inputs: { poolPrice: string; oraclePrice: string };
  outcome: Outcome;
  reason?: string;
  pendingId?: string;
  commitTx: Hex;
  revealTx: Hex;
  time: string;
};

/** Local file only. A hold is never sent to the topic. */
export type HoldEntry = {
  v: 1;
  kind: "hold";
  agentId: number;
  account: Address;
  why: string;
  inputs: { poolPrice: string; oraclePrice: string };
  time: string;
};

export const MAX_ENTRY_BYTES = 1023;
export const MAX_WHY_CHARS = 400;

export class AuditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuditError";
  }
}

export type HcsConfig = { operatorId: string; operatorKey: string; topicId: string };

/** HCS settings after the operator key was checked against the account on the mirror node. */
export type HcsOperator = { operatorId: string; key: PrivateKey; topicId: string };

/** The key the mirror node holds for an account: `GET /api/v1/accounts/{id}` field `key`. */
export type MirrorAccountKey = { _type?: string; key?: string };

const byteLength = (s: string) => new TextEncoder().encode(s).length;

export function clipWhy(why: string): string {
  const chars = [...why];
  return chars.length <= MAX_WHY_CHARS ? why : chars.slice(0, MAX_WHY_CHARS).join("");
}

/**
 * Serialises an entry to one line under 1024 bytes. `why` is capped at 400 characters by the spec.
 * If the line is still too large, `why` and then `reason` are shortened.
 */
export function serialiseEntry(entry: AuditEntry): string {
  const e: AuditEntry = { ...entry, why: clipWhy(entry.why) };
  let line = JSON.stringify(e);
  while (byteLength(line) > MAX_ENTRY_BYTES && e.why.length > 0) {
    const chars = [...e.why];
    e.why = chars.slice(0, Math.max(0, chars.length - 16)).join("");
    line = JSON.stringify(e);
  }
  while (byteLength(line) > MAX_ENTRY_BYTES && e.reason && e.reason.length > 0) {
    const chars = [...e.reason];
    e.reason = chars.slice(0, Math.max(0, chars.length - 16)).join("");
    line = JSON.stringify(e);
  }
  if (byteLength(line) > MAX_ENTRY_BYTES) {
    throw new AuditError(`audit entry is ${byteLength(line)} bytes, limit ${MAX_ENTRY_BYTES}`);
  }
  return line;
}

/**
 * A raw hex key carries no curve, so both parses are tried and the one whose public key the mirror node holds for
 * the account wins. Same rule as `cli/src/topic.ts`, so a key that passed `topic create` also signs audit entries.
 */
export function matchOperatorKey(operatorId: string, encoded: string, onChain: MirrorAccountKey): PrivateKey {
  const raw = encoded.trim().replace(/^0x/i, "");
  let candidates: PrivateKey[];
  try {
    candidates = PrivateKey.isDerKey(raw)
      ? [PrivateKey.fromStringDer(raw)]
      : /^[\da-f]{64}$/i.test(raw)
        ? [PrivateKey.fromStringECDSA(raw), PrivateKey.fromStringED25519(raw)]
        : [];
  } catch {
    candidates = [];
  }
  if (candidates.length === 0) throw new AuditError("HEDERA_OPERATOR_KEY is not a DER encoded key or a 32 byte hex key");
  const want = onChain.key?.toLowerCase();
  const match = candidates.find((k) => k.publicKey.toStringRaw().toLowerCase() === want);
  if (!match) throw new AuditError(`HEDERA_OPERATOR_KEY does not match the ${onChain._type ?? "unknown"} key of ${operatorId}`);
  return match;
}

/** Checks the operator key against the mirror node before any action, so a bad key cannot fail after a swap lands. */
export async function verifyOperator(cfg: HcsConfig, mirrorUrl: string): Promise<HcsOperator> {
  const url = `${mirrorUrl.replace(/\/+$/, "")}/api/v1/accounts/${encodeURIComponent(cfg.operatorId)}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new AuditError(`mirror node returned HTTP ${response.status} for operator ${cfg.operatorId}`);
  const body = (await response.json()) as { key?: MirrorAccountKey };
  return { operatorId: cfg.operatorId, key: matchOperatorKey(cfg.operatorId, cfg.operatorKey, body.key ?? {}), topicId: cfg.topicId };
}

/** Where the tick records entries; `AuditLog` is the production one. */
export type AuditSink = {
  recordAction(entry: AuditEntry): Promise<{ line: string; topicSequence: string }>;
  recordHold(entry: HoldEntry): Promise<string>;
};

export class AuditLog implements AuditSink {
  constructor(
    private readonly localPath: string,
    private readonly hcs: HcsOperator | null,
  ) {}

  /** Appends the entry to the local file, then submits the same line to the topic. */
  async recordAction(entry: AuditEntry): Promise<{ line: string; topicSequence: string }> {
    if (!this.hcs) {
      throw new AuditError("HEDERA_OPERATOR_ID, HEDERA_OPERATOR_KEY and AUDIT_TOPIC_ID are required for an action entry");
    }
    const line = serialiseEntry(entry);
    await appendFile(this.localPath, line + "\n", { mode: 0o600 });
    const topicSequence = await this.submit(this.hcs, line);
    return { line, topicSequence };
  }

  async recordHold(entry: HoldEntry): Promise<string> {
    const line = JSON.stringify({ ...entry, why: clipWhy(entry.why) });
    await appendFile(this.localPath, line + "\n", { mode: 0o600 });
    return line;
  }

  private async submit(cfg: HcsOperator, line: string): Promise<string> {
    const client = Client.forTestnet().setOperator(cfg.operatorId, cfg.key);
    try {
      const response = await new TopicMessageSubmitTransaction()
        .setTopicId(cfg.topicId)
        .setMessage(line)
        .setMaxChunks(1)
        .execute(client);
      const receipt = await response.getReceipt(client);
      if (receipt.topicSequenceNumber === null) {
        throw new AuditError(`topic ${cfg.topicId} returned no sequence number`);
      }
      return receipt.topicSequenceNumber.toString();
    } finally {
      client.close();
    }
  }
}
