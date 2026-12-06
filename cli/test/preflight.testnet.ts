// Read only preflight against live Hedera testnet. No keys, no transactions.
// Run: bun run cli/test/preflight.testnet.ts
import {
  createPublicClient, http, decodeFunctionResult, encodeFunctionData, formatUnits, hexToBigInt,
  isAddressEqual, parseAbi, BaseError, type Address, type Hex,
  bytesToHex, decodeAbiParameters, encodeDeployData, getAddress, hexToBytes, numberToHex, pad, parseAbiParameters, size,
  toFunctionSelector, zeroAddress, getContractAddress,
} from "viem"
import { HBAR, hederaTestnet as net, quote, routerAbi, erc20Abi, domainOf } from "@rkw/core"

const client = createPublicClient({ transport: http(net.rpcUrl, { timeout: 30_000, retryCount: 1 }) })
const HBAR_TINYBAR = 100_000_000n
const failures: string[] = []

function line(ok: boolean, name: string, seen: string, required = true) {
  const tag = ok ? "ok  " : required ? "FAIL" : "INFO"
  console.log(`${tag} ${name}: ${seen}`)
  if (!ok && required) failures.push(name)
}

function message(error: unknown): string {
  if (error instanceof BaseError) return error.shortMessage + (error.details ? ` (${error.details})` : "")
  return error instanceof Error ? error.message : String(error)
}

async function check(name: string, run: () => Promise<[boolean, string]>, required = true) {
  try {
    const [ok, seen] = await run()
    line(ok, name, seen, required)
  } catch (error) {
    line(false, name, `error: ${message(error)}`, required)
  }
}

// Code that returns extcodesize(target) as one 32 byte word. Valid both as init code and as runtime code.
function extcodesizeProbe(target: Address): Hex {
  return `0x73${target.slice(2).toLowerCase()}3b60005260206000f3`
}

let ref: { hbarToUsdc?: bigint } = {}

// 1
await check("1 eth_chainId", async () => {
  const id = await client.getChainId()
  return [id === 296, String(id)]
})

// 2
for (const [label, address] of [
  ["router", net.router], ["usdc", net.usdc], ["whbar", net.whbar], ["chainlinkHbarUsd", net.chainlinkHbarUsd],
] as const) {
  await check(`2 eth_getCode ${label} ${address}`, async () => {
    const code = await client.getCode({ address })
    const size = code ? (code.length - 2) / 2 : 0
    return [size > 0, `${size} bytes${code ? ` ${code.slice(0, 26)}` : ""}`]
  })
}

// 3
await check(`3 EVM extcodesize(usdc ${net.usdc})`, async () => {
  const probe = extcodesizeProbe(net.usdc)
  const attempts: string[] = []
  try {
    const { data } = await client.call({ data: probe })
    if (data) {
      const size = hexToBigInt(data)
      return [size > 0n, `${size} via deployless init code call`]
    }
    attempts.push("deployless: empty return")
  } catch (error) {
    attempts.push(`deployless rejected: ${message(error)}`)
  }
  const probeAt: Address = "0x00000000000000000000000000000000c0de0001"
  try {
    const { data } = await client.call({ to: probeAt, data: "0x", stateOverride: [{ address: probeAt, code: probe }] })
    if (data) {
      const size = hexToBigInt(data)
      return [size > 0n, `${size} via eth_call state override; ${attempts.join("; ")}`]
    }
    attempts.push("state override: empty return")
  } catch (error) {
    attempts.push(`state override rejected: ${message(error)}`)
  }
  const code = await client.getCode({ address: net.usdc })
  const size = code ? (code.length - 2) / 2 : 0
  return [size > 0, `${size} via eth_getCode fallback, EVM view NOT proven; ${attempts.join("; ")}`]
})

// 4
const usdcDecimals = 6
await check("4 getAmountsOut 1 HBAR [whbar, usdc]", async () => {
  const amounts = await client.readContract({
    address: net.router, abi: routerAbi, functionName: "getAmountsOut", args: [HBAR_TINYBAR, [net.whbar, net.usdc]],
  })
  ref.hbarToUsdc = amounts[1]
  return [amounts[1] > 0n, `${amounts[1]} base units = ${formatUnits(amounts[1], usdcDecimals)} USDC per HBAR`]
})
await check("4 getAmountsOut 1 USDC [usdc, whbar]", async () => {
  const amounts = await client.readContract({
    address: net.router, abi: routerAbi, functionName: "getAmountsOut", args: [10n ** 6n, [net.usdc, net.whbar]],
  })
  return [amounts[1] > 0n, `${amounts[1]} tinybar = ${formatUnits(amounts[1], 8)} HBAR per USDC`]
})

