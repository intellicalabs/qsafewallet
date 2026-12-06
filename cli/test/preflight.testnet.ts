// Read only preflight against live Hedera testnet. No keys, no transactions.
// Run: bun run cli/test/preflight.testnet.ts
import {
  createPublicClient, http, decodeFunctionResult, encodeFunctionData, formatUnits, hexToBigInt,
  isAddressEqual, parseAbi, BaseError, type Address, type Hex,
} from "viem"
import { HBAR, hederaTestnet as net, quote, routerAbi, erc20Abi } from "@rkw/core"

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

console.log(failures.length ? `\n${failures.length} required check(s) failed` : "\nall required checks passed")
process.exit(failures.length ? 1 : 0)
