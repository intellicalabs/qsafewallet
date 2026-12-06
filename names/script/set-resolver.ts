/**
 * Sets the resolver of ENS_NAME (<label>.eth) to RESOLVER_ADDRESS on Sepolia.
 *
 * On Sepolia new .eth names live in the ENSv2 ETHRegistry, a PermissionedRegistry read from
 * ETHRegistrar.ETH_REGISTRY(). Its setResolver(anyId, resolver) needs ROLE_SET_RESOLVER on the name,
 * which the registrar grants the owner at registration. ENSv2 has no NameWrapper, so for a name made by
 * register-name.ts the registry is the only place to set it.
 *
 * A name from the legacy ENSv1 contracts shows in the ENSv2 registry as RESERVED with the ENSV1Resolver
 * bridge as resolver (seen live for offchaindemo.eth). Its resolver lives in the ENSv1 registry or the
 * ENSv1 NameWrapper. This script reports such a name and its ENSv1 owner and changes nothing.
 *
 * Env:
 *   SEPOLIA_RPC_URL      Sepolia JSON-RPC endpoint (default: public node)
 *   SEPOLIA_DEPLOYER_KEY 32 byte hex key of the name's owner. Optional with --dry-run
 *   ENS_NAME             <label>.eth
 *   RESOLVER_ADDRESS     the OffchainResolver to set
 *
 * Usage: bun run names/script/set-resolver.ts [--dry-run]
 */
import { createWalletClient, http, isAddressEqual, namehash, parseAbi, zeroAddress, type Address } from "viem";
import { sepolia } from "viem/chains";
import {
  DEFAULT_SEPOLIA_RPC,
  ETH_REGISTRAR,
  ROLE_SET_RESOLVER,
  STATUS,
  checkResolver,
  deployerFromEnv,
  env,
  explainError,
  labelId,
  nameFromEnv,
  registrarAbi,
  registryAbi,
  resolverFromEnv,
  secondLevelLabel,
  sepoliaClient,
} from "./sepolia-ens.ts";

/** Legacy ENSv1 registry, the same address on every network (ENS deployments page, "Sepolia (Legacy)"). */
const V1_REGISTRY: Address = "0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e";

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const client = await sepoliaClient();
  const { name, labels } = nameFromEnv();
  const label = secondLevelLabel(labels);
  const resolver = resolverFromEnv(true)!;
  const account = deployerFromEnv();
  if (account === undefined && !dryRun) throw new Error("missing env SEPOLIA_DEPLOYER_KEY");

  await checkResolver(client, resolver);
  const registry = await client.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: "ETH_REGISTRY" });
  const state = await client.readContract({ address: registry, abi: registryAbi, functionName: "getState", args: [labelId(label)] });
  const owner = await client.readContract({ address: registry, abi: registryAbi, functionName: "ownerOf", args: [state.tokenId] });
  const current = await client.readContract({ address: registry, abi: registryAbi, functionName: "getResolver", args: [label] });

  console.log(`name      ${name}`);
  console.log(`registry  ${registry} (ENSv2 ETHRegistry)`);
  console.log(`status    ${STATUS[state.status] ?? state.status}, expiry ${state.expiry}`);
  console.log(`owner     ${owner}`);
  console.log(`resolver  ${current} now, ${resolver} wanted`);

  if (STATUS[state.status] !== "REGISTERED" || isAddressEqual(owner, zeroAddress)) {
    const v1Owner = await client.readContract({
      address: V1_REGISTRY,
      abi: parseAbi(["function owner(bytes32 node) view returns (address)"]),
      functionName: "owner",
      args: [namehash(name)],
    });
    if (!isAddressEqual(v1Owner, zeroAddress)) {
      throw new Error(`${name} is an ENSv1 name (ENSv1 registry owner ${v1Owner}). This script sets ENSv2 resolvers only. Register a new name with register-name.ts`);
    }
    throw new Error(`${name} is not registered. Run register-name.ts first`);
  }
  if (isAddressEqual(current, resolver)) {
    console.log("\nresolver already set. Nothing to do.");
    return;
  }

  const from = account?.address ?? owner;
  const allowed = await client.readContract({ address: registry, abi: registryAbi, functionName: "hasRoles", args: [state.tokenId, ROLE_SET_RESOLVER, from] });
  console.log(`caller    ${from}${account === undefined ? " (the owner; no SEPOLIA_DEPLOYER_KEY given)" : ""}, ROLE_SET_RESOLVER ${allowed ? "yes" : "no"}`);
  if (!allowed) throw new Error(`${from} lacks ROLE_SET_RESOLVER on ${name}`);

  const { request } = await client.simulateContract({
    account: account ?? from,
    address: registry,
    abi: registryAbi,
    functionName: "setResolver",
    args: [state.tokenId, resolver],
  });
  const gas = await client.estimateContractGas(request);
  console.log(`setResolver(${state.tokenId}, ${resolver}) simulated: ok, gas ${gas}`);
  if (dryRun) {
    console.log("\ndry run: nothing sent.");
    return;
  }

  const wallet = createWalletClient({ account: account!, chain: sepolia, transport: http(env("SEPOLIA_RPC_URL") ?? DEFAULT_SEPOLIA_RPC) });
  const hash = await wallet.writeContract({ address: registry, abi: registryAbi, functionName: "setResolver", args: [state.tokenId, resolver], chain: sepolia });
  console.log(`tx        ${hash}`);
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`setResolver reverted in tx ${hash}`);
  console.log(`\nresolver of ${name} set to ${resolver}. Next: bun run names/script/check-name.ts`);
}

if (import.meta.main) {
  main().catch((e: unknown) => {
    console.error(explainError(e));
    process.exit(1);
  });
}
