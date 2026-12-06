// Local fixture for walking the wallet UI in a browser against real rotating accounts on Anvil.
// Run from the repository root after `cd contracts && forge build`:
//   bun run ui/test/serve.local.ts                 chain only: create a wallet in the UI
//   bun run ui/test/serve.local.ts --with-wallet   also a wallet to import
// It starts Anvil with chain id 296 (the id the UI signs for), places the mocks at the Hedera
// testnet addresses the UI reads (router, WHBAR, USDC, SAUCE), prints the RPC URL and how to fund
// a fee credit address, and runs until killed.
// With --with-wallet it also makes 24 words and a passphrase, deploys their wallet from their fee
// wallet at nonce 0 (as the UI does), adds agent 1, does one agent swap inside the limit and one over
// it (so one approval is pending), and writes the words, the passphrase and the keys to a file in
// its own temporary folder, whose path it prints. They are throwaway test secrets; the folder is
// removed when the fixture stops.
// On Anvil one native unit is one wei, so HBAR amounts in actions move that many wei.

import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, readdirSync, statSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import {
  bytesToHex,
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseEther,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { keysFromWords, newWords } from "../src/lib/recovery";
import {
  HBAR,
  ZERO_ACCOUNT,
  createSigner,
  deriveKey,
  hederaTestnet as net,
  memoryStore,
  type Action,
  type Rule,
} from "@rkw/core";

const ROOT = resolve(import.meta.dir, "../..");
const OUT_DIR = join(ROOT, "contracts", "out");
const ANVIL_DEV_KEY: Hex = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const CHAIN_ID = 296;
const WAIT = 10n;
const WITH_WALLET = process.argv.includes("--with-wallet");
const FEE_FUNDING = parseEther("100");
const OWNER_ID = 0;
const AGENT_ID = 1;
const SUBMIT_TIMEOUT_MS = 90_000;

// Amounts in tinybars as the actions carry them.
const PER_ACTION = 1_000_000n;
const PER_DAY = 10_000_000n;
const SWAP_OK = 500_000n;
const SWAP_OVER = 2_000_000n;
const ACCOUNT_FUNDING = parseEther("1");
const ROUTER_TOKEN_FUNDING = 10n ** 30n;

class FixtureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FixtureError";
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
  throw new FixtureError(`artifact ${name}.json not found under ${OUT_DIR}; run forge build in contracts/`);
}

function loadArtifact(name: string): Artifact {
  const json = JSON.parse(readFileSync(findArtifact(name), "utf8"));
  const bytecode = json?.bytecode?.object as Hex | undefined;
  if (!bytecode || bytecode === "0x") throw new FixtureError(`artifact ${name} has no bytecode`);
  return { abi: json.abi as Abi, bytecode };
}

// ---------- anvil ----------

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const srv = createServer();
    srv.once("error", fail);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr === null || typeof addr === "string") return fail(new FixtureError("no port"));
      srv.close(() => ok(addr.port));
    });
  });
}

let anvil: ChildProcess | null = null;
let secretsDir: string | null = null;

function killAnvil(): void {
  if (anvil && anvil.exitCode === null && !anvil.killed) anvil.kill("SIGKILL");
  anvil = null;
  if (secretsDir) rmSync(secretsDir, { recursive: true, force: true });
  secretsDir = null;
}

process.on("exit", killAnvil);
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    killAnvil();
    process.exit(130);
  });
}

async function rpc(url: string, method: string, params: unknown[]): Promise<unknown> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = (await res.json()) as { result?: unknown; error?: { message: string } };
  if (body.error) throw new FixtureError(`${method}: ${body.error.message}`);
  return body.result;
}

