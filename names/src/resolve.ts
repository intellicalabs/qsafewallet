// Resolves the wallet, owner and agent names on Sepolia through the standard ENS path (CCIP-Read on by default).
// Usage: bun run names/src/resolve.ts [agentId ...]
// With no ids, the agent ids are read from agentIds() on the Hedera account (needs ACCOUNT and RPC_URL).
import { type Address, createPublicClient, getAddress, http, isAddress, parseAbi } from "viem";
import { hederaTestnet, sepolia } from "viem/chains";
import { normalize } from "viem/ens";

function requireEnv(name: string): string {
  const v = process.env[name];
  if (v === undefined || v === "") throw new Error(`missing env ${name}`);
  return v;
}

async function agentIdsFromChain(): Promise<number[]> {
  const account = requireEnv("ACCOUNT");
  if (!isAddress(account, { strict: false })) throw new Error("env ACCOUNT is not an address");
  const hedera = createPublicClient({ chain: hederaTestnet, transport: http(requireEnv("RPC_URL")) });
  const ids = await hedera.readContract({
    address: getAddress(account) as Address,
    abi: parseAbi(["function agentIds() view returns (uint32[])"]),
    functionName: "agentIds",
  });
  return [...ids];
}

function parseIds(args: string[]): number[] {
  return args.map((a) => {
    if (!/^[1-9][0-9]*$/.test(a)) throw new Error(`agent id must be a positive integer: ${a}`);
    return Number(a);
  });
}

const ensName = normalize(requireEnv("ENS_NAME"));
const sepoliaClient = createPublicClient({ chain: sepolia, transport: http(requireEnv("SEPOLIA_RPC_URL")) });

const argIds = parseIds(process.argv.slice(2));
const agentIds = argIds.length > 0 ? argIds : await agentIdsFromChain();

const names = [ensName, `owner.${ensName}`, ...agentIds.map((id) => `agent${id}.${ensName}`)];

for (const name of names) {
  const [address, keyIndex, retired] = await Promise.all([
    sepoliaClient.getEnsAddress({ name }),
    sepoliaClient.getEnsText({ name, key: "key.index" }),
    name === ensName ? sepoliaClient.getEnsText({ name, key: "key.retired" }) : Promise.resolve(null),
  ]);
  const extra = retired === null ? "" : `  key.retired=${retired || "(empty)"}`;
  console.log(`${name}  address=${address ?? "(empty)"}  key.index=${keyIndex || "(empty)"}${extra}`);
}
