import { secp256k1 } from "@noble/curves/secp256k1"
import { hkdf } from "@noble/hashes/hkdf"
import { sha256 } from "@noble/hashes/sha256"
import { keccak_256 } from "@noble/hashes/sha3"
import {
  bytesToHex, concatBytes, getAddress, hexToBytes, numberToBytes, stringToBytes, zeroAddress,
  type Address, type Hex,
} from "viem"

export const ZERO_ACCOUNT: Address = zeroAddress

export function newSeed(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32))
}

export function deriveKey(seed: Uint8Array, chainId: number, account: Address, signerId: number, i: bigint):
  { privateKey: Hex, address: Address } {
  if (seed.length !== 32) throw new RangeError("Seed must contain 32 bytes")
  if (!Number.isSafeInteger(chainId)) throw new RangeError("Invalid chain ID")
  const address = getAddress(account)
  const info = concatBytes([
    stringToBytes("rkw/v1"), numberToBytes(chainId, { size: 8 }),
    hexToBytes(signerId === 0 && i === 0n ? ZERO_ACCOUNT : address),
    numberToBytes(signerId, { size: 4 }), numberToBytes(i, { size: 8 }), new Uint8Array(1),
  ])
  for (let counter = 0; counter < 256; counter++) {
    info[info.length - 1] = counter
    const key = hkdf(sha256, seed, undefined, info, 32)
    if (secp256k1.utils.isValidPrivateKey(key)) {
      const publicKey = secp256k1.getPublicKey(key, false)
      return { privateKey: bytesToHex(key), address: getAddress(bytesToHex(keccak_256(publicKey.subarray(1)).slice(-20))) }
    }
  }
  throw new RangeError("Key derivation exhausted the counter")
}
