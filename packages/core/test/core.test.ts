import { expect, spyOn, test } from "bun:test"
import { hkdfSync } from "node:crypto"
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises"
import { join } from "node:path"
import { secp256k1 } from "@noble/curves/secp256k1"
import {
  bytesToHex, encodeAbiParameters, hexToBytes, keccak256, parseAbiParameters, recoverAddress,
  size, stringToHex, type Hex,
} from "viem"
import { deriveKey, newSeed, ZERO_ACCOUNT } from "../src/keys.ts"
import { commitOf, decodeAction, digestOf, domainOf, encodeAction, newSalt, signDigest, type Action, type Rule } from "../src/action.ts"
import { erc20Abi, rotatingAccountAbi, routerAbi } from "../src/abi.ts"
import { hederaTestnet, tinybarToWei, weiToTinybar } from "../src/networks.ts"
import { browserStore, fileStore, memoryStore } from "../src/store.ts"

const seed = Uint8Array.from({ length: 32 }, (_, index) => index)
const account = "0x1234567890123456789012345678901234567890"
const nextKey = "0x9999999999999999999999999999999999999999"
const salt = bytesToHex(seed)

function expectedKey(address: Hex, signer: string, index: string, counter: string) {
  const info = Buffer.from("726b772f7631" + "0000000000000128" + address.slice(2) + signer + index + counter, "hex")
  return bytesToHex(new Uint8Array(hkdfSync("sha256", seed, new Uint8Array(), info, 32)))
}

test("owner bootstrap key uses the zero account and later keys bind to the actual account", () => {
  const owner = deriveKey(seed, 296, account, 0, 0n)
  expect(owner).toEqual(deriveKey(seed, 296, account, 0, 0n))
  expect(owner).toEqual(deriveKey(seed, 296, ZERO_ACCOUNT, 0, 0n))
  expect(owner.privateKey).toBe(expectedKey(ZERO_ACCOUNT, "00000000", "0000000000000000", "00"))
  expect(deriveKey(seed, 296, account, 0, 1n).privateKey).toBe(expectedKey(account, "00000000", "0000000000000001", "00"))
  expect(deriveKey(seed, 296, account, 1, 0n).privateKey).toBe(expectedKey(account, "00000001", "0000000000000000", "00"))
})

test("derived keys match fixed vectors computed outside the code under test", () => {
  expect(deriveKey(seed, 296, account, 0, 0n).privateKey)
    .toBe("0x1b22ce2ef0f24bf2d3ed6268ddf67b0d2825d045145c386fcfd3eee71a07fe0b")
  expect(deriveKey(seed, 296, account, 0, 1n).privateKey)
    .toBe("0x728f6cfecfd6fbacf1034a84e21f83bfdbcff1eb1ed60d95ddfbaae015a8389d")
  expect(deriveKey(seed, 296, account, 7, 0x0102030405060708n).privateKey)
    .toBe("0x9002d9aa8d25b220ab04074f28d3dde7a13e3388359442d23dd3cd29de523451")
})

test("derivation retries with counter one after a rejected scalar", () => {
  const valid = spyOn(secp256k1.utils, "isValidPrivateKey").mockReturnValueOnce(false)
  try {
    const key = deriveKey(seed, 296, account, 0x01020304, 0x0102030405060708n)
    expect(key.privateKey).toBe(expectedKey(account, "01020304", "0102030405060708", "01"))
  } finally {
    valid.mockRestore()
  }
})

const a: Rule = { token: ZERO_ACCOUNT, perAction: 10n, perDay: 93n }
const b: Rule = { token: account, perAction: 2n ** 180n, perDay: 2n ** 220n }
const word = (value: bigint | Hex) => (typeof value === "bigint" ? value.toString(16) : value.slice(2)).padStart(64, "0")
const actions: [Action, number, number, Hex][] = [
  [{ type: "swap", tokenIn: ZERO_ACCOUNT, tokenOut: account, amountIn: 7n, minAmountOut: 2n }, 1, 128,
    `0x${word(ZERO_ACCOUNT)}${word(account)}${word(7n)}${word(2n)}`],
  [{ type: "transfer", token: account, to: nextKey, amount: 30n }, 2, 96,
    `0x${word(account)}${word(nextKey)}${word(30n)}`],
  [{ type: "addAgent", id: 12, firstKey: nextKey, a, b }, 3, 256,
    `0x${word(12n)}${word(nextKey)}${word(a.token)}${word(a.perAction)}${word(a.perDay)}${word(b.token)}${word(b.perAction)}${word(b.perDay)}`],
  [{ type: "removeAgent", id: 37 }, 4, 32, `0x${word(37n)}`],
  [{ type: "approve", pendingId: 2n ** 60n }, 6, 32, `0x${word(2n ** 60n)}`],
  [{ type: "associate", token: account }, 9, 32, `0x${word(account)}`],
]

for (const [action, id, length, expected] of actions) {
  test(action.type + " has its specified type, layout, length and round trip", () => {
    const { actionType, actionData } = encodeAction(action)
    expect(actionType).toBe(id)
    expect(size(actionData)).toBe(length)
    expect(actionData).toBe(expected)
    expect(decodeAction(actionType, actionData)).toEqual(action)
  })
}

