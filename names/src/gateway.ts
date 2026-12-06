// CCIP-Read (ERC-3668) gateway for the ENS OffchainResolver. Every answer is read live from the Hedera account.
import {
  type Address,
  type Hex,
  type PublicClient,
  createPublicClient,
  decodeFunctionData,
  encodeAbiParameters,
  encodePacked,
  getAddress,
  hexToBytes,
  http,
  isAddress,
  isHex,
  keccak256,
  parseAbi,
  serializeSignature,
  zeroAddress,
} from "viem";
import { sign } from "viem/accounts";
import { hederaTestnet } from "viem/chains";

export const resolverServiceAbi = parseAbi(["function resolve(bytes name, bytes data) view returns (bytes)"]);

export const recordsAbi = parseAbi([
  "function addr(bytes32 node) view returns (address)",
  "function addr(bytes32 node, uint256 coinType) view returns (bytes)",
  "function text(bytes32 node, string key) view returns (string)",
]);

// Subset of contracts/src/IRotatingAccount.sol. Kept inline so this package does not depend on @rkw/core.
export const accountReadAbi = parseAbi([
  "struct Rule { address token; uint256 perAction; uint256 perDay; }",
  "function retired() view returns (uint64)",
  "function signers(uint32 id) view returns (address key, uint64 index, bool active, bool everExisted)",
  "function policyOf(uint32 id) view returns (Rule a, Rule b)",
  "function spentOf(uint32 id, address token) view returns (uint256 amount, uint64 windowStart)",
]);

export const COIN_TYPE_ETH = 60n;
export const COIN_TYPE_HEDERA_TESTNET = 0x80000128n; // ENSIP-11: 0x80000000 | 296
export const EXPIRY_SECONDS = 30n;
const SPEND_WINDOW_SECONDS = 86400n;

export type Rule = { token: Address; perAction: bigint; perDay: bigint };
export type SignerRecord = { key: Address; index: bigint; active: boolean; everExisted: boolean };
export type Spent = { amount: bigint; windowStart: bigint };

/** The chain reads the gateway needs. Swapped for a stub in tests. */
export interface AccountReader {
  signers(id: number): Promise<SignerRecord>;
  policyOf(id: number): Promise<[Rule, Rule]>;
  spentOf(id: number, token: Address): Promise<Spent>;
  retired(): Promise<bigint>;
}

export function viemAccountReader(client: PublicClient, account: Address): AccountReader {
  const read = { address: account, abi: accountReadAbi } as const;
  return {
    async signers(id) {
      const [key, index, active, everExisted] = await client.readContract({ ...read, functionName: "signers", args: [id] });
      return { key, index, active, everExisted };
    },
    async policyOf(id) {
      const [a, b] = await client.readContract({ ...read, functionName: "policyOf", args: [id] });
      return [a, b];
    },
    async spentOf(id, token) {
      const [amount, windowStart] = await client.readContract({ ...read, functionName: "spentOf", args: [id, token] });
      return { amount, windowStart };
    },
    async retired() {
      return client.readContract({ ...read, functionName: "retired" });
    },
  };
}

export class GatewayError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "GatewayError";
  }
}

export type GatewayConfig = {
  account: Address;
  ensName: string;
  resolver: Address;
  signerKey: Hex;
  reader: AccountReader;
  /** Unix seconds. */
  now?: () => bigint;
};

type Target = { kind: "wallet" } | { kind: "signer"; id: number } | { kind: "none" };

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const UINT32_MAX = 0xffffffffn;

export function dnsDecode(encoded: Hex): string {
  const bytes = hexToBytes(encoded);
  const labels: string[] = [];
  let i = 0;
  for (;;) {
    if (i >= bytes.length) throw new GatewayError(400, "malformed DNS name");
    const len = bytes[i]!;
    if (len === 0) break;
    if (i + 1 + len > bytes.length) throw new GatewayError(400, "malformed DNS name");
    labels.push(new TextDecoder("utf-8", { fatal: true }).decode(bytes.slice(i + 1, i + 1 + len)));
    i += 1 + len;
  }
  return labels.join(".");
}

