import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  isAddress,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet as viemHederaTestnet } from "viem/chains";
import { HBAR, createSigner, deriveKey, fileStore, hederaTestnet, newSeed } from "@rkw/core";
import { AuditLog, verifyOperator, type HcsConfig } from "./audit.ts";
import { DEFAULT_MODEL, Decider, type TokenChoice } from "./decide.ts";
import { PriceBook, HBAR_DECIMALS, USDC_DECIMALS, chainlinkOracle, routerQuoter } from "./prices.ts";
import { executeSwap, recover, tick, type AgentDeps, type SwapRequest } from "./tick.ts";

class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const AGENT_DIR = join(import.meta.dir, "..");

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new ConfigError(`${name} is not set`);
  return v;
}

function intEnv(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  if (!/^[0-9]+$/.test(v)) throw new ConfigError(`${name} must be a non negative integer, got ${v}`);
  return Number(v);
}

function addressEnv(name: string): Address {
  const v = need(name);
  if (!isAddress(v)) throw new ConfigError(`${name} is not an address: ${v}`);
  return getAddress(v);
}

// Required before any action: an action whose entry cannot be written would block every later tick.
function hcsConfig(): HcsConfig {
  const operatorId = process.env.HEDERA_OPERATOR_ID;
  const operatorKey = process.env.HEDERA_OPERATOR_KEY;
  const topicId = process.env.AUDIT_TOPIC_ID;
  if (!operatorId || !operatorKey || !topicId) {
    throw new ConfigError("HEDERA_OPERATOR_ID, HEDERA_OPERATOR_KEY and AUDIT_TOPIC_ID must be set together");
  }
  return { operatorId, operatorKey, topicId };
}

const tokens: TokenChoice[] = [
  { symbol: "HBAR", address: getAddress(HBAR), decimals: HBAR_DECIMALS },
  { symbol: "USDC", address: getAddress(hederaTestnet.usdc), decimals: USDC_DECIMALS },
];

function resolveToken(v: unknown): Address {
  if (typeof v !== "string") throw new ConfigError(`token must be a string, got ${String(v)}`);
  const bySymbol = tokens.find((t) => t.symbol === v.toUpperCase());
  if (bySymbol) return bySymbol.address;
  if (!isAddress(v)) throw new ConfigError(`unknown token ${v}`);
  return getAddress(v);
}

function parseForce(json: string): SwapRequest {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(json) as Record<string, unknown>;
  } catch (e) {
    throw new ConfigError(`--force takes a swap as JSON: ${(e as Error).message}`);
  }
  const int = (k: string, v: unknown): bigint => {
    if ((typeof v === "string" && /^[0-9]+$/.test(v)) || (typeof v === "number" && Number.isSafeInteger(v) && v >= 0)) {
      return BigInt(v);
    }
    throw new ConfigError(`${k} must be a base unit integer, got ${String(v)}`);
  };
  return {
    tokenIn: resolveToken(raw.tokenIn),
    tokenOut: resolveToken(raw.tokenOut),
    amountIn: int("amountIn", raw.amountIn),
    ...(raw.minAmountOut !== undefined ? { minAmountOut: int("minAmountOut", raw.minAmountOut) } : {}),
    why: typeof raw.why === "string" ? raw.why : "forced action",
  };
}

const log = (msg: string) => console.log(`[${new Date().toISOString()}] ${msg}`);

async function enroll(): Promise<void> {
  const agentId = intEnv("AGENT_ID", -1);
  if (agentId < 0) throw new ConfigError("AGENT_ID is not set");
  const account = addressEnv("ACCOUNT");
  const store = fileStore(need("SEED_PATH"));
  let seed = await store.get("seed");
  if (seed) {
    log("seed already exists, keeping it");
  } else {
    seed = newSeed();
    await store.set("seed", seed);
  }
  const { address } = deriveKey(seed, hederaTestnet.chainId, account, agentId, 0n);
  console.log(`agent ${agentId} key 0: ${address}`);
}