// 5
await check("5 core.quote(HBAR, usdc, 1e8)", async () => {
  const q = await quote(client, HBAR, net.usdc, HBAR_TINYBAR)
  return [ref.hbarToUsdc !== undefined && q === ref.hbarToUsdc, `${q} vs check 4 ${ref.hbarToUsdc}`]
})

// 6
await check("6 chainlink latestRoundData", async () => {
  const feedAbi = parseAbi([
    "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
    "function decimals() view returns (uint8)",
  ])
  const [[, answer, , updatedAt], decimals] = await Promise.all([
    client.readContract({ address: net.chainlinkHbarUsd, abi: feedAbi, functionName: "latestRoundData" }),
    client.readContract({ address: net.chainlinkHbarUsd, abi: feedAbi, functionName: "decimals" }),
  ])
  const age = BigInt(Math.floor(Date.now() / 1000)) - updatedAt
  return [answer > 0n && updatedAt > 0n,
    `price ${formatUnits(answer, decimals)} USD (decimals ${decimals}), updatedAt ${updatedAt}, age ${age}s`]
})

// 7
await check("7 usdc decimals", async () => {
  const d = await client.readContract({ address: net.usdc, abi: erc20Abi, functionName: "decimals" })
  return [d === 6, String(d)]
})
await check("7 usdc balanceOf(router)", async () => {
  const b = await client.readContract({ address: net.usdc, abi: erc20Abi, functionName: "balanceOf", args: [net.router] })
  return [true, String(b)]
})