async function startAnvil(port: number): Promise<string> {
  anvil = spawn(
    "anvil",
    ["--port", String(port), "--block-time", "1", "--chain-id", String(CHAIN_ID), "--silent"],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "";
  anvil.stderr?.on("data", (d) => (stderr += String(d)));
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (anvil.exitCode !== null) throw new FixtureError(`anvil exited ${anvil.exitCode}: ${stderr}`);
    try {
      await rpc(url, "eth_chainId", []);
      return url;
    } catch {
      // not listening yet
    }
    await Bun.sleep(100);
  }
  throw new FixtureError(`anvil did not start on ${url}: ${stderr}`);
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise<T>((_, fail) => {
      t = setTimeout(() => fail(new FixtureError(`${what} timed out after ${ms} ms`)), ms);
    }),
  ]);
}

// ---------- main ----------

async function main(): Promise<void> {
  const port = Number(process.env.ANVIL_PORT) || (await freePort());
  const rpcUrl = await startAnvil(port);

  const chain = defineChain({
    id: CHAIN_ID,
    name: "anvil 296",
    nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  const publicClient = createPublicClient({ chain, transport: http(rpcUrl), pollingInterval: 250 });
  const feePayer = privateKeyToAccount(ANVIL_DEV_KEY);
  const walletClient = createWalletClient({ chain, account: feePayer, transport: http(rpcUrl), pollingInterval: 250 });

  async function deploy(name: string, art: Artifact, args: unknown[]): Promise<Address> {
    const hash = await walletClient.deployContract({ abi: art.abi, bytecode: art.bytecode, args } as never);
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success" || !rc.contractAddress) throw new FixtureError(`deploy ${name} failed`);
    return rc.contractAddress;
  }

  async function write(address: Address, abi: Abi, functionName: string, args: unknown[]): Promise<void> {
    const hash = await walletClient.writeContract({ address, abi, functionName, args } as never);
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new FixtureError(`${functionName} on ${address} reverted`);
  }

  // The UI reads fixed Hedera testnet addresses, so each mock is deployed and its runtime code is
  // copied to that address. Immutables travel with the code; storage does not, so the router price
  // and the token balances are set again at the copied address.
  async function place(name: string, art: Artifact, args: unknown[], at: Address): Promise<void> {
    const deployed = await deploy(name, art, args);
    const code = (await rpc(rpcUrl, "eth_getCode", [deployed, "latest"])) as Hex;
    await rpc(rpcUrl, "anvil_setCode", [at, code]);
  }

  const tokenArt = loadArtifact("MockToken");
  const routerArt = loadArtifact("MockRouter");
  await place("MockToken WHBAR", tokenArt, ["WHBAR", 8], net.whbar);
  await place("MockToken USDC", tokenArt, ["USDC", 6], net.usdc);
  await place("MockToken SAUCE", tokenArt, ["SAUCE", 6], net.sauce);
  await place("MockRouter", routerArt, [net.whbar], net.router);
  await write(net.router, routerArt.abi, "setPrice", [2n]);
  for (const t of [net.usdc, net.sauce]) await write(t, tokenArt.abi, "mint", [net.router, ROUTER_TOKEN_FUNDING]);
  {
    const hash = await walletClient.sendTransaction({ to: net.router, value: parseEther("10") });
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new FixtureError("router does not accept native value");
  }

  console.log(`RPC_URL=${rpcUrl}`);
  console.log(`Start the UI:   cd ui && VITE_RPC_URL=${rpcUrl} bunx vite --port <free port>`);
  console.log(`Fund a fee credit address shown in the UI (20 HBAR):`);
  console.log(`  cast send --rpc-url ${rpcUrl} --private-key ${ANVIL_DEV_KEY} <fee address> --value 20ether`);

  if (WITH_WALLET) {
    // The same words, passphrase and derivation as the UI; the wallet is deployed by the fee wallet at nonce 0.
    const words = newWords().join(" ");
    const passphrase = `fixture-${bytesToHex(crypto.getRandomValues(new Uint8Array(4))).slice(2)}`;
    const keys = keysFromWords(words, passphrase);
    const fee = privateKeyToAccount(keys.feeKey);
    {
      const hash = await walletClient.sendTransaction({ to: fee.address, value: FEE_FUNDING });
      const rc = await publicClient.waitForTransactionReceipt({ hash });
      if (rc.status !== "success") throw new FixtureError("funding the fee wallet reverted");
    }
    const feeClient = createWalletClient({ chain, account: fee, transport: http(rpcUrl), pollingInterval: 250 });
    const accountArt = loadArtifact("RotatingAccount");
    // Owner key 0 exists before the account, so it is derived with the zero account (SPEC section 5).
    const ownerFirst = deriveKey(keys.seed, CHAIN_ID, ZERO_ACCOUNT, OWNER_ID, 0n).address;
    const account = await (async () => {
      const hash = await feeClient.deployContract({ abi: accountArt.abi, bytecode: accountArt.bytecode, args: [ownerFirst, WAIT, net.router, net.whbar], gas: 3_000_000n } as never);
      const rc = await publicClient.waitForTransactionReceipt({ hash });
      if (rc.status !== "success" || !rc.contractAddress) throw new FixtureError("deploy RotatingAccount failed");
      return rc.contractAddress;
    })();
    {
      const hash = await walletClient.sendTransaction({ to: account, value: ACCOUNT_FUNDING });
      const rc = await publicClient.waitForTransactionReceipt({ hash });
      if (rc.status !== "success") throw new FixtureError("funding the account reverted");
    }

    const agentSeed = crypto.getRandomValues(new Uint8Array(32));
    const ownerStore = memoryStore();
    await ownerStore.set("seed", keys.seed);
    const agentStore = memoryStore();
    await agentStore.set("seed", agentSeed);
    const owner = createSigner({ store: ownerStore, publicClient, walletClient, account, signerId: OWNER_ID } as never);
    const agent = createSigner({ store: agentStore, publicClient, walletClient, account, signerId: AGENT_ID } as never);

    async function submit(label: string, s: typeof owner, action: Action, want: string): Promise<void> {
      const r = await withTimeout(s.submit(action), SUBMIT_TIMEOUT_MS, label);
      if (r.outcome !== want) throw new FixtureError(`${label}: outcome ${r.outcome}${r.reason ? ` (${r.reason})` : ""}, expected ${want}`);
      console.error(`ok ${label}: ${r.outcome}${r.pendingId !== undefined ? ` pendingId=${r.pendingId}` : ""}`);
    }

    const hbarRule: Rule = { token: HBAR, perAction: PER_ACTION, perDay: PER_DAY };
    const usdcRule: Rule = { token: net.usdc, perAction: PER_ACTION, perDay: PER_DAY };
    const agentFirst = deriveKey(agentSeed, CHAIN_ID, account, AGENT_ID, 0n).address;
    await submit("owner addAgent", owner, { type: "addAgent", id: AGENT_ID, firstKey: agentFirst, a: hbarRule, b: usdcRule }, "executed");
    await submit("agent swap within limit", agent, { type: "swap", tokenIn: HBAR, tokenOut: net.usdc, amountIn: SWAP_OK, minAmountOut: 1n }, "executed");
    await submit("agent swap over limit", agent, { type: "swap", tokenIn: HBAR, tokenOut: net.usdc, amountIn: SWAP_OVER, minAmountOut: 1n }, "pending");

    secretsDir = mkdtempSync(join(tmpdir(), "qsafewallet-fixture-"));
    const file = join(secretsDir, "wallet.json");
    const body = { words, passphrase, account, seed: bytesToHex(keys.seed), feeKey: keys.feeKey };
    writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
    console.log(`ACCOUNT=${account}`);
    console.log(`Import test wallet: words and passphrase in ${file}`);
  }

  console.log("fixture ready; Ctrl+C to stop");
  await new Promise(() => {});
}

try {
  await main();
} catch (e) {
  console.error(`ABORT ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
  killAnvil();
  process.exit(1);
}
