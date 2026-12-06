// Local proof of the agent tick on Anvil: readings, decision to swap, commit then reveal, audit entry.
// Run from the repository root after `cd contracts && forge build`:
//   bun run agent/test/tick.local.ts
// No testnet, no real keys, no model call, no HCS and no mirror node. The decision, the oracle and the audit sink are
// stubbed here through the tick's dependencies; the pool price is read from MockRouter.

import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  parseEther,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  HBAR,
  ZERO_ACCOUNT,
  createSigner,
  deriveKey,
  memoryStore,
  newSeed,
  rotatingAccountAbi,
  type Action,
  type Receipt,
  type Rule,
  type Store,
  type SubmitEvent,
} from "@rkw/core";
import { PrivateKey } from "@hiero-ledger/sdk";
import { AuditError, matchOperatorKey, serialiseEntry, type AuditEntry, type AuditSink, type HoldEntry } from "../src/audit.ts";
import type { Decision, DecisionSource } from "../src/decide.ts";
import { PriceBook, routerQuoter, type OracleReader } from "../src/prices.ts";
import { recover, tick, type AgentDeps, type Signer } from "../src/tick.ts";

const ROOT = resolve(import.meta.dir, "../..");
const OUT_DIR = join(ROOT, "contracts", "out");
const WORK_DIR = join(import.meta.dir, ".tick-local");
const AUDIT_PATH = join(WORK_DIR, "audit.jsonl");
const ANVIL_DEV_KEY: Hex = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const CHAIN_ID = 31337;
const WAIT = 8n;
const OWNER_ID = 0;
const AGENT_ID = 1;
const TICK_TIMEOUT_MS = 90_000;

const PER_ACTION = 1_000_000n;
const PER_DAY = 10_000_000n;
const SWAP_OK = 500_000n;
const SWAP_OVER = 2_000_000n;
const ACCOUNT_FUNDING = parseEther("1");
const ROUTER_TOKEN_FUNDING = 10n ** 30n;
// MockRouter pays 2 token units per HBAR unit, so 10^8 HBAR units quote 2 * 10^8 USDC units, that is 200 USDC.
const ORACLE_ANSWER = 200n * 10n ** 8n;

class TestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TestError";
  }
}

// ---------- artifacts (copied from cli/test/e2e.local.ts) ----------

type Artifact = { abi: Abi; bytecode: Hex };

function findArtifact(name: string): string {
  const preferred = join(OUT_DIR, `${name}.sol`, `${name}.json`);
  if (existsSync(preferred)) return preferred;
  const stack = [OUT_DIR];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry);
      if (statSync(p).isDirectory()) stack.push(p);
      else if (entry === `${name}.json`) return p;
    }
  }
  throw new TestError(`artifact ${name}.json not found under ${OUT_DIR}; run forge build in contracts/`);
}

function loadArtifact(name: string): Artifact {
  const json = JSON.parse(readFileSync(findArtifact(name), "utf8"));
  const bytecode = json?.bytecode?.object as Hex | undefined;
  if (!bytecode || bytecode === "0x") throw new TestError(`artifact ${name} has no bytecode`);
  return { abi: json.abi as Abi, bytecode };
}

type AbiParam = { name: string; type: string };

function buildArgs(contract: string, abi: Abi, byName: Record<string, unknown>, byType: Record<string, unknown>): unknown[] {
  const c = abi.find((x) => x.type === "constructor") as { inputs?: AbiParam[] } | undefined;
  return (c?.inputs ?? []).map((inp) => {
    const key = inp.name.replace(/^_+|_+$/g, "").toLowerCase();
    if (key in byName) return byName[key];
    if (inp.type in byType) return byType[inp.type];
    throw new TestError(`${contract} constructor parameter ${inp.type} ${inp.name} has no value`);
  });
}

// ---------- anvil (copied from cli/test/e2e.local.ts) ----------

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const srv = createServer();
    srv.once("error", fail);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr === null || typeof addr === "string") return fail(new TestError("no port"));
      srv.close(() => ok(addr.port));
    });
  });
}

let anvil: ChildProcess | null = null;

function killAnvil(): void {
  if (anvil && anvil.exitCode === null && !anvil.killed) anvil.kill("SIGKILL");
  anvil = null;
}