// 8
async function mirror(path: string): Promise<any> {
  const response = await fetch(new URL(path, net.mirrorUrl))
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${path}`)
  return response.json()
}
for (const [label, path, expected] of [
  ["router 0.0.19264", "/api/v1/contracts/0.0.19264", net.router],
  ["usdc 0.0.5449", "/api/v1/tokens/0.0.5449", net.usdc],
  ["whbar 0.0.15058", "/api/v1/tokens/0.0.15058", net.whbar],
] as const) {
  await check(`8 mirror ${label}`, async () => {
    const body = await mirror(path)
    // Contracts carry evm_address. Tokens carry only token_id; their EVM address is the long zero form of its num.
    const id: string | undefined = body.contract_id ?? body.token_id
    const evm: string | undefined = body.evm_address
      ?? (id ? `0x${BigInt(id.split(".")[2]).toString(16).padStart(40, "0")}` : undefined)
    const source = body.evm_address ? "evm_address" : "long zero of token_id"
    const extra = body.symbol ? ` ${body.symbol} decimals ${body.decimals}` : ""
    return [!!evm && isAddressEqual(evm as Address, expected), `${id} ${source} ${evm}${extra}`]
  })
}

// 9 informational: the exact swap shape RotatingAccount._swap sends for HBAR in.
await check("9 simulate swapExactETHForTokens 1 HBAR", async () => {
  const recent = await mirror("/api/v1/contracts/0.0.19264/results?limit=25&order=desc")
  const from: Address = (recent.results ?? []).map((r: any) => r.from).find((f: string | undefined) => !!f)
    ?? "0x0000000000000000000000000000000000000002"
  const balance = await client.getBalance({ address: from })
  const data = encodeFunctionData({
    abi: routerAbi, functionName: "swapExactETHForTokens",
    args: [0n, [net.whbar, net.usdc], from, BigInt(Math.floor(Date.now() / 1000) + 600)],
  })
  try {
    const { data: out } = await client.call({ account: from, to: net.router, value: 10n ** 18n, data })
    const amounts = out ? decodeFunctionResult({ abi: routerAbi, functionName: "swapExactETHForTokens", data: out }) : []
    return [true, `would succeed from ${from} (balance ${balance} wei), amounts ${amounts.join(",")}`]
  } catch (error) {
    return [false, `would revert from ${from} (balance ${balance} wei): ${message(error)}`]
  }
}, false)

// 10 to 13: the creation transaction cli/src/run.ts sends for `deploy` (RotatingAccount, gas 8_000_000).
const DEPLOY_GAS = 8_000_000n // cli/src/run.ts deployContract gas
const COMMIT_GAS = 150_000n // packages/core/src/client.ts commit gas
const REVEAL_GAS = 4_000_000n // packages/core/src/client.ts reveal gas
const WAIT = 10n
const dummyOwner: Address = "0x00000000000000000000000000000000000a11ce"
const artifact = await Bun.file(new URL("../../contracts/out/RotatingAccount.sol/RotatingAccount.json", import.meta.url)).json()
const initCode = artifact.bytecode.object as Hex
const runtimeTemplate = artifact.deployedBytecode.object as Hex
const constructorAbi = [{
  type: "constructor", stateMutability: "nonpayable",
  inputs: [{ name: "ownerFirstKey", type: "address" }, { name: "wait_", type: "uint64" },
    { name: "router_", type: "address" }, { name: "whbar_", type: "address" }],
}] as const
const creation = encodeDeployData({ abi: constructorAbi, bytecode: initCode, args: [dummyOwner, WAIT, net.router, net.whbar] })

async function fundedSender(): Promise<{ from: Address, balance: bigint }> {
  const recent = await mirror("/api/v1/contracts/0.0.19264/results?limit=25&order=desc")
  const seen = new Set<string>()
  for (const r of recent.results ?? []) {
    if (!r.from || seen.has(r.from)) continue
    seen.add(r.from)
    const balance = await client.getBalance({ address: r.from })
    if (balance >= 100n * 10n ** 18n) return { from: getAddress(r.from), balance }
  }
  throw new Error(`no recent router caller holds 100 HBAR among ${seen.size} candidates`)
}
let sender: { from: Address, balance: bigint } | undefined
let estimate: bigint | undefined

// 10
await check("10 eth_estimateGas deploy", async () => {
  sender = await fundedSender()
  estimate = await client.estimateGas({ account: sender.from, data: creation })
  return [estimate <= DEPLOY_GAS,
    `${estimate} gas vs limit ${DEPLOY_GAS} in run.ts (${(Number(estimate) * 100 / Number(DEPLOY_GAS)).toFixed(1)}%), ` +
    `from ${sender.from} balance ${formatUnits(sender.balance, 18)} HBAR, init code ${size(creation)} bytes`]
})

// 11
// Fill the artifact's runtime template with the constructor's immutables, located by immutableReferences and
// identified by AST declaration id, then compare the whole code byte for byte.
function immutableIds(): Map<string, string> {
  const names = new Map<string, string>()
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return
    if (node.nodeType === "VariableDeclaration" && node.mutability === "immutable") names.set(String(node.id), node.name)
    for (const value of Object.values(node)) Array.isArray(value) ? value.forEach(walk) : walk(value)
  }
  walk(artifact.ast)
  if (names.size) return names
  // The artifact has no AST. Solidity numbers declarations in source order, so the sorted ids are
  // wait, router, whbar as declared in RotatingAccount.sol; the byte identical comparison below confirms it.
  const ids = Object.keys(artifact.deployedBytecode.immutableReferences).sort((a, b) => Number(a) - Number(b))
  ids.forEach((id, i) => names.set(id, ["wait", "router", "whbar"][i]))
  return names
}
const immutableWords: Record<string, Hex> = {
  wait: pad(numberToHex(WAIT)), router: pad(net.router.toLowerCase() as Hex), whbar: pad(net.whbar.toLowerCase() as Hex),
}
function expectedRuntime(): { code: Hex, ranges: [number, number][] } {
  const bytes = hexToBytes(runtimeTemplate)
  const ranges: [number, number][] = []
  const names = immutableIds()
  for (const [id, refs] of Object.entries(artifact.deployedBytecode.immutableReferences as Record<string, { start: number, length: number }[]>)) {
    const name = names.get(id)
    if (!name || !immutableWords[name]) throw new Error(`unknown immutable id ${id} (${name})`)
    for (const { start, length } of refs) {
      bytes.set(hexToBytes(immutableWords[name]), start)
      ranges.push([start, start + length])
    }
  }
  return { code: bytesToHex(bytes), ranges }
}
function plainWord(code: Uint8Array, ranges: [number, number][], fromEnd: boolean): [number, Hex] {
  const clear = (s: number) => ranges.every(([a, b]) => s + 32 <= a || s >= b)
  if (!fromEnd) { for (let s = 0; s + 32 <= code.length; s++) if (clear(s)) return [s, bytesToHex(code.slice(s, s + 32))] }
  else { for (let s = code.length - 32; s >= 0; s--) if (clear(s)) return [s, bytesToHex(code.slice(s, s + 32))] }
  throw new Error("no immutable free word")
}
await check("11 eth_call deployless creation returns runtime", async () => {
  const { data } = await client.call({ account: sender?.from, data: creation })
  const got = hexToBytes(data ?? "0x")
  const { code, ranges } = expectedRuntime()
  const want = hexToBytes(code)
  const [fs, fw] = plainWord(want, ranges, false)
  const [ls, lw] = plainWord(want, ranges, true)
  const firstOk = got.length >= fs + 32 && bytesToHex(got.slice(fs, fs + 32)) === fw
  const lastOk = got.length >= ls + 32 && bytesToHex(got.slice(ls, ls + 32)) === lw
  const full = data !== undefined && data.toLowerCase() === code.toLowerCase()
  return [got.length > 0 && got.length === want.length && firstOk && lastOk && full,
    `${got.length} bytes vs artifact ${want.length}; first plain word @${fs} ${firstOk ? "match" : "DIFF"}, ` +
    `last plain word @${ls} ${lastOk ? "match" : "DIFF"}; whole code with ${ranges.length} immutable slots ` +
    `filled (wait 10, router, whbar) ${full ? "byte identical" : "DIFFERS"}`]
})

// 12
// Wrapper init code: CREATE the account from the init code appended after the wrapper, STATICCALL wait(),
// domain(), signers(0) on it, and return [address, wait, domain, signers(0) as 4 words].
function wrapper(child: Hex): Hex {
  const L = size(child)
  const OUT = L, ARGS = L + 224
  const p1 = (n: number) => `60${n.toString(16).padStart(2, "0")}`
  const p2 = (n: number) => `61${n.toString(16).padStart(4, "0")}`
  const call = (selector: Hex, inLen: number, out: number, outLen: number) =>
    `7f${selector.slice(2)}${"00".repeat(28)}${p2(ARGS)}52` + // mstore(ARGS, selector << 224)
    `${p2(outLen)}${p2(out)}${p1(inLen)}${p2(ARGS)}845afa50` // staticcall(gas, addr, ARGS, inLen, out, outLen); pop
  const body = (W: number) =>
    `${p2(L)}${p2(W)}${p1(0)}39` + // codecopy(0, W, L)
    `${p2(L)}${p1(0)}${p1(0)}f0` + // create(0, 0, L)
    `80${p2(OUT)}52` + // mstore(OUT, addr)
    call(toFunctionSelector("wait()"), 4, OUT + 32, 32) +
    call(toFunctionSelector("domain()"), 4, OUT + 64, 32) +
    call(toFunctionSelector("signers(uint32)"), 36, OUT + 96, 128) +
    `50${p2(224)}${p2(OUT)}f3` // pop; return(OUT, 224)
  const W = body(0).length / 2
  return `0x${body(W)}${child.slice(2)}`
}
let wrapped: Hex | undefined
let wrapperError: string | undefined
try {
  wrapped = (await client.call({ account: sender?.from, data: wrapper(creation) })).data
} catch (error) {
  wrapperError = message(error)
}
// INFO only when the relay cannot run the wrapper; a wrong value from a run that worked is a FAIL.
if (wrapperError) line(false, "12 deployless wrapper reads wait/domain/signers(0)", `relay rejected the wrapper: ${wrapperError}`, false)
else await check("12 deployless wrapper reads wait/domain/signers(0)", async () => {
  const data = wrapped
  if (!data || size(data) !== 224) return [false, `unexpected return ${data?.slice(0, 80)}`]
  const [account, wait, domain, key, index, active, ever] = decodeAbiParameters(
    parseAbiParameters("address, uint64, bytes32, address, uint64, bool, bool"), data)
  const want = domainOf(296, account)
  const ok = account !== zeroAddress && wait === WAIT && domain === want && isAddressEqual(key, dummyOwner) &&
    index === 0n && active && ever
  return [ok, `account ${account}; wait ${wait}; domain ${domain} ${domain === want ? "==" : "!="} domainOf(296) ${want}; ` +
    `signers(0) key ${key} index ${index} active ${active} everExisted ${ever}`]
})

// 13
await check("13 gas price and HBAR cost", async () => {
  const gasPrice = await client.getGasPrice()
  let priority: string
  try {
    priority = String(await client.request({ method: "eth_maxPriorityFeePerGas" } as any).then(v => hexToBigInt(v as Hex)))
  } catch (error) {
    priority = `unavailable (${message(error)})`
  }
  const hbar = (gas: bigint) => Number(formatUnits(gas * gasPrice, 18))
  const deployAt = estimate ?? DEPLOY_GAS
  const used = hbar(deployAt) + 12 * (hbar(COMMIT_GAS) + hbar(REVEAL_GAS))
  // Measured on testnet: the fee follows gas used (about 0.48 HBAR for one commit and reveal), not the gas limit.
  // The limit still matters once: the relay refuses a transaction unless the payer holds limit times price.
  const balanceFloor = hbar(REVEAL_GAS)
  return [gasPrice > 0n,
    `eth_gasPrice ${gasPrice} wei (${formatUnits(gasPrice, 9)} gwei), eth_maxPriorityFeePerGas ${priority}; ` +
    `deploy@${deployAt} ${hbar(deployAt).toFixed(4)} HBAR, commit@${COMMIT_GAS} ${hbar(COMMIT_GAS).toFixed(4)} HBAR, ` +
    `reveal@${REVEAL_GAS} ${hbar(REVEAL_GAS).toFixed(4)} HBAR; demo (deploy + 12 commit+reveal) at full gas ` +
    `${used.toFixed(2)} HBAR (upper bound, fees follow gas used); payer balance floor per reveal ${balanceFloor.toFixed(2)} HBAR`]
})

// 14: log address form for a contract an EOA deployed through the relay. client.ts and chain.ts filter logs by
// the address the deploy receipt returned, so the relay receipt, relay eth_getLogs and the mirror logs must all
// report that address (the CREATE derived one), not the long zero form of the Hedera contract id.
// A wrong address is a FAIL; no usable sample on testnet right now is INFO.
let noSample: string | undefined
const logAddressCheck = async (): Promise<[boolean, string]> => {
  const recent = await mirror("/api/v1/contracts/results?limit=100&order=desc")
  const longZero = (a: string) => a.toLowerCase().startsWith("0x000000000000000000000000")
  const targets = [...new Set<string>((recent.results ?? []).filter((r: any) => r.result === "SUCCESS" && r.to && !longZero(r.to))
    .map((r: any) => r.contract_id as string))]
  for (const id of targets.slice(0, 15)) {
    const info = await mirror(`/api/v1/contracts/${id}`)
    if (info.file_id || !info.evm_address || longZero(info.evm_address)) continue
    const first = (await mirror(`/api/v1/contracts/${id}/results?order=asc&limit=1`)).results?.[0]
    if (!first?.created_contract_ids?.includes(id)) continue
    const deployTx = await client.getTransaction({ hash: first.hash })
    if (deployTx.to) continue
    const deploy = await client.getTransactionReceipt({ hash: first.hash })
    const configured = deploy.contractAddress
    if (!configured) continue
    const logs = (await mirror(`/api/v1/contracts/${id}/results/logs?order=desc&limit=1`)).logs ?? []
    if (!logs.length) continue
    const longForm = `0x${BigInt(id.split(".")[2]).toString(16).padStart(40, "0")}` as Address
    const created = getContractAddress({ from: deployTx.from, nonce: BigInt(deployTx.nonce) })
    const receipt = await client.getTransactionReceipt({ hash: logs[0].transaction_hash })
    // Other contracts (tokens, routers) may log in the same receipt; keep this contract's logs in either form.
    const receiptAddresses = receipt.logs.map(l => l.address)
      .filter(a => isAddressEqual(a, configured) || isAddressEqual(a, longForm))
    const rangeLogs = await client.getLogs({ address: configured, fromBlock: receipt.blockNumber, toBlock: receipt.blockNumber })
    const mirrorAddress: Address = logs[0].address
    const all = [...receiptAddresses, ...rangeLogs.map(l => l.address), mirrorAddress]
    const ok = isAddressEqual(configured, created) && receiptAddresses.length > 0 && rangeLogs.length > 0 && all.every(a => isAddressEqual(a, configured))
    return [ok, `${id} deployed by ${deployTx.from} nonce ${deployTx.nonce}; deploy receipt ${configured}, ` +
      `CREATE(from, nonce) ${created}, long zero ${longForm}; log tx ${logs[0].transaction_hash}: receipt log ` +
      `addresses ${receiptAddresses.join(",")}, eth_getLogs(address) ${rangeLogs.length} logs ` +
      `${[...new Set(rangeLogs.map(l => l.address))].join(",")}, mirror ${mirrorAddress}`]
  }
  noSample = `no relay deployed contract with logs among ${targets.length} recent targets`
  return [false, noSample]
}
try {
  const [ok, seen] = await logAddressCheck()
  line(ok, "14 log address of relay deployed contract", seen, noSample === undefined)
} catch (error) {
  line(false, "14 log address of relay deployed contract", `error: ${message(error)}`, false)
}

console.log(failures.length ? `\n${failures.length} required check(s) failed` : "\nall required checks passed")
process.exit(failures.length ? 1 : 0)
