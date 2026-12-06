/**
 * Read only. Prints the owner and resolver of ENS_NAME on Sepolia and resolves ENS_NAME, owner.ENS_NAME
 * and agent1.ENS_NAME through viem getEnsAddress (Universal Resolver, CCIP-Read on, strict so that a
 * resolver or gateway failure prints its decoded error instead of an empty result).
 *
 * Owner and resolver are read by walking the ENSv2 registry tree from the ETHRegistry, one label at a
 * time, with getState, ownerOf, getResolver and getSubregistry. A level with no resolver of its own is
 * served by the closest ancestor's resolver (https://docs.ens.domains/ensv2/registry-hierarchy).
 * The resolver the Universal Resolver will use is read with getEnsResolver.
 *
 * Env:
 *   SEPOLIA_RPC_URL  Sepolia JSON-RPC endpoint (default: public node)
 *   ENS_NAME         any .eth name, for example mywallet.eth
 *
 * Usage: bun run names/script/check-name.ts
 */
import { isAddressEqual, zeroAddress, type Address } from "viem";
import { ETH_REGISTRAR, STATUS, explainError, labelId, nameFromEnv, registrarAbi, registryAbi, sepoliaClient } from "./sepolia-ens.ts";

async function main(): Promise<void> {
  const client = await sepoliaClient();
  const { name, labels } = nameFromEnv();
  if (labels[labels.length - 1] !== "eth") throw new Error(`ENS_NAME must end in .eth, got ${name}`);

  console.log(`universal resolver ${client.chain?.contracts?.ensUniversalResolver?.address ?? "(viem default)"}`);
  let registry: Address | undefined = await client.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: "ETH_REGISTRY" });
  console.log(`registry walk from ETHRegistry ${registry}:`);
  for (let i = labels.length - 2; i >= 0 && registry !== undefined; i--) {
    const label = labels[i]!;
    const here = labels.slice(i).join(".");
    const [state, resolver, sub]: [{ status: number; expiry: bigint; tokenId: bigint }, Address, Address] = await Promise.all([
      client.readContract({ address: registry, abi: registryAbi, functionName: "getState", args: [labelId(label)] }),
      client.readContract({ address: registry, abi: registryAbi, functionName: "getResolver", args: [label] }),
      client.readContract({ address: registry, abi: registryAbi, functionName: "getSubregistry", args: [label] }),
    ]);
    const owner = await client.readContract({ address: registry, abi: registryAbi, functionName: "ownerOf", args: [state.tokenId] });
    console.log(`  ${here}`);
    console.log(`    status ${STATUS[state.status] ?? state.status}, expiry ${state.expiry}, owner ${owner}`);
    console.log(`    resolver ${isAddressEqual(resolver, zeroAddress) ? "(none of its own)" : resolver}, subregistry ${sub}`);
    registry = isAddressEqual(sub, zeroAddress) ? undefined : sub;
  }

  const effective = await client.getEnsResolver({ name }).catch((e: unknown) => `error: ${explainError(e)}`);
  console.log(`resolver used for ${name}: ${effective}`);

  console.log("\nresolution (getEnsAddress, CCIP-Read on):");
  for (const n of [name, `owner.${name}`, `agent1.${name}`]) {
    try {
      const address = await client.getEnsAddress({ name: n, strict: true });
      console.log(`  ${n.padEnd(40)} ${address ?? "(no address)"}`);
    } catch (e: unknown) {
      console.log(`  ${n.padEnd(40)} error: ${explainError(e)}`);
    }
  }
}

if (import.meta.main) {
  main().catch((e: unknown) => {
    console.error(explainError(e));
    process.exit(1);
  });
}