test("decoding rejects data that does not encode back unchanged", () => {
  expect(() => decodeAction(9, `0x${"ff".repeat(12)}${account.slice(2)}`)).toThrow("Action data is not canonical")
  expect(() => decodeAction(6, `0x${"ff".repeat(32)}`)).toThrow("Action data is not canonical")
  expect(() => decodeAction(4, `0x${"ff".repeat(28)}00000025`)).toThrow("Action data is not canonical")
  expect(() => decodeAction(4, `0x${word(37n)}00`)).toThrow("Unexpected action type or data length")
  expect(() => decodeAction(5, `0x${word(37n)}`)).toThrow("Unexpected action type or data length")
  expect(decodeAction(9, `0x${word(account)}`.toUpperCase().replace("0X", "0x") as Hex)).toEqual({ type: "associate", token: account })
})

test("domain and digest match fixed vectors encoded by hand outside the code under test", () => {
  const { actionType, actionData } = encodeAction(actions[0][0])
  expect(domainOf(296, account)).toBe("0x9ec01d6984c916016d74dc2bebeffe401bb4d28f79bf9cbc9fe96aba8634a4c9")
  expect(digestOf({ chainId: 296, account, signerId: 4, index: 8n, nextKey, actionType, salt, actionData }))
    .toBe("0x2ebdfdfbcb7ce87d79d11f858909a1890ee44f10a6d9a8b927d53c6d8964c54b")
})

test("domain, digest and commitment match Solidity ABI hashes and the raw signature recovers the key", async () => {
  const { actionType, actionData } = encodeAction(actions[0][0])
  const domain = keccak256(encodeAbiParameters(parseAbiParameters("bytes32,uint256,address"), [
    keccak256(stringToHex("rkw/v1")), 296n, account,
  ]))
  expect(domainOf(296, account)).toBe(domain)
  const digest = digestOf({ chainId: 296, account, signerId: 4, index: 8n, nextKey, actionType, salt, actionData })
  expect(digest).toBe(keccak256(encodeAbiParameters(
    parseAbiParameters("bytes32,uint32,uint64,address,uint8,bytes32,bytes"),
    [domain, 4, 8n, nextKey, actionType, salt, actionData],
  )))
  const key = deriveKey(seed, 296, account, 4, 8n)
  const signature = signDigest(digest, key.privateKey)
  expect(signDigest(digest, key.privateKey)).toBe(signature)
  expect(size(signature)).toBe(65)
  expect([27, 28]).toContain(hexToBytes(signature)[64])
  expect(BigInt("0x" + signature.slice(66, 130))).toBeLessThanOrEqual(
    0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n,
  )
  expect(await recoverAddress({ hash: digest, signature })).toBe(key.address)
  expect(commitOf(digest, signature)).toBe(keccak256(encodeAbiParameters(parseAbiParameters("bytes32,bytes"), [digest, signature])))
})

test("ABI exports, denominations and random byte lengths", () => {
  expect(rotatingAccountAbi.filter(item => item.type === "function")).toHaveLength(16)
  expect(rotatingAccountAbi.filter(item => item.type === "error").map(item => item.name)).toEqual(expect.arrayContaining([
    "InvalidConfiguration", "ExecutionFailed",
  ]))
  expect(rotatingAccountAbi.filter(item => item.type === "error")).toHaveLength(12)
  expect(rotatingAccountAbi.filter(item => item.type === "event")).toHaveLength(8)
  expect(routerAbi).toHaveLength(3)
  expect(erc20Abi).toHaveLength(6)
  expect(hederaTestnet.chainId).toBe(296)
  expect(tinybarToWei(3n)).toBe(30_000_000_000n)
  expect(weiToTinybar(30_000_000_000n)).toBe(3n)
  expect(newSeed()).toHaveLength(32)
  expect(size(newSalt())).toBe(32)
})

test("memory store isolates stored bytes from caller mutations", async () => {
  const store = memoryStore()
  const bytes = Uint8Array.of(42)
  await store.set("seed", bytes)
  bytes.fill(0)
  const read = await store.get("seed")
  expect(read).toEqual(Uint8Array.of(42))
  read!.fill(1)
  expect(await store.get("seed")).toEqual(Uint8Array.of(42))
  await store.delete("seed")
  expect(await store.get("seed")).toBeNull()
})

test("file store writes a mode 0600 file atomically and keeps every entry", async () => {
  const directory = await mkdtemp(join(import.meta.dir, ".store-"))
  try {
    const file = join(directory, "signer.json")
    const store = fileStore(file)
    expect(await store.get("seed")).toBeNull()
    const secret = Uint8Array.from({ length: 32 }, (_, index) => 255 - index)
    await Promise.all([store.set("seed", secret), store.set("outstanding", Uint8Array.of(1, 2))])
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(await readdir(directory)).toEqual(["signer.json"])
    expect(await fileStore(file).get("seed")).toEqual(secret)
    await store.delete("outstanding")
    expect(await store.get("outstanding")).toBeNull()
    expect(await store.get("seed")).toEqual(secret)
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ seed: bytesToHex(secret) })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("browser store round trips bytes and rejects corrupt values without echoing them", async () => {
  const items = new Map<string, string>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value) },
    removeItem: (key: string) => { items.delete(key) },
  } })
  try {
    const store = browserStore("rkw")
    const bytes = Uint8Array.of(0, 1, 127, 128, 255)
    await store.set("seed", bytes)
    expect(await store.get("seed")).toEqual(bytes)
    expect(await browserStore("other").get("seed")).toBeNull()
    items.set(JSON.stringify(["rkw", "seed"]), "0xsecretz")
    const error = await store.get("seed").catch((caught: Error) => caught)
    expect(error).toBeInstanceOf(TypeError)
    expect((error as Error).message).not.toContain("secret")
    await store.delete("seed")
    expect(await store.get("seed")).toBeNull()
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous)
    else delete (globalThis as { localStorage?: unknown }).localStorage
  }
})
