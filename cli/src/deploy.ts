import { mkdir, open, unlink } from "node:fs/promises"
import { dirname } from "node:path"
import { ContractId } from "@hiero-ledger/sdk"
import { deriveKey, fileStore, hederaTestnet, newSeed, ZERO_ACCOUNT } from "@rkw/core"
import { hexToBytes, type Address, type Hex } from "viem"
import { CliError, ConfigurationError, VerificationError } from "./args"

export async function loadBytecode(): Promise<Hex> {
  const path = new URL("../../contracts/out/RotatingAccount.sol/RotatingAccount.json", import.meta.url)
  const artifact = await Bun.file(path).json()
  const code = artifact?.bytecode?.object
  if (typeof code !== "string" || !/^0x(?:[\da-fA-F]{2})+$/.test(code)) {
    throw new ConfigurationError("Expected compiled creation bytecode in " + path.pathname)
  }
  return code as Hex
}

export async function prepareOwner(path: string): Promise<Address> {
  await mkdir(dirname(path), { recursive: true })
  const lockPath = path + ".deploy.lock"
  const lock = await open(lockPath, "wx", 0o600).catch(cause => {
    throw new ConfigurationError(`Could not reserve ${lockPath} for deployment`, { cause })
  })
  try {
    const store = fileStore(path)
    if (await store.get("seed") || await store.get("outstanding")) {
      throw new ConfigurationError("SEED_PATH already contains signer data. Use a fresh path for deployment.")
    }
    const seed = newSeed()
    const key = deriveKey(seed, hederaTestnet.chainId, ZERO_ACCOUNT, 0, 0n)
    await store.set("seed", seed)
    return key.address
  } finally {
    await lock.close()
    await unlink(lockPath)
  }
}

// The mirror wraps the serialized ContractID in field 1 of a protobuf Key.
export function verifyAdmin(id: unknown, admin: unknown): void {
  if (typeof id !== "string" || !/^\d+\.\d+\.\d+$/.test(id) || !admin || typeof admin !== "object" ||
      !("_type" in admin) || admin._type !== "ProtobufEncoded" || !("key" in admin) || typeof admin.key !== "string") {
    throw new VerificationError("Mirror response lacks a protobuf admin key or numeric contract id")
  }
  const hex = admin.key.replace(/^0x/i, "")
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) throw new VerificationError("Malformed admin key hex")
  const bytes = hexToBytes(`0x${hex}`)
  if (bytes[0] !== 0x0a || bytes[1] !== bytes.length - 2 || bytes[1] >= 128) {
    throw new VerificationError("Admin key must contain a single ContractID")
  }
  let decoded: ContractId
  try {
    decoded = ContractId.fromBytes(bytes.subarray(2))
  } catch (cause) {
    throw new VerificationError("Invalid admin ContractID", { cause })
  }
  if (decoded.toString() !== id) throw new VerificationError(`Admin key does not identify contract ${id}`)
}

// The mirror node ingests a record a few seconds after the relay reports it, so absence and throttling are retried.
export async function mirrorRecord(url: string): Promise<Record<string, unknown>> {
  for (let attempt = 1; ; attempt++) {
    let response: Response | undefined
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(5000) })
    } catch (cause) {
      if (attempt >= 15) throw new CliError("Mirror request failed for " + url, { cause })
    }
    if (response?.ok) {
      const body: unknown = await response.json()
      if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>
      throw new VerificationError("Expected a mirror record at " + url)
    }
    if (response && ((response.status !== 404 && response.status !== 429 && response.status < 500) || attempt >= 15)) {
      throw new CliError(`Mirror returned HTTP ${response.status} for ${url}`)
    }
    await Bun.sleep(2000)
  }
}

export async function associationSlots(base: string, account: Address): Promise<number> {
  const api = base.replace(/\/+$/, "") + "/api/v1"
  const contract = await mirrorRecord(`${api}/contracts/${account}`)
  verifyAdmin(contract.contract_id, contract.admin_key)
  const info = "max_automatic_token_associations" in contract ? contract : await mirrorRecord(`${api}/accounts/${contract.contract_id}`)
  const slots = info.max_automatic_token_associations
  if (typeof slots !== "number" || !Number.isSafeInteger(slots) || slots < -1) {
    throw new VerificationError("Mirror returned an invalid max_automatic_token_associations")
  }
  return slots
}