process.on("exit", killAnvil);
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    killAnvil();
    process.exit(130);
  });
}

async function startAnvil(port: number): Promise<string> {
  anvil = spawn("anvil", ["--port", String(port), "--block-time", "1", "--chain-id", String(CHAIN_ID), "--silent"], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  anvil.stderr?.on("data", (d) => (stderr += String(d)));
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (anvil.exitCode !== null) throw new TestError(`anvil exited ${anvil.exitCode}: ${stderr}`);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      });
      if (res.ok) return url;
    } catch {
      // not listening yet
    }
    await Bun.sleep(100);
  }
  throw new TestError(`anvil did not start on ${url}: ${stderr}`);
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise<T>((_, fail) => {
      t = setTimeout(() => fail(new TestError(`${what} timed out after ${ms} ms`)), ms);
    }),
  ]);
}

// ---------- checks ----------

const failures: string[] = [];

/** Runs the checks of one step and prints one ok or FAIL line. */
function report(step: string, detail: string, checks: [boolean, string][]): void {
  const bad = checks.filter(([ok]) => !ok).map(([, what]) => what);
  for (const what of bad) failures.push(`${step}: ${what}`);
  console.log(`${bad.length ? "FAIL" : "ok  "} ${step}: ${detail}`);
}

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

// ---------- test wiring: stubs that replace the model, the oracle and HCS ----------

/** Local file sink in place of `AuditLog`, which requires HCS for an action entry. */
class LocalAuditSink implements AuditSink {
  private sequence = 0;
  constructor(private readonly path: string) {}
  async recordAction(entry: AuditEntry): Promise<{ line: string; topicSequence: string }> {
    const line = serialiseEntry(entry);
    appendFileSync(this.path, line + "\n");
    this.sequence += 1;
    return { line, topicSequence: `local-${this.sequence}` };
  }
  async recordHold(entry: HoldEntry): Promise<string> {
    const line = JSON.stringify(entry);
    appendFileSync(this.path, line + "\n");
    return line;
  }
}

/** Returns the next queued decision and keeps the readings it was given. */
class StubDecider implements DecisionSource {
  readonly queue: Decision[] = [];
  last: Record<string, any> | null = null;
  async decide(readings: unknown): Promise<Decision> {
    this.last = readings as Record<string, any>;
    const d = this.queue.shift();
    if (!d) throw new TestError("stub decider has no decision queued");
    return d;
  }
}

type AuditLine = Record<string, any>;

function auditLines(): { raw: string; entry: AuditLine }[] {
  if (!existsSync(AUDIT_PATH)) return [];
  return readFileSync(AUDIT_PATH, "utf8")
    .split("\n")
    .filter((l) => l.length > 0)
    .map((raw) => ({ raw, entry: JSON.parse(raw) as AuditLine }));
}

const byteLength = (s: string) => new TextEncoder().encode(s).length;

// ---------- main ----------

