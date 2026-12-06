// End to end proof on a local Anvil node: contract, @rkw/core and the commit then reveal client.
// Run from the repository root after `cd contracts && forge build`:
//   bun run cli/test/e2e.local.ts
// No testnet, no real keys. The fee payer is Anvil's well known development account 0.

import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  decodeFunctionData,
  defineChain,
  http,
  parseEther,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  HBAR,
  ZERO_ACCOUNT,
  createSigner,
  deriveKey,
  erc20Abi,
  memoryStore,
  newSeed,
  rotatingAccountAbi,
  type Action,
  type Receipt,
  type Rule,
} from "@rkw/core";

const ROOT = resolve(import.meta.dir, "../..");
const OUT_DIR = join(ROOT, "contracts", "out");
const ANVIL_DEV_KEY: Hex = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const CHAIN_ID = 31337;
const WAIT = 8n; // contract default is 10; MIN_WAIT is 8
const OWNER_ID = 0;
const AGENT_ID = 1;
const SUBMIT_TIMEOUT_MS = 90_000;

// Amounts. HBAR is native value in base units; on Anvil one unit is one wei.
const PER_ACTION = 1_000_000n;
const PER_DAY = 10_000_000n;
const SWAP_OK = 500_000n;
const SWAP_OVER = 2_000_000n;
const SWAP_NO_RULE = 100_000n;
const ACCOUNT_FUNDING = parseEther("1");
const ROUTER_TOKEN_FUNDING = 10n ** 30n;

class E2eError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "E2eError";
  }
}

// ---------- artifacts ----------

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
  throw new E2eError(`artifact ${name}.json not found under ${OUT_DIR}; run forge build in contracts/`);
}

function loadArtifact(name: string): Artifact {
  const json = JSON.parse(readFileSync(findArtifact(name), "utf8"));
  const bytecode = json?.bytecode?.object as Hex | undefined;
  if (!bytecode || bytecode === "0x") throw new E2eError(`artifact ${name} has no bytecode`);
  return { abi: json.abi as Abi, bytecode };
}

type AbiParam = { name: string; type: string };

function constructorInputs(abi: Abi): AbiParam[] {
  const c = abi.find((x) => x.type === "constructor") as { inputs?: AbiParam[] } | undefined;
  return c?.inputs ?? [];
}

function hasFunction(abi: Abi, name: string, inputTypes: string[]): boolean {
  return abi.some(
    (x) =>
      x.type === "function" &&
      x.name === name &&
      x.inputs.length === inputTypes.length &&
      x.inputs.every((inp, k) => inp.type === inputTypes[k]),
  );
}

// Builds constructor args by parameter name, then by type. Throws on anything it cannot place,
// so a mock with an unexpected constructor fails loudly instead of deploying with guesses.
function buildArgs(contract: string, abi: Abi, byName: Record<string, unknown>, byType: Record<string, unknown>): unknown[] {
  return constructorInputs(abi).map((inp) => {
    const key = inp.name.replace(/^_+|_+$/g, "").toLowerCase();
    if (key in byName) return byName[key];
    if (inp.type in byType) return byType[inp.type];
    throw new E2eError(`${contract} constructor parameter ${inp.type} ${inp.name} has no value; adjust the mock deploy block`);
  });
}

// ---------- anvil ----------

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const srv = createServer();
    srv.once("error", fail);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr === null || typeof addr === "string") return fail(new E2eError("no port"));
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
    if (anvil.exitCode !== null) throw new E2eError(`anvil exited ${anvil.exitCode}: ${stderr}`);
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
  throw new E2eError(`anvil did not start on ${url}: ${stderr}`);
}

// ---------- checks ----------

const failures: string[] = [];

function check(step: string, cond: boolean, what: string): void {
  if (!cond) failures.push(`${step}: ${what}`);
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise<T>((_, fail) => {
      t = setTimeout(() => fail(new E2eError(`${what} timed out after ${ms} ms`)), ms);
    }),
  ]);
}

// ---------- main ----------