async function build(): Promise<AgentDeps> {
  const agentId = intEnv("AGENT_ID", -1);
  if (agentId < 0) throw new ConfigError("AGENT_ID is not set");
  const account = addressEnv("ACCOUNT");
  const rpcUrl = process.env.RPC_URL || hederaTestnet.rpcUrl;
  const feeKey = need("FEE_PAYER_KEY");
  const feePayer = privateKeyToAccount((feeKey.startsWith("0x") ? feeKey : `0x${feeKey}`) as Hex);
  const chain = { ...viemHederaTestnet, rpcUrls: { default: { http: [rpcUrl] } } };
  // viem 2.58 with TypeScript 5.9 infers a client type that does not assign to the bare `PublicClient` and
  // `WalletClient` names the core API takes, so the clients are widened here once.
  const publicClient = createPublicClient({ chain, transport: http(rpcUrl) }) as unknown as PublicClient;
  const walletClient = createWalletClient({ chain, transport: http(rpcUrl), account: feePayer }) as unknown as WalletClient;
  const store = fileStore(need("SEED_PATH"));
  const signer = createSigner({
    store,
    publicClient,
    walletClient,
    account,
    signerId: agentId,
    onEvent: (e) => log(`signer: ${e.state} ${e.c}${e.readyAt !== undefined ? ` ready at ${e.readyAt}` : ""}`),
  });
  const slippage = intEnv("SLIPPAGE_BPS", 100);
  if (slippage >= 10_000) throw new ConfigError("SLIPPAGE_BPS must be below 10000");
  const strategy = await readFile(join(AGENT_DIR, "strategy.md"), "utf8");
  const quote = routerQuoter(publicClient, hederaTestnet.router, hederaTestnet.whbar);
  // Verified here, before any tick, so a key the topic would reject stops the agent before it trades.
  const hcs = await verifyOperator(hcsConfig(), process.env.MIRROR_URL || hederaTestnet.mirrorUrl);
  return {
    publicClient,
    signer,
    store,
    account,
    agentId,
    usdc: getAddress(hederaTestnet.usdc),
    slippageBps: BigInt(slippage),
    quote,
    prices: new PriceBook(quote, hederaTestnet.usdc, chainlinkOracle(publicClient, hederaTestnet.chainlinkHbarUsd)),
    decider: new Decider(strategy, tokens, process.env.LLM_MODEL || DEFAULT_MODEL, process.env.LLM_API_KEY || undefined),
    audit: new AuditLog(process.env.AUDIT_LOG_PATH || join(AGENT_DIR, `audit-${agentId}.jsonl`), hcs),
    log,
  };
}

/** True when the outcome means this signer must stop for good. */
function terminal(outcome: string): boolean {
  return outcome === "superseded" || outcome === "removed";
}

async function once(force: string | undefined): Promise<number> {
  const deps = await build();
  if (force !== undefined) {
    const req = parseForce(force);
    const left = await recover(deps);
    if (left) log(`finished outstanding index ${left.index}: ${left.outcome}`);
    if (left && terminal(left.outcome)) return 2;
    const p = await deps.prices.read();
    const r = await executeSwap(deps, req, p);
    log(`forced swap index ${r.index}: ${r.outcome}${r.reason ? ` (${r.reason})` : ""}`);
    return terminal(r.outcome) ? 2 : 0;
  }
  const r = await tick(deps);
  log(`tick: ${JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`);
  if ((r.kind === "swap" || r.kind === "resumed") && terminal(r.receipt.outcome)) return 2;
  return 0;
}

async function run(): Promise<number> {
  const deps = await build();
  const seconds = intEnv("AGENT_TICK_SECONDS", 60);
  if (seconds === 0) throw new ConfigError("AGENT_TICK_SECONDS must be positive");
  let stop = false;
  process.on("SIGINT", () => {
    stop = true;
  });
  process.on("SIGTERM", () => {
    stop = true;
  });
  while (!stop) {
    const started = Date.now();
    try {
      const r = await tick(deps);
      log(`tick: ${JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`);
      if ((r.kind === "swap" || r.kind === "resumed") && terminal(r.receipt.outcome)) {
        log(`stopping: outcome ${r.receipt.outcome}`);
        return 2;
      }
    } catch (e) {
      // An outstanding action is resumed at the start of the next tick.
      log(`tick failed: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
    }
    const wait = seconds * 1000 - (Date.now() - started);
    if (wait > 0 && !stop) await Bun.sleep(wait);
  }
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "enroll":
      await enroll();
      return 0;
    case "run":
      return run();
    case "once": {
      const i = rest.indexOf("--force");
      if (i >= 0 && rest[i + 1] === undefined) throw new ConfigError("--force needs a swap as JSON");
      return once(i >= 0 ? rest[i + 1] : undefined);
    }
    default:
      console.error("usage: bun run agent/src/index.ts enroll | run | once [--force '<swap JSON>']");
      return 64;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? `${e.name}: ${e.message}` : String(e));
    process.exit(1);
  },
);