async function main(): Promise<void> {
  rmSync(WORK_DIR, { recursive: true, force: true });
  mkdirSync(WORK_DIR, { recursive: true });

  const port = await freePort();
  const rpcUrl = await startAnvil(port);
  const chain = defineChain({
    id: CHAIN_ID,
    name: "anvil",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  const publicClient = createPublicClient({ chain, transport: http(rpcUrl), pollingInterval: 250 }) as unknown as PublicClient;
  const feePayer = privateKeyToAccount(ANVIL_DEV_KEY);
  const walletClient = createWalletClient({ chain, account: feePayer, transport: http(rpcUrl), pollingInterval: 250 }) as unknown as WalletClient;

  async function deploy(name: string, art: Artifact, args: unknown[]): Promise<Address> {
    const hash = await walletClient.deployContract({ abi: art.abi, bytecode: art.bytecode, args } as never);
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success" || !rc.contractAddress) throw new TestError(`deploy ${name} failed`);
    return rc.contractAddress;
  }
  async function write(address: Address, abi: Abi, functionName: string, args: unknown[]): Promise<void> {
    const hash = await walletClient.writeContract({ address, abi, functionName, args } as never);
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new TestError(`${functionName} on ${address} reverted`);
  }

  // Mocks, as in cli/test/e2e.local.ts.
  const tokenArt = loadArtifact("MockToken");
  const routerArt = loadArtifact("MockRouter");
  const deployToken = (name: string, symbol: string, decimals: number) =>
    deploy(`MockToken ${symbol}`, tokenArt, buildArgs("MockToken", tokenArt.abi, { name, symbol, decimals }, { string: name, uint8: decimals }));
  const whbar = await deployToken("Wrapped HBAR", "WHBAR", 8);
  const usdc = getAddress(await deployToken("Mock USD", "MUSD", 6));
  const router = await deploy("MockRouter", routerArt, buildArgs("MockRouter", routerArt.abi, { whbar, weth: whbar }, { address: whbar }));
  await write(usdc, tokenArt.abi, "mint", [router, ROUTER_TOKEN_FUNDING]);
  {
    const hash = await walletClient.sendTransaction({ to: router, value: parseEther("10") } as never);
    if ((await publicClient.waitForTransactionReceipt({ hash })).status !== "success") throw new TestError("router funding reverted");
  }

  const ownerSeed = newSeed();
  const agentSeed = newSeed();
  const ownerFirst = deriveKey(ownerSeed, CHAIN_ID, ZERO_ACCOUNT, OWNER_ID, 0n).address;
  const account = await deploy("RotatingAccount", loadArtifact("RotatingAccount"), [ownerFirst, WAIT, router, whbar]);
  {
    const hash = await walletClient.sendTransaction({ to: account, value: ACCOUNT_FUNDING } as never);
    if ((await publicClient.waitForTransactionReceipt({ hash })).status !== "success") throw new TestError("account funding reverted");
  }
  console.log(`setup: anvil ${rpcUrl}, account ${account}, router ${router}, usdc ${usdc}, audit ${AUDIT_PATH}`);

  const ownerStore = memoryStore();
  await ownerStore.set("seed", ownerSeed);
  const owner = createSigner({ store: ownerStore, publicClient, walletClient, account, signerId: OWNER_ID });
  const hbarRule: Rule = { token: HBAR, perAction: PER_ACTION, perDay: PER_DAY };
  const usdcRule: Rule = { token: usdc, perAction: PER_ACTION, perDay: PER_DAY };
  const agentFirst = deriveKey(agentSeed, CHAIN_ID, account, AGENT_ID, 0n).address;
  const added = await withTimeout(
    owner.submit({ type: "addAgent", id: AGENT_ID, firstKey: agentFirst, a: hbarRule, b: usdcRule } satisfies Action),
    TICK_TIMEOUT_MS,
    "addAgent",
  );
  if (added.outcome !== "executed") throw new TestError(`addAgent ${added.outcome} ${added.reason ?? ""}`);

  // One store holds the agent's seed, its outstanding action and the audit draft, as fileStore does in index.ts.
  const agentStore: Store = memoryStore();
  await agentStore.set("seed", agentSeed);

  // Explicit test wiring: the pool price comes from MockRouter; the oracle is a fixed reading because Anvil has no feed.
  // Every amount the tick quotes is kept, to show the real trade size is never sent before its commit.
  const quoted: bigint[] = [];
  const routerQuote = routerQuoter(publicClient, router, whbar);
  const quote: typeof routerQuote = (tokenIn, tokenOut, amountIn) => {
    quoted.push(amountIn);
    return routerQuote(tokenIn, tokenOut, amountIn);
  };
  let oracleDown = false;
  const oracle: OracleReader = async () => {
    if (oracleDown) throw new TestError("stub feed reverted");
    return { answer: ORACLE_ANSWER, updatedAt: BigInt(Math.floor(Date.now() / 1000)) };
  };
  const logs: string[] = [];
  const decider = new StubDecider();
  const audit = new LocalAuditSink(AUDIT_PATH);

  function agentDeps(signer: Signer): AgentDeps {
    return {
      publicClient,
      signer,
      store: agentStore,
      account,
      agentId: AGENT_ID,
      usdc,
      slippageBps: 100n,
      quote,
      prices: new PriceBook(quote, usdc, oracle),
      decider,
      audit,
      log: (m) => logs.push(m),
    };
  }
  const signerWith = (onEvent?: (e: SubmitEvent) => void) =>
    createSigner({ store: agentStore, publicClient, walletClient, account, signerId: AGENT_ID, onEvent });

  async function agentIndex(): Promise<bigint> {
    const [, index] = await publicClient.readContract({ address: account, abi: rotatingAccountAbi, functionName: "signers", args: [AGENT_ID] });
    return BigInt(index);
  }
  const payerNonce = () => publicClient.getTransactionCount({ address: feePayer.address, blockTag: "pending" });
  const entriesAt = (index: bigint) => auditLines().filter((l) => l.entry.index === index.toString() && l.entry.kind !== "hold");

  const deps = agentDeps(signerWith());

  // ---- 1 and 2: readings, then a swap inside the per action limit ----
  decider.queue.push({ kind: "swap", tokenIn: HBAR, tokenOut: usdc, amountIn: SWAP_OK, why: "stub: rebalance a little" });
  const r2 = await withTimeout(tick(deps), TICK_TIMEOUT_MS, "tick swap");
  {
    const rd = decider.last!;
    const limits = rd.policy.limits as Record<string, any>[];
    const lim = (sell: string) => limits.find((l) => l.sell === sell);
    const show = limits.map((l) => `${l.sell} perAction=${l.perAction.base} spentToday=${l.spentToday.base} leftToday=${l.leftToday.base}`).join("; ");
    report(
      "1 readings",
      `balances HBAR=${rd.balances.HBAR.base} USDC=${rd.balances.USDC.base}; rules ${show}; ` +
        `rebalance sell ${rd.rebalance.sell} full=${rd.rebalance.full.base} half=${rd.rebalance.half.base} quarter=${rd.rebalance.quarter.base}; ` +
        `pool ${rd.prices.poolUsdcPerHbar} USDC/HBAR, oracle ${rd.prices.oracleUsdPerHbar}`,
      [
        [limits.length === 2, `expected 2 rules, got ${limits.length}`],
        [lim("HBAR")?.spentToday.base === 0n && lim("HBAR")?.leftToday.base === PER_DAY, "HBAR rule spent/left wrong"],
        [lim("USDC")?.spentToday.base === 0n && lim("USDC")?.leftToday.base === PER_DAY, "USDC rule spent/left wrong"],
        [rd.prices.poolUsdcPerHbar === "200", `pool price ${rd.prices.poolUsdcPerHbar}, expected 200 from MockRouter`],
        [rd.rebalance.sell === "HBAR" && rd.rebalance.full.base > 0n, "rebalance should sell HBAR"],
        [rd.rebalance.half.base === rd.rebalance.full.base / 2n, "half is not full / 2"],
      ],
    );
  }
  {
    const receipt = r2.kind === "swap" ? r2.receipt : undefined;
    const e = receipt ? entriesAt(receipt.index) : [];
    report(
      "2 swap within limit",
      `kind=${r2.kind} outcome=${receipt?.outcome} index=${receipt?.index} reveal=${receipt?.revealTx} entryBytes=${e[0] ? byteLength(e[0].raw) : "none"} ` +
        `minAmountOut=${e[0]?.entry.action.minAmountOut} quotedAmounts=${[...new Set(quoted)].join(",")}`,
      [
        [receipt?.outcome === "executed", `outcome ${receipt?.outcome}`],
        [e.length === 1, `${e.length} audit entries for the index`],
        [e[0]?.entry.revealTx === receipt?.revealTx && e[0]?.entry.outcome === "executed", "entry reveal hash or outcome mismatch"],
        [e[0] !== undefined && byteLength(e[0].raw) < 1024, "entry not under 1024 bytes"],
        [e[0]?.entry.action.minAmountOut === ((SWAP_OK * 2n * 9_900n) / 10_000n).toString(), `minAmountOut ${e[0]?.entry.action.minAmountOut}`],
        [quoted.length > 0 && quoted.every((a) => a === 10n ** 8n), `quoted amounts ${quoted.join(",")}, expected only the 1 HBAR unit`],
        [(await agentStore.get("auditDraft")) === null, "audit draft left in the store"],
      ],
    );
  }

  // ---- 3: over the per action limit goes to the owner ----
  decider.queue.push({ kind: "swap", tokenIn: HBAR, tokenOut: usdc, amountIn: SWAP_OVER, why: "stub: too large" });
  const r3 = await withTimeout(tick(deps), TICK_TIMEOUT_MS, "tick over limit");
  {
    const receipt = r3.kind === "swap" ? r3.receipt : undefined;
    const e = receipt ? entriesAt(receipt.index) : [];
    report("3 swap over per action", `kind=${r3.kind} outcome=${receipt?.outcome} pendingId=${receipt?.pendingId} entryPendingId=${e[0]?.entry.pendingId}`, [
      [receipt?.outcome === "pending", `outcome ${receipt?.outcome}`],
      [receipt?.pendingId !== undefined, "no pendingId"],
      [e.length === 1 && e[0]!.entry.outcome === "pending" && e[0]!.entry.pendingId === receipt?.pendingId?.toString(), "entry does not record the pending id"],
    ]);
  }

  // ---- 4: hold sends nothing ----
  decider.queue.push({ kind: "hold", why: "stub: nothing to do" });
  {
    const [indexBefore, nonceBefore, linesBefore] = [await agentIndex(), await payerNonce(), auditLines().length];
    const r4 = await withTimeout(tick(deps), TICK_TIMEOUT_MS, "tick hold");
    const [indexAfter, nonceAfter, lines] = [await agentIndex(), await payerNonce(), auditLines()];
    const hbarLimit = (decider.last!.policy.limits as Record<string, any>[]).find((l) => l.sell === "HBAR");
    report(
      "4 hold",
      `kind=${r4.kind} index ${indexBefore}->${indexAfter} payerNonce ${nonceBefore}->${nonceAfter} HBAR spentToday=${hbarLimit?.spentToday.base} leftToday=${hbarLimit?.leftToday.base}`,
      [
        [r4.kind === "hold", `kind ${r4.kind}`],
        [indexAfter === indexBefore, "signer index moved"],
        [nonceAfter === nonceBefore, "a transaction was sent"],
        [lines.length === linesBefore + 1 && lines.at(-1)?.entry.kind === "hold", "hold entry not written locally"],
        [hbarLimit?.spentToday.base === SWAP_OK && hbarLimit?.leftToday.base === PER_DAY - SWAP_OK, "spentToday does not reflect the executed swap"],
      ],
    );
  }

  // ---- 4b: a dead oracle is shown to the model, logged, and does not stop the tick ----
  decider.queue.push({ kind: "hold", why: "stub: oracle down" });
  {
    oracleDown = true;
    const logsBefore = logs.length;
    const r = await withTimeout(tick(deps), TICK_TIMEOUT_MS, "tick dead oracle");
    oracleDown = false;
    const pr = decider.last!.prices;
    const logged = logs.slice(logsBefore).find((m) => m.startsWith("oracle unavailable"));
    const hold = auditLines().at(-1)?.entry;
    report("4b dead oracle", `kind=${r.kind} oracleUsdPerHbar=${pr.oracleUsdPerHbar} oracleError="${pr.oracleError}" log="${logged}" holdOracle=${hold?.inputs?.oraclePrice}`, [
      [r.kind === "hold", `kind ${r.kind}`],
      [pr.oracleUsdPerHbar === null && pr.poolVsOraclePercent === null, "oracle fields not null"],
      [typeof pr.oracleError === "string" && pr.oracleError.includes("stub feed reverted"), "oracle error not shown to the model"],
      [logged !== undefined, "oracle error not logged"],
      [pr.poolUsdcPerHbar === "200", "pool price missing"],
      [hold?.kind === "hold" && hold.inputs.oraclePrice === "unavailable", "hold entry oracle price not marked unavailable"],
    ]);
  }

  // ---- 5: killed after commit, before reveal; a fresh tick over the same store recovers ----
  {
    const indexBefore = await agentIndex();
    const linesBefore = auditLines().length;
    class Killed extends Error {}
    let killed = false;
    const killer = signerWith((e) => {
      // Throwing here leaves the signer exactly as a crash would: commit landed, reveal not sent, record in the store.
      if (e.state === "committed" && !killed) {
        killed = true;
        throw new Killed("killed after commit");
      }
    });
    decider.queue.push({ kind: "swap", tokenIn: HBAR, tokenOut: usdc, amountIn: SWAP_OK, why: "stub: interrupted swap" });
    let died = "";
    try {
      await withTimeout(tick(agentDeps(killer)), TICK_TIMEOUT_MS, "tick killed");
    } catch (e) {
      died = e instanceof Killed ? "killed" : `other: ${String(e)}`;
    }
    const outstanding = await agentStore.get("outstanding");
    const phase = outstanding ? JSON.parse(new TextDecoder().decode(outstanding)).phase : "none";
    const draft = await agentStore.get("auditDraft");
    const draftHasReceipt = draft ? "receipt" in JSON.parse(new TextDecoder().decode(draft)) : false;
    const midIndex = await agentIndex();

    const fresh = agentDeps(signerWith());
    const recovered = await withTimeout(recover(fresh), TICK_TIMEOUT_MS, "recover");
    const e = recovered ? entriesAt(recovered.index) : [];
    const again = await withTimeout(recover(fresh), TICK_TIMEOUT_MS, "recover again");
    const linesAfter = auditLines().length;
    report(
      "5 restart recovery",
      `died=${died} phase=${phase} draft=${draft ? (draftHasReceipt ? "with receipt" : "no receipt") : "none"} indexAtCrash=${midIndex} ` +
        `recovered=${recovered?.outcome} index=${recovered?.index} reveal=${recovered?.revealTx} entries=${e.length} secondRecover=${again === null ? "null" : again.outcome}`,
      [
        [died === "killed", `tick ended ${died || "normally"}`],
        [phase === "committed", `outstanding phase ${phase}, expected committed`],
        [draft !== null && !draftHasReceipt, "draft missing or already has a receipt"],
        [midIndex === indexBefore, "reveal landed before the kill"],
        [recovered?.outcome === "executed" && recovered.index === indexBefore, `recovered ${recovered?.outcome} at ${recovered?.index}`],
        [(await agentIndex()) === indexBefore + 1n, "signer index did not advance"],
        [e.length === 1 && e[0]!.entry.revealTx === recovered?.revealTx, `${e.length} entries for the recovered index`],
        [again === null && linesAfter === linesBefore + 1, "second recover wrote again or resumed again"],
        [(await agentStore.get("auditDraft")) === null && (await agentStore.get("outstanding")) === null, "store not clean"],
      ],
    );
  }
}

/** Offline check of the operator key rule shared with `cli/src/topic.ts`; the mirror answer is built here. */
function operatorKeyStep(): void {
  const ed = PrivateKey.generateED25519();
  const ec = PrivateKey.generateECDSA();
  const raw = (k: PrivateKey) => k.toStringRaw();
  const mirror = (k: PrivateKey, type: string) => ({ _type: type, key: k.publicKey.toStringRaw() });
  const throwsAudit = (f: () => unknown) => {
    try {
      f();
      return false;
    } catch (e) {
      return e instanceof AuditError;
    }
  };
  const edMatch = matchOperatorKey("0.0.1", raw(ed), mirror(ed, "ED25519"));
  const ecMatch = matchOperatorKey("0.0.2", `0x${raw(ec)}`, mirror(ec, "ECDSA_SECP256K1"));
  report("6 operator key", `ed25519 raw hex -> ${edMatch.type}, ecdsa raw hex -> ${ecMatch.type}, mismatch -> AuditError`, [
    [edMatch.publicKey.toStringRaw() === ed.publicKey.toStringRaw(), "raw ED25519 key not matched as ED25519"],
    [ecMatch.publicKey.toStringRaw() === ec.publicKey.toStringRaw(), "raw ECDSA key not matched as ECDSA"],
    [throwsAudit(() => matchOperatorKey("0.0.3", raw(ec), mirror(ed, "ED25519"))), "mismatched key accepted"],
    [throwsAudit(() => matchOperatorKey("0.0.4", "not a key", mirror(ed, "ED25519"))), "garbage key accepted"],
  ]);
}

let code = 0;
try {
  await main();
  operatorKeyStep();
} catch (e) {
  code = 1;
  console.error(`ABORT ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
} finally {
  killAnvil();
}
if (failures.length > 0) {
  code = 1;
  for (const f of failures) console.error(`MISMATCH ${f}`);
}
if (code === 0) rmSync(WORK_DIR, { recursive: true, force: true });
console.log(code === 0 ? "tick: all steps passed" : `tick: FAILED, audit file kept at ${AUDIT_PATH}`);
process.exit(code);