async function main(): Promise<void> {
  const port = await freePort();
  const rpcUrl = await startAnvil(port);

  const chain = defineChain({
    id: CHAIN_ID,
    name: "anvil",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  const publicClient = createPublicClient({ chain, transport: http(rpcUrl), pollingInterval: 250 });
  const feePayer = privateKeyToAccount(ANVIL_DEV_KEY);
  const walletClient = createWalletClient({ chain, account: feePayer, transport: http(rpcUrl), pollingInterval: 250 });

  async function deploy(name: string, art: Artifact, args: unknown[], value?: bigint): Promise<Address> {
    const hash = await walletClient.deployContract({ abi: art.abi, bytecode: art.bytecode, args, value } as never);
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success" || !rc.contractAddress) throw new E2eError(`deploy ${name} failed`);
    return rc.contractAddress;
  }

  async function write(address: Address, abi: Abi, functionName: string, args: unknown[]): Promise<void> {
    const hash = await walletClient.writeContract({ address, abi, functionName, args } as never);
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new E2eError(`${functionName} on ${address} reverted`);
  }

  // ===== MOCK DEPLOY BLOCK: coordinator adjusts here if the mock shapes differ =====
  // Assumed shapes: MockToken constructor takes some of (name, symbol, decimals) and exposes
  // mint(address,uint256). MockRouter constructor takes the WHBAR address, pays tokens out of its own
  // balance for swapExactETHForTokens and pays native value for swapExactTokensForETH.
  const tokenArt = loadArtifact("MockToken");
  const routerArt = loadArtifact("MockRouter");
  const deployToken = (name: string, symbol: string, decimals: number) =>
    deploy(
      `MockToken ${symbol}`,
      tokenArt,
      buildArgs("MockToken", tokenArt.abi, { name, symbol, decimals }, { string: name, uint8: decimals }),
    );
  const whbar = await deployToken("Wrapped HBAR", "WHBAR", 8);
  const tokenA = await deployToken("Mock USD", "MUSD", 6);
  const tokenB = await deployToken("No Rule Token", "NORULE", 6);
  const router = await deploy(
    "MockRouter",
    routerArt,
    buildArgs("MockRouter", routerArt.abi, { whbar, weth: whbar }, { address: whbar }),
  );
  if (!hasFunction(tokenArt.abi, "mint", ["address", "uint256"])) {
    throw new E2eError("MockToken has no mint(address,uint256); adjust the mock deploy block to fund the router");
  }
  for (const t of [tokenA, tokenB]) await write(t, tokenArt.abi, "mint", [router, ROUTER_TOKEN_FUNDING]);
  await walletClient
    .sendTransaction({ to: router, value: parseEther("10") })
    .then((hash) => publicClient.waitForTransactionReceipt({ hash }))
    .then((rc) => {
      if (rc.status !== "success") throw new E2eError("router does not accept native value; adjust the mock deploy block");
    });
  // ===== END MOCK DEPLOY BLOCK =====

  // Owner key 0 exists before the account, so it is derived with the zero account (SPEC section 5).
  const ownerSeed = newSeed();
  const agentSeed = newSeed();
  const ownerFirst = deriveKey(ownerSeed, CHAIN_ID, ZERO_ACCOUNT, OWNER_ID, 0n).address;
  const accountArt = loadArtifact("RotatingAccount");
  const account = await deploy("RotatingAccount", accountArt, [ownerFirst, WAIT, router, whbar]);
  console.log(`setup: anvil ${rpcUrl}, account ${account}, router ${router}, tokenA ${tokenA}, tokenB ${tokenB}`);

  {
    const hash = await walletClient.sendTransaction({ to: account, value: ACCOUNT_FUNDING });
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new E2eError("funding the account reverted");
  }
  const onChainWait = await publicClient.readContract({ address: account, abi: rotatingAccountAbi, functionName: "wait" });
  if (BigInt(onChainWait) !== WAIT) throw new E2eError(`wait on chain ${onChainWait}, expected ${WAIT}`);

  const ownerStore = memoryStore();
  await ownerStore.set("seed", ownerSeed);
  const agentStore = memoryStore();
  await agentStore.set("seed", agentSeed);
  const owner = createSigner({ store: ownerStore, publicClient, walletClient, account, signerId: OWNER_ID } as never);
  const agent = createSigner({ store: agentStore, publicClient, walletClient, account, signerId: AGENT_ID } as never);

  const seeds: Record<number, Uint8Array> = { [OWNER_ID]: ownerSeed, [AGENT_ID]: agentSeed };
  const signers: Record<number, ReturnType<typeof createSigner>> = { [OWNER_ID]: owner, [AGENT_ID]: agent };
  const expectedIndex: Record<number, bigint> = { [OWNER_ID]: 0n };

  const keyAt = (id: number, i: bigint): Address =>
    deriveKey(seeds[id]!, CHAIN_ID, id === OWNER_ID && i === 0n ? ZERO_ACCOUNT : account, id, i).address;

  async function signerOnChain(id: number) {
    const [key, index, active] = (await publicClient.readContract({
      address: account,
      abi: rotatingAccountAbi,
      functionName: "signers",
      args: [id],
    })) as readonly [Address, bigint, boolean, boolean];
    return { key, index: BigInt(index), active };
  }

  async function checkKeys(step: string): Promise<string> {
    const parts: string[] = [];
    for (const id of Object.keys(expectedIndex).map(Number)) {
      const want = expectedIndex[id]!;
      const s = await signerOnChain(id);
      const derived = keyAt(id, want);
      check(step, s.active, `signer ${id} not active`);
      check(step, s.index === want, `signer ${id} index on chain ${s.index}, expected ${want}`);
      check(step, s.key.toLowerCase() === derived.toLowerCase(), `signer ${id} key on chain ${s.key}, deriveKey ${derived}`);
      const fromClient = await signers[id]!.address();
      check(step, fromClient.toLowerCase() === derived.toLowerCase(), `signer ${id} address() ${fromClient}, deriveKey ${derived}`);
      parts.push(`s${id} i=${s.index} key=${s.key}`);
    }
    return parts.join(" ");
  }

  const tokenBalance = async (token: Address): Promise<bigint> =>
    (await publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [account] })) as bigint;

  let n = 0;
  async function step(
    name: string,
    id: number,
    action: Action,
    want: Receipt["outcome"],
    extra: (r: Receipt) => Promise<void> | void,
  ): Promise<Receipt> {
    n += 1;
    const label = `step ${n} ${name}`;
    const before = expectedIndex[id]!;
    const r = await withTimeout(signers[id]!.submit(action), SUBMIT_TIMEOUT_MS, `${label} submit`);
    check(label, r.outcome === want, `outcome ${r.outcome}${r.reason ? ` (${r.reason})` : ""}, expected ${want}`);
    check(label, r.index === before, `receipt index ${r.index}, expected ${before}`);
    expectedIndex[id] = before + 1n;
    await extra(r);
    const keys = await checkKeys(label);
    const detail = [
      `outcome=${r.outcome}`,
      r.reason ? `reason=${r.reason}` : "",
      r.pendingId !== undefined ? `pendingId=${r.pendingId}` : "",
      r.received !== undefined ? `received=${r.received}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    const bad = failures.some((f) => f.startsWith(`${label}:`));
    console.log(`${bad ? "FAIL" : "ok  "} ${label}: ${detail} ${keys}`);
    return r;
  }

  const hbarRule: Rule = { token: HBAR, perAction: PER_ACTION, perDay: PER_DAY };
  const tokenRule: Rule = { token: tokenA, perAction: PER_ACTION, perDay: PER_DAY };

  // 1. owner adds the agent
  await step(
    "owner addAgent",
    OWNER_ID,
    { type: "addAgent", id: AGENT_ID, firstKey: keyAt(AGENT_ID, 0n), a: hbarRule, b: tokenRule },
    "executed",
    () => {
      expectedIndex[AGENT_ID] = 0n;
    },
  );

  // 2. agent swap inside its limit
  {
    const before = await tokenBalance(tokenA);
    await step(
      "agent swap within limit",
      AGENT_ID,
      { type: "swap", tokenIn: HBAR, tokenOut: tokenA, amountIn: SWAP_OK, minAmountOut: 1n },
      "executed",
      async (r) => {
        const gained = (await tokenBalance(tokenA)) - before;
        check(`step ${n} agent swap within limit`, gained > 0n, `tokenA balance did not rise`);
        if (r.received !== undefined) check(`step ${n} agent swap within limit`, r.received === gained, `received ${r.received}, balance rose ${gained}`);
      },
    );
  }

  // 3. agent swap over the per action limit goes to the owner
  let pendingId: bigint | undefined;
  {
    const before = await tokenBalance(tokenA);
    await step(
      "agent swap over per action",
      AGENT_ID,
      { type: "swap", tokenIn: HBAR, tokenOut: tokenA, amountIn: SWAP_OVER, minAmountOut: 1n },
      "pending",
      async (r) => {
        pendingId = r.pendingId;
        check(`step ${n} agent swap over per action`, pendingId !== undefined, "no pendingId in receipt");
        check(`step ${n} agent swap over per action`, (await tokenBalance(tokenA)) === before, "tokenA balance changed");
      },
    );
  }
  if (pendingId === undefined) throw new E2eError("cannot approve: no pendingId");

  // 4. owner approves the pending swap
  {
    const before = await tokenBalance(tokenA);
    await step("owner approve", OWNER_ID, { type: "approve", pendingId }, "executed", async () => {
      check(`step ${n} owner approve`, (await tokenBalance(tokenA)) > before, "tokenA balance did not rise");
    });
  }

  // 5. agent swap into a token with no rule
  let refusedReveal: Hex | undefined;
  {
    const before = await tokenBalance(tokenB);
    await step(
      "agent swap no rule",
      AGENT_ID,
      { type: "swap", tokenIn: HBAR, tokenOut: tokenB, amountIn: SWAP_NO_RULE, minAmountOut: 1n },
      "refused",
      async (r) => {
        refusedReveal = r.revealTx;
        check(`step ${n} agent swap no rule`, r.reason === "not_allowed_token", `reason ${r.reason}, expected not_allowed_token`);
        check(`step ${n} agent swap no rule`, (await tokenBalance(tokenB)) === before, "tokenB balance changed");
      },
    );
  }

  // 6. raw resend of a landed reveal must revert with BadIndex and change nothing
  {
    n += 1;
    const label = `step ${n} raw resend of landed reveal`;
    const tx = await publicClient.getTransaction({ hash: refusedReveal! });
    const decoded = decodeFunctionData({ abi: rotatingAccountAbi, data: tx.input });
    check(label, decoded.functionName === "reveal", `landed tx calls ${decoded.functionName}, not reveal`);
    const retiredBefore = await publicClient.readContract({ address: account, abi: rotatingAccountAbi, functionName: "retired" });

    let errorName = "none";
    try {
      await publicClient.simulateContract({
        address: account,
        abi: rotatingAccountAbi,
        functionName: "reveal",
        args: decoded.args,
        account: feePayer,
      } as never);
    } catch (e) {
      const rev = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
      errorName = rev instanceof ContractFunctionRevertedError ? (rev.data?.errorName ?? "undecoded") : `other: ${String(e)}`;
    }
    check(label, errorName === "BadIndex", `simulated revert ${errorName}, expected BadIndex`);

    // Send it for real with a fixed gas limit so no estimate stops it before the chain sees it.
    const hash = await walletClient.sendTransaction({ to: account, data: tx.input, gas: 4_000_000n });
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    check(label, rc.status === "reverted", `resent tx status ${rc.status}, expected reverted`);
    const retiredAfter = await publicClient.readContract({ address: account, abi: rotatingAccountAbi, functionName: "retired" });
    check(label, retiredAfter === retiredBefore, `retired moved ${retiredBefore} to ${retiredAfter}`);

    const keys = await checkKeys(label);
    const bad = failures.some((f) => f.startsWith(`${label}:`));
    console.log(`${bad ? "FAIL" : "ok  "} ${label}: revert=${errorName} status=${rc.status} ${keys}`);
  }
}

let code = 0;
try {
  await main();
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
console.log(code === 0 ? "e2e: all steps passed" : "e2e: FAILED");
process.exit(code);
