/**
 * Registers ENS_NAME (<label>.eth) on Sepolia through the ENSv2 ETHRegistrar, with the deployer as owner
 * and RESOLVER_ADDRESS as resolver in the same register call.
 *
 * Flow (ETHRegistrar source, ensdomains/contracts-v2 src/registrar/ETHRegistrar.sol):
 *   1. isAvailable(label) and getRegisterPrice(label, duration, MockUSDC). The fee is paid in MockUSDC, not ETH.
 *   2. mint MockUSDC to the deployer if its balance is short (mint has no access control), then approve the registrar.
 *   3. commit(makeCommitment(label, owner, secret, subregistry, resolver, duration, referrer)).
 *   4. wait until MIN_COMMITMENT_AGE seconds have passed on chain, and register before MAX_COMMITMENT_AGE.
 *   5. register(label, owner, secret, subregistry, resolver, duration, paymentToken, referrer).
 *      The registrar pulls base + premium with transferFrom and grants the owner ROLE_SET_RESOLVER.
 *
 * Env:
 *   SEPOLIA_RPC_URL      Sepolia JSON-RPC endpoint (default: public node)
 *   SEPOLIA_DEPLOYER_KEY 32 byte hex key; owns the name and pays gas. Optional with --dry-run
 *   ENS_NAME             <label>.eth
 *   RESOLVER_ADDRESS     resolver to set at registration. Optional: without it the name gets no resolver
 *
 * Usage: bun run names/script/register-name.ts [--dry-run]
 *
 * --dry-run does every read and simulates each write with eth_call, sending nothing. The register call is
 * simulated with a state override that ages the commitment and funds the MockUSDC balance and allowance,
 * so it runs the real register path without the earlier transactions having landed.
 */
