// End to end proof of the ENS path on a local Anvil node: the real gateway process answers, the real
// OffchainResolver verifies through CCIP-Read, and the answer follows a key rotation.
// Run from the repository root after `cd contracts && forge build`:
//   bun run names/test/e2e.local.ts
// The script runs `forge build` in names/ itself. No testnet, no real keys, no public network.
// No ENS registry exists on Anvil, so the script calls the resolver directly with any test name.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import {
  BaseError,
  createPublicClient,
  createWalletClient,
  decodeFunctionResult,
  defineChain,
  encodeFunctionData,
  getAddress,
  http,
  namehash,
  parseAbi,
  parseEther,
  toHex,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { packetToBytes } from "viem/ens";
import {
  HBAR,
  ZERO_ACCOUNT,
  createSigner,
  deriveKey,
  memoryStore,
  newSeed,
  rotatingAccountAbi,
  type Action,
  type Rule,
} from "@rkw/core";
import { COIN_TYPE_ETH, COIN_TYPE_HEDERA_TESTNET } from "../src/gateway.ts";

const ROOT = resolve(import.meta.dir, "../..");
const CONTRACTS_OUT = join(ROOT, "contracts", "out");
const NAMES_DIR = join(ROOT, "names");
const RESOLVER_ARTIFACT = join(NAMES_DIR, "out", "OffchainResolver.sol", "OffchainResolver.json");
const GATEWAY = join(NAMES_DIR, "src", "gateway.ts");
const ANVIL_DEV_KEY: Hex = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const CHAIN_ID = 31337;
const WAIT = 8n;
const OWNER_ID = 0;
const AGENT_ID = 1;
const SUBMIT_TIMEOUT_MS = 90_000;
const ENS_NAME = "e2e-rkwallet.eth";
const TEMPLATE = "/{sender}/{data}.json";

const PER_ACTION = 1_000_000n;
const PER_DAY = 10_000_000n;
const ROUTER_TOKEN_FUNDING = 10n ** 30n;

const resolverAbi = parseAbi([
  "function resolve(bytes name, bytes data) view returns (bytes)",
  "function resolveWithProof(bytes response, bytes extraData) view returns (bytes)",
  "function signers(address) view returns (bool)",
  "function url() view returns (string)",
  "error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)",
]);
const recordsAbi = parseAbi([
  "function addr(bytes32 node) view returns (address)",
  "function addr(bytes32 node, uint256 coinType) view returns (bytes)",
  "function text(bytes32 node, string key) view returns (string)",
  "function contenthash(bytes32 node) view returns (bytes)",
]);

class E2eError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "E2eError";
  }
}

// ---------- artifacts ----------

type Artifact = { abi: Abi; bytecode: Hex };

function findArtifact(name: string): string {
  const preferred = join(CONTRACTS_OUT, `${name}.sol`, `${name}.json`);
  if (existsSync(preferred)) return preferred;
  const stack = [CONTRACTS_OUT];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry);
      if (statSync(p).isDirectory()) stack.push(p);
      else if (entry === `${name}.json`) return p;
    }
  }
  throw new E2eError(`artifact ${name}.json not found under ${CONTRACTS_OUT}; run forge build in contracts/`);
}

function loadArtifactFile(path: string): Artifact {
  const json = JSON.parse(readFileSync(path, "utf8"));
  const bytecode = json?.bytecode?.object as Hex | undefined;
  if (!bytecode || bytecode === "0x") throw new E2eError(`artifact ${path} has no bytecode`);
  return { abi: json.abi as Abi, bytecode };
}

const loadArtifact = (name: string): Artifact => loadArtifactFile(findArtifact(name));

type AbiParam = { name: string; type: string };

function buildArgs(contract: string, abi: Abi, byName: Record<string, unknown>, byType: Record<string, unknown>): unknown[] {
  const c = abi.find((x) => x.type === "constructor") as { inputs?: AbiParam[] } | undefined;
  return (c?.inputs ?? []).map((inp) => {
    const key = inp.name.replace(/^_+|_+$/g, "").toLowerCase();
    if (key in byName) return byName[key];
    if (inp.type in byType) return byType[inp.type];
    throw new E2eError(`${contract} constructor parameter ${inp.type} ${inp.name} has no value`);
  });
}

