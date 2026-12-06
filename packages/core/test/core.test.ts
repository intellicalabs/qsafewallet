import { expect, spyOn, test } from "bun:test"
import { hkdfSync } from "node:crypto"
import { secp256k1 } from "@noble/curves/secp256k1"
import {
  bytesToHex, encodeAbiParameters, hexToBytes, keccak256, parseAbiParameters, recoverAddress,
  size, stringToHex, type Hex,
} from "viem"
import { deriveKey, newSeed, ZERO_ACCOUNT } from "../src/keys.ts"
import { commitOf, decodeAction, digestOf, domainOf, encodeAction, newSalt, signDigest, type Action, type Rule } from "../src/action.ts"
import { erc20Abi, rotatingAccountAbi, routerAbi } from "../src/abi.ts"
import { hederaTestnet, tinybarToWei, weiToTinybar } from "../src/networks.ts"
import { memoryStore } from "../src/store.ts"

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
const actions: [Action, number, number][] = [
  [{ type: "swap", tokenIn: ZERO_ACCOUNT, tokenOut: account, amountIn: 7n, minAmountOut: 2n }, 1, 128],
  [{ type: "transfer", token: account, to: nextKey, amount: 30n }, 2, 96],
  [{ type: "addAgent", id: 12, firstKey: nextKey, a, b }, 3, 256],
  [{ type: "removeAgent", id: 37 }, 4, 32],
  [{ type: "approve", pendingId: 2n ** 60n }, 6, 32],
  [{ type: "associate", token: account }, 9, 32],
]

for (const [action, id, length] of actions) {
  test(action.type + " has its specified type, length and round trip", () => {
    const { actionType, actionData } = encodeAction(action)
    expect(actionType).toBe(id)
    expect(size(actionData)).toBe(length)
    expect(decodeAction(actionType, actionData)).toEqual(action)
    if (action.type === "addAgent") {
      expect(actionData).toBe(encodeAbiParameters(
        parseAbiParameters("uint32,address,address,uint256,uint256,address,uint256,uint256"),
        [12, nextKey, a.token, a.perAction, a.perDay, b.token, b.perAction, b.perDay],
      ))
    }
  })
}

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
  expect(rotatingAccountAbi.filter(item => item.type === "error")).toHaveLength(10)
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