export function targetOf(name: string, ensName: string): Target {
  const n = name.toLowerCase();
  const root = ensName.toLowerCase();
  if (n === root) return { kind: "wallet" };
  if (!n.endsWith(`.${root}`)) return { kind: "none" };
  const label = n.slice(0, -(root.length + 1));
  if (label === "owner") return { kind: "signer", id: 0 };
  const m = /^agent([1-9][0-9]*)$/.exec(label);
  if (m === null) return { kind: "none" };
  const id = BigInt(m[1]!);
  if (id > UINT32_MAX) return { kind: "none" };
  return { kind: "signer", id: Number(id) };
}

function jsonBig(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
}

async function liveSigner(reader: AccountReader, id: number): Promise<SignerRecord | null> {
  const s = await reader.signers(id);
  if (!s.everExisted || !s.active || s.key === zeroAddress) return null;
  return s;
}

async function textOf(cfg: GatewayConfig, target: Target, key: string, now: bigint): Promise<string> {
  if (target.kind === "none") return "";
  if (target.kind === "wallet") {
    switch (key) {
      case "description":
        return `Rotating key wallet on Hedera testnet. Account ${cfg.account}`;
      case "url":
        return `https://hashscan.io/testnet/contract/${cfg.account}`;
      case "key.retired":
        return (await cfg.reader.retired()).toString();
      default:
        return "";
    }
  }
  const s = await liveSigner(cfg.reader, target.id);
  if (s === null) return "";
  const isAgent = target.id !== 0;
  switch (key) {
    case "signer.id":
      return target.id.toString();
    case "key.index":
      return s.index.toString();
    case "description":
      return isAgent ? `Agent ${target.id} of ${cfg.ensName}` : "";
    case "policy": {
      if (!isAgent) return "";
      const rules = await cfg.reader.policyOf(target.id);
      return jsonBig(rules.map((r) => ({ token: r.token, perAction: r.perAction, perDay: r.perDay })));
    }
    case "spent": {
      if (!isAgent) return "";
      const rules = await cfg.reader.policyOf(target.id);
      const rows = await Promise.all(
        rules.map(async (r) => {
          const sp = await cfg.reader.spentOf(target.id, r.token);
          // SPEC 4: the total counts only while the 24 hour window is open.
          const open = now < sp.windowStart + SPEND_WINDOW_SECONDS;
          return { token: r.token, amount: open ? sp.amount : 0n, windowStart: sp.windowStart };
        }),
      );
      return jsonBig(rows);
    }
    default:
      return "";
  }
}

async function addressOf(cfg: GatewayConfig, target: Target): Promise<Address | null> {
  if (target.kind === "none") return null;
  if (target.kind === "wallet") return cfg.account;
  const s = await liveSigner(cfg.reader, target.id);
  return s === null ? null : s.key;
}

/** Builds the ABI encoded record answer for one `resolve(name, data)` call. */
export async function answer(cfg: GatewayConfig, callData: Hex, now: bigint): Promise<Hex> {
  let name: Hex;
  let inner: Hex;
  try {
    const decoded = decodeFunctionData({ abi: resolverServiceAbi, data: callData });
    [name, inner] = decoded.args;
  } catch {
    throw new GatewayError(400, "callData is not resolve(bytes,bytes)");
  }
  const target = targetOf(dnsDecode(name), cfg.ensName);
  let query: ReturnType<typeof decodeFunctionData<typeof recordsAbi>>;
  try {
    query = decodeFunctionData({ abi: recordsAbi, data: inner });
  } catch {
    throw new GatewayError(400, `unsupported record selector ${inner.slice(0, 10)}`);
  }
  if (query.functionName === "addr" && query.args.length === 1) {
    const a = await addressOf(cfg, target);
    return encodeAbiParameters([{ type: "address" }], [a ?? zeroAddress]);
  }
  if (query.functionName === "addr" && query.args.length === 2) {
    const coin = query.args[1];
    const served = coin === COIN_TYPE_ETH || coin === COIN_TYPE_HEDERA_TESTNET;
    const a = served ? await addressOf(cfg, target) : null;
    return encodeAbiParameters([{ type: "bytes" }], [a ?? "0x"]);
  }
  if (query.functionName === "text") {
    const value = await textOf(cfg, target, query.args[1], now);
    return encodeAbiParameters([{ type: "string" }], [value]);
  }
  throw new GatewayError(400, "unsupported record function");
}

/**
 * SignatureVerifier.makeSignatureHash in ensdomains/offchain-resolver and ensdomains/ccip-tools:
 * keccak256(abi.encodePacked(hex"1900", target, expires, keccak256(request), keccak256(result))).
 * `target` is the resolver, `request` is the full `resolve(bytes,bytes)` call data from OffchainLookup.
 */
