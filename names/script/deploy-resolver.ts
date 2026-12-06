/**
 * Deploys the ENS OffchainResolver (names/contracts/OffchainResolver.sol) on Sepolia.
 *
 * Run `forge build` in names/ first: this script compiles nothing and reads the
 * artifact at names/out/OffchainResolver.sol/OffchainResolver.json.
 *
 * Env:
 *   SEPOLIA_RPC_URL      Sepolia JSON-RPC endpoint
 *   SEPOLIA_DEPLOYER_KEY 32 byte hex key that pays for the deploy
 *   GATEWAY_URL          Public HTTPS base URL of the gateway, for example https://gw.example.com
 *   GATEWAY_SIGNER_KEY   The gateway's signing key. Only its address goes on chain.
 *
 * Usage: bun names/script/deploy-resolver.ts
 */
import { join } from "node:path";
import { createPublicClient, createWalletClient, getAddress, http, isHex, type Abi, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const ARTIFACT = join(import.meta.dir, "..", "out", "OffchainResolver.sol", "OffchainResolver.json");
const TEMPLATE = "/{sender}/{data}.json";

function requireEnv(name: string): string {
  const v = process.env[name];
  if (v === undefined || v === "") throw new Error(`missing env ${name}`);
  return v;
}

function requireKey(name: string): Hex {
  const v = requireEnv(name);
  if (!isHex(v, { strict: true }) || v.length !== 66) throw new Error(`env ${name} must be a 32 byte hex key`);
  return v;
}

/** Appends the ERC-3668 GET template to the gateway base URL unless it already carries one. */
export function resolverUrl(gatewayUrl: string): string {
  if (gatewayUrl.includes("{sender}")) return gatewayUrl;
  return gatewayUrl.replace(/\/+$/, "") + TEMPLATE;
}

async function loadArtifact(): Promise<{ abi: Abi; bytecode: Hex }> {
  const file = Bun.file(ARTIFACT);
  if (!(await file.exists())) throw new Error(`missing ${ARTIFACT}: run \`forge build\` in names/ first`);
  const json = (await file.json()) as { abi?: Abi; bytecode?: { object?: string } };
  const bytecode = json.bytecode?.object;
  if (json.abi === undefined || bytecode === undefined || !isHex(bytecode, { strict: true }) || bytecode === "0x") {
    throw new Error(`${ARTIFACT} has no abi or bytecode`);
  }
  return { abi: json.abi, bytecode };
}

async function main(): Promise<void> {
  const rpcUrl = requireEnv("SEPOLIA_RPC_URL");
  const deployer = privateKeyToAccount(requireKey("SEPOLIA_DEPLOYER_KEY"));
  const signer = privateKeyToAccount(requireKey("GATEWAY_SIGNER_KEY")).address;
  const url = resolverUrl(requireEnv("GATEWAY_URL"));
  if (!url.startsWith("https://")) {
    console.warn(`warning: ${url} is not HTTPS. Browsers and most clients will refuse it.`);
  }

  const { abi, bytecode } = await loadArtifact();
  const transport = http(rpcUrl);
  const publicClient = createPublicClient({ chain: sepolia, transport });
  const chainId = await publicClient.getChainId();
  if (chainId !== sepolia.id) throw new Error(`SEPOLIA_RPC_URL serves chain ${chainId}, expected ${sepolia.id}`);
  const wallet = createWalletClient({ account: deployer, chain: sepolia, transport });

  console.log(`deployer ${deployer.address}`);
  console.log(`url      ${url}`);
  console.log(`signer   ${signer}`);

  const hash = await wallet.deployContract({ abi, bytecode, args: [url, [signer]] });
  console.log(`tx       ${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success" || !receipt.contractAddress) {
    throw new Error(`deploy failed in tx ${hash}`);
  }
  const resolver = getAddress(receipt.contractAddress);

  console.log(`\nOffchainResolver deployed at ${resolver}`);
  console.log(`https://sepolia.etherscan.io/address/${resolver}`);
  console.log("\nNext:");
  console.log(`  1. Set RESOLVER_ADDRESS=${resolver} for the gateway and restart it.`);
  console.log(`  2. Set the name's resolver: RESOLVER_ADDRESS=${resolver} bun run names/script/set-resolver.ts`);
}

if (import.meta.main) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