import {
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  formatEther,
  formatUnits,
  http,
  keccak256,
  parseEther,
  toHex,
  zeroAddress,
  zeroHash,
  type Account,
  type Address,
  type Hex,
  type PublicClient,
  type StateOverride,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import {
  COMMITMENT_AT_SLOT,
  DEFAULT_SEPOLIA_RPC,
  ETH_REGISTRAR,
  MOCK_USDC,
  USDC_ALLOWANCES_SLOT,
  USDC_BALANCES_SLOT,
  checkResolver,
  deployerFromEnv,
  env,
  erc20Abi,
  explainError,
  nameFromEnv,
  oracleAbi,
  registrarAbi,
  requireCode,
  resolverFromEnv,
  secondLevelLabel,
  sepoliaClient,
} from "./sepolia-ens.ts";

const ONE_YEAR = 365n * 24n * 60n * 60n;

function mappingSlot(key: Hex, slot: bigint, keyType: "address" | "bytes32"): Hex {
  return keccak256(encodeAbiParameters([{ type: keyType }, { type: "uint256" }], [key, slot]));
}

function word(value: bigint): Hex {
  return toHex(value, { size: 32 });
}

async function latestTimestamp(client: PublicClient): Promise<bigint> {
  return (await client.getBlock({ blockTag: "latest" })).timestamp;
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const client = await sepoliaClient();
  const { name, labels } = nameFromEnv();
  const label = secondLevelLabel(labels);
  const resolver = resolverFromEnv(false);

  let account: Account | undefined = deployerFromEnv();
  if (account === undefined) {
    if (!dryRun) throw new Error("missing env SEPOLIA_DEPLOYER_KEY");
    account = privateKeyToAccount(generatePrivateKey());
    console.log(`no SEPOLIA_DEPLOYER_KEY: simulating as throwaway address ${account.address}`);
  }
  const owner = account.address;

  await requireCode(client, ETH_REGISTRAR, "ETHRegistrar");
  await requireCode(client, MOCK_USDC, "MockUSDC");
  if (resolver !== undefined) await checkResolver(client, resolver);

  const read = <F extends "ETH_REGISTRY" | "MIN_COMMITMENT_AGE" | "MAX_COMMITMENT_AGE" | "MIN_REGISTER_DURATION" | "rentPriceOracle">(
    functionName: F,
  ) => client.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName });
  const [registry, minAge, maxAge, minDuration, oracle] = await Promise.all([
    read("ETH_REGISTRY"),
    read("MIN_COMMITMENT_AGE"),
    read("MAX_COMMITMENT_AGE"),
    read("MIN_REGISTER_DURATION"),
    read("rentPriceOracle"),
  ]);
  const duration = ONE_YEAR > minDuration ? ONE_YEAR : minDuration;

  const okToken = await client.readContract({ address: oracle, abi: oracleAbi, functionName: "isPaymentToken", args: [MOCK_USDC] });
  if (!okToken) throw new Error(`rent price oracle ${oracle} does not accept MockUSDC ${MOCK_USDC}`);

  console.log(`name        ${name}`);
  console.log(`owner       ${owner}`);
  console.log(`resolver    ${resolver ?? "(none: set RESOLVER_ADDRESS to set it at registration)"}`);
  console.log(`registrar   ${ETH_REGISTRAR}`);
  console.log(`registry    ${registry}`);
  console.log(`commitment  min age ${minAge}s, max age ${maxAge}s`);
  console.log(`duration    ${duration}s (minimum ${minDuration}s)`);

  const available = await client.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: "isAvailable", args: [label] });
  if (!available) {
    console.log(`\n${name} is not available. Run check-name.ts to see its owner.`);
    process.exit(dryRun ? 0 : 1);
  }

  const [[base, premium], decimals, symbol, usdcBalance, allowance, ethBalance, fees] = await Promise.all([
    client.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: "getRegisterPrice", args: [label, duration, MOCK_USDC] }),
    client.readContract({ address: MOCK_USDC, abi: erc20Abi, functionName: "decimals" }),
    client.readContract({ address: MOCK_USDC, abi: erc20Abi, functionName: "symbol" }),
    client.readContract({ address: MOCK_USDC, abi: erc20Abi, functionName: "balanceOf", args: [owner] }),
    client.readContract({ address: MOCK_USDC, abi: erc20Abi, functionName: "allowance", args: [owner, ETH_REGISTRAR] }),
    client.getBalance({ address: owner }),
    client.estimateFeesPerGas(),
  ]);
  const price = base + premium;
  // A premium only decays, so a 10% margin covers any change between this read and register.
  const budget = price + price / 10n;
  console.log(`\navailable   yes`);
  console.log(`fee         ${formatUnits(price, decimals)} ${symbol} (base ${formatUnits(base, decimals)}, premium ${formatUnits(premium, decimals)}). The fee is not paid in ETH`);
  console.log(`${symbol} bal  ${formatUnits(usdcBalance, decimals)}, allowance to registrar ${formatUnits(allowance, decimals)}`);
  console.log(`ETH balance ${formatEther(ethBalance)}`);

  const secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const commitArgs = [label, owner, secret, zeroAddress, resolver ?? zeroAddress, duration, zeroHash] as const;
  const commitment = await client.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: "makeCommitment", args: commitArgs });
  console.log(`secret      ${secret}`);
  console.log(`commitment  ${commitment}`);

  const needMint = usdcBalance < budget;
  const needApprove = allowance < budget;
  const registerArgs = [label, owner, secret, zeroAddress, resolver ?? zeroAddress, duration, MOCK_USDC, zeroHash] as const;
  const registerData = encodeFunctionData({ abi: registrarAbi, functionName: "register", args: registerArgs });

  // A dry run with an unfunded address gets 1 ETH by state override, so gas estimation does not fail on balance.
  const gasFunding: StateOverride = dryRun && ethBalance < parseEther("1") ? [{ address: owner, balance: parseEther("1") }] : [];

  // Steps 1 to 3 need no earlier state, so they simulate as they are.
  const steps: { what: string; gas: bigint }[] = [];
  const simulateStep = async (what: string, to: Address, data: Hex): Promise<void> => {
    await client.call({ account, to, data, stateOverride: gasFunding });
    steps.push({ what, gas: await client.estimateGas({ account, to, data, stateOverride: gasFunding }) });
    console.log(`${what.split(" ")[0]!.padEnd(11)} simulated: ok`);
  };
  console.log("");
  if (needMint) {
    await simulateStep(`mint ${formatUnits(budget, decimals)} ${symbol}`, MOCK_USDC, encodeFunctionData({ abi: erc20Abi, functionName: "mint", args: [owner, budget] }));
  }
  if (needApprove) {
    await simulateStep(`approve registrar for ${formatUnits(budget, decimals)} ${symbol}`, MOCK_USDC, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [ETH_REGISTRAR, budget] }));
  }
  await simulateStep("commit", ETH_REGISTRAR, encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }));

  // Without the commit landed, register must revert on the commitment check. This proves the call reaches it.
  const control = await client.call({ account, to: ETH_REGISTRAR, data: registerData }).then(
    () => "did not revert",
    (e: unknown) => explainError(e),
  );
  console.log(`register    without commit: ${control}`);

  // Register needs an aged commitment and a funded allowance: supply both as a state override.
  const now = await latestTimestamp(client);
  const agedAt = now - minAge - 30n;
  const stateOverride: StateOverride = [
    ...gasFunding,
    {
      address: ETH_REGISTRAR,
      stateDiff: [{ slot: mappingSlot(commitment, COMMITMENT_AT_SLOT, "bytes32"), value: word(agedAt) }],
    },
    {
      address: MOCK_USDC,
      stateDiff: [
        { slot: mappingSlot(owner, USDC_BALANCES_SLOT, "address"), value: word(budget) },
        {
          slot: keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [ETH_REGISTRAR, mappingSlot(owner, USDC_ALLOWANCES_SLOT, "address")])),
          value: word(budget),
        },
      ],
    },
  ];
  const simulated = await client.call({ account, to: ETH_REGISTRAR, data: registerData, stateOverride });
  console.log(`register    simulated with state override: ok, returns tokenId ${simulated.data === undefined ? "(none)" : BigInt(simulated.data)}`);
  steps.push({ what: "register", gas: await client.estimateGas({ account, to: ETH_REGISTRAR, data: registerData, stateOverride }) });

  const maxFee = fees.maxFeePerGas ?? 0n;
  let totalGas = 0n;
  console.log(`\nsteps (gas at max fee ${formatUnits(maxFee, 9)} gwei):`);
  for (const s of steps) {
    totalGas += s.gas;
    console.log(`  ${s.what.padEnd(40)} gas ${s.gas.toString().padStart(7)}  ~${formatEther(s.gas * maxFee)} ETH`);
  }
  const ethNeeded = totalGas * maxFee;
  console.log(`  total                                    gas ${totalGas.toString().padStart(7)}  ~${formatEther(ethNeeded)} ETH`);
  if (ethBalance < ethNeeded) console.log(`warning: ETH balance ${formatEther(ethBalance)} is below the estimate. Fund ${owner}.`);

  if (dryRun) {
    console.log("\ndry run: nothing sent.");
    return;
  }

  const wallet = createWalletClient({ account, chain: sepolia, transport: http(env("SEPOLIA_RPC_URL") ?? DEFAULT_SEPOLIA_RPC) });
  const send = async (what: string, hash: Hex): Promise<bigint> => {
    console.log(`${what.padEnd(10)} tx ${hash}`);
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`${what} reverted in tx ${hash}`);
    return receipt.blockNumber;
  };

  console.log("");
  if (needMint) await send("mint", await wallet.writeContract({ address: MOCK_USDC, abi: erc20Abi, functionName: "mint", args: [owner, budget], chain: sepolia }));
  if (needApprove) await send("approve", await wallet.writeContract({ address: MOCK_USDC, abi: erc20Abi, functionName: "approve", args: [ETH_REGISTRAR, budget], chain: sepolia }));
  await send("commit", await wallet.writeContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: "commit", args: [commitment], chain: sepolia }));

  const committedAt = await client.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: "commitmentAt", args: [commitment] });
  const validFrom = committedAt + minAge;
  console.log(`waiting until block time ${validFrom} (commit at ${committedAt}, min age ${minAge}s)`);
  while ((await latestTimestamp(client)) <= validFrom) await Bun.sleep(5_000);

  const { request } = await client.simulateContract({ account, address: ETH_REGISTRAR, abi: registrarAbi, functionName: "register", args: registerArgs });
  await send("register", await wallet.writeContract(request));

  console.log(`\nregistered ${name} to ${owner}${resolver === undefined ? "" : ` with resolver ${resolver}`}`);
  console.log("Next: bun run names/script/check-name.ts");
}

async function run(): Promise<void> {
  try {
    await main();
  } catch (e: unknown) {
    console.error(explainError(e));
    process.exit(1);
  }
}

if (import.meta.main) await run();