// ---------- processes ----------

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

const children: ChildProcess[] = [];

function killAll(): void {
  for (const c of children) if (c.exitCode === null && !c.killed) c.kill("SIGKILL");
  children.length = 0;
}

process.on("exit", killAll);
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    killAll();
    process.exit(130);
  });
}

async function waitFor(child: ChildProcess, what: string, probe: () => Promise<boolean>, log: () => string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new E2eError(`${what} exited ${child.exitCode}: ${log()}`);
    try {
      if (await probe()) return;
    } catch {
      // not listening yet
    }
    await Bun.sleep(100);
  }
  throw new E2eError(`${what} did not start: ${log()}`);
}

async function startAnvil(port: number): Promise<string> {
  const anvil = spawn("anvil", ["--port", String(port), "--block-time", "1", "--chain-id", String(CHAIN_ID), "--silent"], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  children.push(anvil);
  let stderr = "";
  anvil.stderr?.on("data", (d) => (stderr += String(d)));
  const url = `http://127.0.0.1:${port}`;
  await waitFor(
    anvil,
    "anvil",
    async () =>
      (
        await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
        })
      ).ok,
    () => stderr,
  );
  return url;
}

// ---------- checks ----------

const failures: string[] = [];
let stepNo = 0;

async function step(name: string, body: (check: (cond: boolean, what: string) => void) => Promise<string>): Promise<void> {
  stepNo += 1;
  const label = `step ${stepNo} ${name}`;
  const local: string[] = [];
  const check = (cond: boolean, what: string) => {
    if (!cond) local.push(what);
  };
  let detail = "";
  try {
    detail = await body(check);
  } catch (e) {
    local.push(`threw ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
  }
  for (const f of local) failures.push(`${label}: ${f}`);
  console.log(`${local.length > 0 ? "FAIL" : "ok  "} ${label}: ${detail}`);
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

const dnsEncode = (name: string): Hex => toHex(packetToBytes(name));
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// ---------- main ----------

async function main(): Promise<void> {
  const build = spawnSync("forge", ["build"], { cwd: NAMES_DIR, encoding: "utf8" });
  if (build.status !== 0) throw new E2eError(`forge build in names/ failed: ${build.stderr || build.stdout}`);

  const rpcUrl = await startAnvil(await freePort());
  const chain = defineChain({
    id: CHAIN_ID,
    name: "anvil",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  // ccipRead is left at its default (on), so viem follows OffchainLookup by itself.
  const publicClient = createPublicClient({ chain, transport: http(rpcUrl), pollingInterval: 250 });
  const feePayer = privateKeyToAccount(ANVIL_DEV_KEY);
  const walletClient = createWalletClient({ chain, account: feePayer, transport: http(rpcUrl), pollingInterval: 250 });

  async function deploy(name: string, art: Artifact, args: unknown[]): Promise<Address> {
    const hash = await walletClient.deployContract({ abi: art.abi, bytecode: art.bytecode, args } as never);
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success" || !rc.contractAddress) throw new E2eError(`deploy ${name} failed`);
    return getAddress(rc.contractAddress);
  }

  async function write(address: Address, abi: Abi, functionName: string, args: unknown[]): Promise<void> {
    const hash = await walletClient.writeContract({ address, abi, functionName, args } as never);
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new E2eError(`${functionName} on ${address} reverted`);
  }

  // 1. Anvil, mocks, account, agent 1. Same shapes as cli/test/e2e.local.ts.
  let account: Address = zeroAddress;
  let owner!: ReturnType<typeof createSigner>;
  let ownerSeed!: Uint8Array;
  await step("anvil, mocks, account, add agent 1", async (check) => {
    const tokenArt = loadArtifact("MockToken");
    const routerArt = loadArtifact("MockRouter");
    const deployToken = (name: string, symbol: string, decimals: number) =>
      deploy(`MockToken ${symbol}`, tokenArt, buildArgs("MockToken", tokenArt.abi, { name, symbol, decimals }, { string: name, uint8: decimals }));
    const whbar = await deployToken("Wrapped HBAR", "WHBAR", 8);
    const tokenA = await deployToken("Mock USD", "MUSD", 6);
    const router = await deploy("MockRouter", routerArt, buildArgs("MockRouter", routerArt.abi, { whbar, weth: whbar }, { address: whbar }));
    await write(tokenA, tokenArt.abi, "mint", [router, ROUTER_TOKEN_FUNDING]);

    ownerSeed = newSeed();
    const agentSeed = newSeed();
    const ownerFirst = deriveKey(ownerSeed, CHAIN_ID, ZERO_ACCOUNT, OWNER_ID, 0n).address;
    account = await deploy("RotatingAccount", loadArtifact("RotatingAccount"), [ownerFirst, WAIT, router, whbar]);
    {
      const hash = await walletClient.sendTransaction({ to: account, value: parseEther("1") });
      const rc = await publicClient.waitForTransactionReceipt({ hash });
      if (rc.status !== "success") throw new E2eError("funding the account reverted");
    }
    const store = memoryStore();
    await store.set("seed", ownerSeed);
    owner = createSigner({ store, publicClient, walletClient, account, signerId: OWNER_ID } as never);
    const hbarRule: Rule = { token: HBAR, perAction: PER_ACTION, perDay: PER_DAY };
    const tokenRule: Rule = { token: tokenA, perAction: PER_ACTION, perDay: PER_DAY };
    const action: Action = {
      type: "addAgent",
      id: AGENT_ID,
      firstKey: deriveKey(agentSeed, CHAIN_ID, account, AGENT_ID, 0n).address,
      a: hbarRule,
      b: tokenRule,
    };
    const r = await withTimeout(owner.submit(action), SUBMIT_TIMEOUT_MS, "addAgent submit");
    check(r.outcome === "executed", `addAgent outcome ${r.outcome}`);
    return `anvil ${rpcUrl} account ${account} addAgent=${r.outcome}`;
  });
  if (account === zeroAddress) throw new E2eError("no account; cannot continue");

  const signerOnChain = async (id: number) => {
    const [key, index, active] = (await publicClient.readContract({
      address: account,
      abi: rotatingAccountAbi,
      functionName: "signers",
      args: [id],
    })) as readonly [Address, bigint, boolean, boolean];
    return { key: getAddress(key), index: BigInt(index), active };
  };

  // 2. Resolver with a throwaway gateway signer.
  const gatewayKey = generatePrivateKey();
  const gatewaySigner = privateKeyToAccount(gatewayKey).address;
  const resolverArt = loadArtifactFile(RESOLVER_ARTIFACT);
  const gwPort = await freePort();
  const gatewayBase = `http://127.0.0.1:${gwPort}`;
  let resolver: Address = zeroAddress;
  await step("deploy OffchainResolver", async (check) => {
    resolver = await deploy("OffchainResolver", resolverArt, [gatewayBase + TEMPLATE, [gatewaySigner]]);
    const trusted = await publicClient.readContract({ address: resolver, abi: resolverAbi, functionName: "signers", args: [gatewaySigner] });
    const url = await publicClient.readContract({ address: resolver, abi: resolverAbi, functionName: "url" });
    check(trusted, "gateway signer not trusted");
    check(url === gatewayBase + TEMPLATE, `url ${url}`);
    return `resolver ${resolver} signer ${gatewaySigner} url ${url}`;
  });
  if (resolver === zeroAddress) throw new E2eError("no resolver; cannot continue");

  // 3. The real gateway process. Note gwPort was picked above so the URL could go into the resolver.
  await step("start gateway process", async () => {
    const gw = spawn(process.execPath, ["run", GATEWAY], {
      cwd: ROOT,
      env: {
        ...process.env,
        ACCOUNT: account,
        RPC_URL: rpcUrl,
        RESOLVER_ADDRESS: resolver,
        GATEWAY_SIGNER_KEY: gatewayKey,
        ENS_NAME,
        PORT: String(gwPort),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(gw);
    let log = "";
    gw.stdout?.on("data", (d) => (log += String(d)));
    gw.stderr?.on("data", (d) => (log += String(d)));
    await waitFor(gw, "gateway", async () => (await fetch(gatewayBase, { method: "OPTIONS" })).status === 204, () => log);
    return `${gatewayBase} pid ${gw.pid}`;
  });

  // Every resolution goes through resolver.resolve, which reverts OffchainLookup; viem fetches the
  // gateway and calls resolveWithProof, where SignatureVerifier checks the gateway signature on chain.
  const resolveRaw = async (on: Address, name: string, data: Hex): Promise<Hex> =>
    publicClient.readContract({ address: on, abi: resolverAbi, functionName: "resolve", args: [dnsEncode(name), data] });
  const addr60 = async (name: string, on: Address = resolver): Promise<Address> =>
    decodeFunctionResult({
      abi: recordsAbi,
      functionName: "addr",
      args: [namehash(name)],
      data: await resolveRaw(on, name, encodeFunctionData({ abi: recordsAbi, functionName: "addr", args: [namehash(name)] })),
    }) as Address;
  const addrCoin = async (name: string, coin: bigint): Promise<Hex> =>
    decodeFunctionResult({
      abi: recordsAbi,
      functionName: "addr",
      args: [namehash(name), coin],
      data: await resolveRaw(resolver, name, encodeFunctionData({ abi: recordsAbi, functionName: "addr", args: [namehash(name), coin] })),
    }) as Hex;
  const text = async (name: string, key: string): Promise<string> =>
    decodeFunctionResult({
      abi: recordsAbi,
      functionName: "text",
      data: await resolveRaw(resolver, name, encodeFunctionData({ abi: recordsAbi, functionName: "text", args: [namehash(name), key] })),
    }) as string;

  async function checkSignerName(check: (c: boolean, w: string) => void, label: string, id: number): Promise<string> {
    const name = `${label}.${ENS_NAME}`;
    const s = await signerOnChain(id);
    const a = await addr60(name);
    const eth = await addrCoin(name, COIN_TYPE_ETH);
    const hedera = await addrCoin(name, COIN_TYPE_HEDERA_TESTNET);
    const index = await text(name, "key.index");
    const sid = await text(name, "signer.id");
    check(same(a, s.key), `${name} addr ${a}, chain ${s.key}`);
    check(same(eth, s.key), `${name} addr coin 60 ${eth}, chain ${s.key}`);
    check(same(hedera, s.key), `${name} addr coin 0x80000128 ${hedera}, chain ${s.key}`);
    check(index === s.index.toString(), `${name} key.index ${index}, chain ${s.index}`);
    check(sid === String(id), `${name} signer.id ${sid}`);
    return `${name} addr=${a} coin60=ok coinHedera=ok key.index=${index}`;
  }

  // 4. Resolve owner, agent 1 and the wallet name.
  let oldOwner: Address = zeroAddress;
  await step("resolve owner via CCIP-Read", async (check) => {
    oldOwner = (await signerOnChain(OWNER_ID)).key;
    return checkSignerName(check, "owner", OWNER_ID);
  });
  await step("resolve agent1 via CCIP-Read", (check) => checkSignerName(check, `agent${AGENT_ID}`, AGENT_ID));
  await step("resolve wallet name via CCIP-Read", async (check) => {
    const a = await addr60(ENS_NAME);
    const retired = await text(ENS_NAME, "key.retired");
    const chainRetired = await publicClient.readContract({ address: account, abi: rotatingAccountAbi, functionName: "retired" });
    check(same(a, account), `addr ${a}, account ${account}`);
    check(retired === String(chainRetired), `key.retired ${retired}, chain ${chainRetired}`);
    return `${ENS_NAME} addr=${a} key.retired=${retired}`;
  });

  // 5. One owner action rotates the owner key; the name follows with no resolver transaction.
  await step("owner rotation changes owner name", async (check) => {
    const action: Action = { type: "transfer", token: HBAR, to: feePayer.address, amount: 1n };
    const r = await withTimeout(owner.submit(action), SUBMIT_TIMEOUT_MS, "owner submit");
    check(r.outcome === "executed", `owner action outcome ${r.outcome} ${r.reason ?? ""}`);
    const now = await signerOnChain(OWNER_ID);
    const a = await addr60(`owner.${ENS_NAME}`);
    check(same(a, now.key), `owner addr ${a}, chain ${now.key}`);
    check(!same(a, oldOwner), `owner addr ${a} still equals old ${oldOwner}`);
    const detail = await checkSignerName(check, "owner", OWNER_ID);
    return `transfer=${r.outcome} old=${oldOwner} new=${a} | ${detail}`;
  });

  // 6a. A gateway signing with a key the resolver does not trust is rejected on chain.
  await step("foreign signer rejected by resolver", async (check) => {
    const roguePort = await freePort();
    const rogueBase = `http://127.0.0.1:${roguePort}`;
    // Trusts only the real gateway signer, but points at a gateway holding another key.
    const resolver2 = await deploy("OffchainResolver rogue", resolverArt, [rogueBase + TEMPLATE, [gatewaySigner]]);
    const rogue = spawn(process.execPath, ["run", GATEWAY], {
      cwd: ROOT,
      env: {
        ...process.env,
        ACCOUNT: account,
        RPC_URL: rpcUrl,
        RESOLVER_ADDRESS: resolver2,
        GATEWAY_SIGNER_KEY: generatePrivateKey(),
        ENS_NAME,
        PORT: String(roguePort),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(rogue);
    let log = "";
    rogue.stdout?.on("data", (d) => (log += String(d)));
    rogue.stderr?.on("data", (d) => (log += String(d)));
    await waitFor(rogue, "rogue gateway", async () => (await fetch(rogueBase, { method: "OPTIONS" })).status === 204, () => log);
    let err = "none";
    try {
      const a = await addr60(`owner.${ENS_NAME}`, resolver2);
      err = `resolved to ${a}`;
    } catch (e) {
      err = e instanceof BaseError ? e.shortMessage + " " + (e.details ?? "") + " " + e.message : String(e);
    }
    check(err.includes("SignatureVerifier: Invalid sigature"), `expected Invalid sigature revert, got: ${err.split("\n")[0]}`);
    rogue.kill("SIGKILL");
    return `resolver2 ${resolver2} reverted with "SignatureVerifier: Invalid sigature"`;
  });

  // 6b. Unknown labels and unserved records.
  await step("unknown label and gateway errors", async (check) => {
    const unknown = await addr60(`nobody.${ENS_NAME}`);
    const never = await addr60(`agent9.${ENS_NAME}`);
    const unknownCoin = await addrCoin(`nobody.${ENS_NAME}`, COIN_TYPE_ETH);
    const otherCoin = await addrCoin(`owner.${ENS_NAME}`, 0n);
    const outside = await addr60("owner.someone-else.eth");
    check(unknown === zeroAddress, `nobody addr ${unknown}`);
    check(never === zeroAddress, `agent9 addr ${never}`);
    check(unknownCoin === "0x", `nobody coin 60 ${unknownCoin}`);
    check(otherCoin === "0x", `owner coin 0 ${otherCoin}`);
    check(outside === zeroAddress, `outside name addr ${outside}`);

    // An unsupported record makes the gateway answer 400; viem surfaces it and no address comes back.
    let err = "none";
    try {
      const name = `owner.${ENS_NAME}`;
      await resolveRaw(resolver, name, encodeFunctionData({ abi: recordsAbi, functionName: "contenthash", args: [namehash(name)] }));
      err = "resolved";
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    }
    check(err.includes("unsupported record selector"), `contenthash: expected gateway 400, got: ${err.split("\n")[0]}`);

    // A sender other than the configured resolver gets 404 from the gateway.
    const callData = encodeFunctionData({
      abi: resolverAbi,
      functionName: "resolve",
      args: [dnsEncode(`owner.${ENS_NAME}`), encodeFunctionData({ abi: recordsAbi, functionName: "addr", args: [namehash(`owner.${ENS_NAME}`)] })],
    });
    const res = await fetch(`${gatewayBase}/${zeroAddress.slice(0, -1)}1/${callData}.json`);
    const body = (await res.json()) as { message?: string };
    check(res.status === 404, `foreign sender status ${res.status}`);
    return `nobody=${unknown} agent9=${never} coin0=${otherCoin} outside=${outside} contenthash=gateway 400 foreignSender=${res.status} ${body.message}`;
  });
}

let code = 0;
try {
  await main();
} catch (e) {
  code = 1;
  console.error(`ABORT ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
} finally {
  killAll();
}
if (failures.length > 0) {
  code = 1;
  for (const f of failures) console.error(`MISMATCH ${f}`);
}
console.log(code === 0 ? "names e2e: all steps passed" : "names e2e: FAILED");
process.exit(code);