export function signatureHash(resolver: Address, expires: bigint, callData: Hex, result: Hex): Hex {
  return keccak256(
    encodePacked(
      ["bytes2", "address", "uint64", "bytes32", "bytes32"],
      ["0x1900", resolver, expires, keccak256(callData), keccak256(result)],
    ),
  );
}

/** Returns `abi.encode(result, uint64 expires, signature)` as the OffchainResolver callback expects. */
export async function signedResponse(cfg: GatewayConfig, sender: Address, callData: Hex): Promise<Hex> {
  // ERC-3668: "404 if the `sender` address is not supported by this gateway".
  if (getAddress(sender) !== getAddress(cfg.resolver)) {
    throw new GatewayError(404, "sender is not the configured resolver");
  }
  const now = cfg.now ? cfg.now() : BigInt(Math.floor(Date.now() / 1000));
  const result = await answer(cfg, callData, now);
  const expires = now + EXPIRY_SECONDS;
  // Raw hash: the 0x1900 prefix is already inside the packed data, so no EIP-191 wrapping.
  const signature = serializeSignature(
    await sign({ hash: signatureHash(cfg.resolver, expires, callData, result), privateKey: cfg.signerKey }),
  );
  return encodeAbiParameters([{ type: "bytes" }, { type: "uint64" }, { type: "bytes" }], [result, expires, signature]);
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

async function parseRequest(req: Request): Promise<{ sender: string; data: string }> {
  if (req.method === "GET") {
    // ERC-3668 GET form: {url}/{sender}/{data}.json
    const parts = new URL(req.url).pathname.split("/").filter((p) => p.length > 0);
    const last = parts.at(-1);
    const sender = parts.at(-2);
    if (last === undefined || sender === undefined || !last.endsWith(".json")) {
      throw new GatewayError(404, "expected /{sender}/{data}.json");
    }
    return { sender, data: last.slice(0, -".json".length) };
  }
  if (req.method === "POST") {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      throw new GatewayError(400, "body is not JSON");
    }
    if (typeof body !== "object" || body === null) throw new GatewayError(400, "body must be an object");
    const { sender, data } = body as Record<string, unknown>;
    if (typeof sender !== "string" || typeof data !== "string") {
      throw new GatewayError(400, "body needs sender and data strings");
    }
    return { sender, data };
  }
  throw new GatewayError(405, "method not allowed");
}

export function createHandler(cfg: GatewayConfig): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
    try {
      const { sender, data } = await parseRequest(req);
      if (!isAddress(sender, { strict: false })) throw new GatewayError(400, "sender is not an address");
      if (!isHex(data, { strict: true })) throw new GatewayError(400, "data is not hex");
      const out = await signedResponse(cfg, sender, data);
      return json(200, { data: out });
    } catch (e) {
      if (e instanceof GatewayError) return json(e.status, { message: e.message });
      // Chain read failures land here. ERC-3668 clients treat 5xx as a failed lookup.
      console.error(e);
      return json(502, { message: "upstream read failed" });
    }
  };
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (v === undefined || v === "") throw new Error(`missing env ${name}`);
  return v;
}

function requireAddress(name: string): Address {
  const v = requireEnv(name);
  if (!isAddress(v, { strict: false })) throw new Error(`env ${name} is not an address`);
  return getAddress(v);
}

if (import.meta.main) {
  const account = requireAddress("ACCOUNT");
  const resolver = requireAddress("RESOLVER_ADDRESS");
  const signerKey = requireEnv("GATEWAY_SIGNER_KEY");
  if (!isHex(signerKey, { strict: true }) || signerKey.length !== 66) {
    throw new Error("env GATEWAY_SIGNER_KEY must be a 32 byte hex key");
  }
  const port = Number(requireEnv("PORT"));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error("env PORT is not a port number");
  const client = createPublicClient({ chain: hederaTestnet, transport: http(requireEnv("RPC_URL")) });
  const handler = createHandler({
    account,
    ensName: requireEnv("ENS_NAME"),
    resolver,
    signerKey,
    reader: viemAccountReader(client as PublicClient, account),
  });
  const server = Bun.serve({ port, fetch: handler });
  console.log(`gateway listening on ${server.url}`);
}
