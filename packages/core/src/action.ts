import { secp256k1 } from "@noble/curves/secp256k1"
import { keccak_256 } from "@noble/hashes/sha3"
import {
  bytesToHex, concatHex, decodeAbiParameters, encodeAbiParameters, hexToBytes, numberToHex,
  parseAbiParameters, size, stringToBytes, type Address, type Hex,
} from "viem"

export type Rule = { token: Address, perAction: bigint, perDay: bigint }
export type Action =
  | { type: "swap", tokenIn: Address, tokenOut: Address, amountIn: bigint, minAmountOut: bigint }
  | { type: "transfer", token: Address, to: Address, amount: bigint }
  | { type: "addAgent", id: number, firstKey: Address, a: Rule, b: Rule }
  | { type: "removeAgent", id: number }
  | { type: "approve", pendingId: bigint }
  | { type: "associate", token: Address }

export const ACTION_TYPE = { swap: 1, transfer: 2, addAgent: 3, removeAgent: 4, approve: 6, associate: 9 } as const
const swap = parseAbiParameters("address, address, uint256, uint256")
const transfer = parseAbiParameters("address, address, uint256")
const addAgent = parseAbiParameters([
  "uint32, address, Rule, Rule",
  "struct Rule { address token; uint256 perAction; uint256 perDay; }",
])
const removeAgent = parseAbiParameters("uint32")
const approve = parseAbiParameters("uint64")
const associate = parseAbiParameters("address")

export function encodeAction(a: Action): { actionType: number, actionData: Hex } {
  let actionData: Hex
  switch (a.type) {
    case "swap": actionData = encodeAbiParameters(swap, [a.tokenIn, a.tokenOut, a.amountIn, a.minAmountOut]); break
    case "transfer": actionData = encodeAbiParameters(transfer, [a.token, a.to, a.amount]); break
    case "addAgent": actionData = encodeAbiParameters(addAgent, [a.id, a.firstKey, a.a, a.b]); break
    case "removeAgent": actionData = encodeAbiParameters(removeAgent, [a.id]); break
    case "approve": actionData = encodeAbiParameters(approve, [a.pendingId]); break
    case "associate": actionData = encodeAbiParameters(associate, [a.token]); break
    default: throw new RangeError("Unknown action type")
  }
  return { actionType: ACTION_TYPE[a.type], actionData }
}

export function decodeAction(actionType: number, actionData: Hex): Action {
  const lengths: Record<number, number> = { 1: 128, 2: 96, 3: 256, 4: 32, 6: 32, 9: 32 }
  if (lengths[actionType] !== size(actionData)) throw new RangeError("Unexpected action type or data length")
  // The ABI decoder ignores dirty high bits and out of range words, so only data that encodes back unchanged is accepted.
  let action: Action
  try {
    action = decodeFields(actionType, actionData)
    if (encodeAction(action).actionData === actionData.toLowerCase()) return action
  } catch (error) {
    throw new RangeError("Action data is not canonical", { cause: error })
  }
  throw new RangeError("Action data is not canonical")
}

function decodeFields(actionType: number, actionData: Hex): Action {
  switch (actionType) {
    case ACTION_TYPE.swap: {
      const [tokenIn, tokenOut, amountIn, minAmountOut] = decodeAbiParameters(swap, actionData)
      return { type: "swap", tokenIn, tokenOut, amountIn, minAmountOut }
    }
    case ACTION_TYPE.transfer: {
      const [token, to, amount] = decodeAbiParameters(transfer, actionData)
      return { type: "transfer", token, to, amount }
    }
    case ACTION_TYPE.addAgent: {
      const [id, firstKey, a, b] = decodeAbiParameters(addAgent, actionData)
      return { type: "addAgent", id, firstKey, a, b }
    }
    case ACTION_TYPE.removeAgent: return { type: "removeAgent", id: decodeAbiParameters(removeAgent, actionData)[0] }
    case ACTION_TYPE.approve: return { type: "approve", pendingId: decodeAbiParameters(approve, actionData)[0] }
    case ACTION_TYPE.associate: return { type: "associate", token: decodeAbiParameters(associate, actionData)[0] }
    default: throw new RangeError("Unknown action type")
  }
}

const domainTag = bytesToHex(keccak_256(stringToBytes("rkw/v1")))
const domainFields = parseAbiParameters("bytes32, uint256, address")
const digestFields = parseAbiParameters("bytes32, uint32, uint64, address, uint8, bytes32, bytes")
const commitFields = parseAbiParameters("bytes32, bytes")

function hash(data: Hex): Hex {
  return bytesToHex(keccak_256(hexToBytes(data)))
}

export function domainOf(chainId: number, account: Address): Hex {
  if (!Number.isSafeInteger(chainId)) throw new RangeError("Invalid chain ID")
  return hash(encodeAbiParameters(domainFields, [domainTag, BigInt(chainId), account]))
}

export function digestOf(p: {
  chainId: number, account: Address, signerId: number, index: bigint,
  nextKey: Address, actionType: number, salt: Hex, actionData: Hex,
}): Hex {
  return hash(encodeAbiParameters(digestFields, [
    domainOf(p.chainId, p.account), p.signerId, p.index, p.nextKey, p.actionType, p.salt, p.actionData,
  ]))
}

export function signDigest(digest: Hex, privateKey: Hex): Hex {
  if (size(digest) !== 32) throw new RangeError("Digest must contain 32 bytes")
  const signature = secp256k1.sign(hexToBytes(digest), hexToBytes(privateKey), { lowS: true, prehash: false })
  if (signature.recovery > 1) throw new RangeError("Signature recovery ID is not representable")
  return concatHex([bytesToHex(signature.toCompactRawBytes()), numberToHex(27 + signature.recovery, { size: 1 })])
}

export function commitOf(digest: Hex, signature: Hex): Hex {
  return hash(encodeAbiParameters(commitFields, [digest, signature]))
}

export function newSalt(): Hex {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
}
