import { hederaTestnet } from "@rkw/core"
import { createPublicClient, createWalletClient, formatEther, http, type Hex, type PublicClient } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { hederaTestnet as chain } from "viem/chains"
import { CliError, FeePayerError, feeWalletCommand, VerificationError } from "./args"
import { ensureEnvFile, envPath, readEnvValue, setEnvValue } from "./env"

const faucet = "https://portal.hedera.com/faucet"

function parseKey(encoded: string): Hex {
  const key = encoded.trim().replace(/^0x/i, "")
  if (!/^[\da-f]{64}$/i.test(key)) {
    throw new FeePayerError(`FEE_PAYER_KEY must encode a 32 byte ECDSA private key. Run: ${feeWalletCommand}`)
  }
  return `0x${key}`
}

// The fee payer key from the environment, or from the repository .env when the process was started elsewhere.
async function storedKey(): Promise<string | undefined> {
  return process.env.FEE_PAYER_KEY?.trim() || await readEnvValue("FEE_PAYER_KEY")
}

// Wallet client of the fee payer. Fails when the key is missing or the balance is zero.
export async function loadFeePayer(rpc: string, client: PublicClient) {
  const encoded = await storedKey()
  if (!encoded) throw new FeePayerError(`FEE_PAYER_KEY is not set. Run: ${feeWalletCommand}`)
  const account = privateKeyToAccount(parseKey(encoded))
  const balance = await client.getBalance({ address: account.address })
  if (balance === 0n) {
    throw new FeePayerError(`Fee wallet ${account.address} holds no HBAR. Fund it, then run: ${feeWalletCommand} --wait`)
  }
  return createWalletClient({ chain, transport: http(rpc), account })
}

type MirrorAccount = { id: string, hollow: boolean }

// The mirror node lists the account once HBAR reaches the address. A hollow account has no key until it signs.
async function mirrorAccount(mirror: string, address: string): Promise<MirrorAccount | undefined> {
  const url = `${mirror.replace(/\/+$/, "")}/api/v1/accounts/${address}`
  let response: Response
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(5000) })
  } catch (cause) {
    throw new CliError("Mirror request failed for " + url, { cause })
  }
  if (response.status === 404) return undefined
  if (!response.ok) throw new CliError(`Mirror returned HTTP ${response.status} for ${url}`)
  const body: { account?: unknown, key?: unknown } = await response.json()
  if (typeof body.account !== "string" || !/^\d+\.\d+\.\d+$/.test(body.account)) {
    throw new VerificationError("Mirror account record lacks an account id at " + url)
  }
  return { id: body.account, hollow: body.key === null || body.key === undefined }
}

export async function feeWallet(wait: boolean) {
  const rpc = process.env.RPC_URL || hederaTestnet.rpcUrl
  const mirror = process.env.MIRROR_URL || hederaTestnet.mirrorUrl
  let encoded = await storedKey()
  if (!encoded) {
    await ensureEnvFile()
    encoded = generatePrivateKey().slice(2)
    await setEnvValue("FEE_PAYER_KEY", encoded)
    await setEnvValue("HEDERA_OPERATOR_KEY", encoded)
    console.log(`Created a fee wallet key in ${envPath}`)
  }
  const address = privateKeyToAccount(parseKey(encoded)).address
  const client = createPublicClient({ chain, transport: http(rpc) })
  let balance = await client.getBalance({ address })
  console.log(`Fee wallet address: ${address}`)
  console.log(`Balance: ${formatEther(balance)} HBAR`)
  if (balance === 0n) {
    console.log(`Fund it: paste ${address} at ${faucet}, or send HBAR to it from any Hedera account.`)
  }
  if (wait && balance === 0n) {
    console.log("Waiting for HBAR, checking every 3 seconds.")
    while (balance === 0n) {
      await Bun.sleep(3000)
      balance = await client.getBalance({ address })
    }
    console.log(`Balance: ${formatEther(balance)} HBAR`)
  }
  let found = await mirrorAccount(mirror, address)
  // The mirror node ingests a transfer a few seconds after the relay reports the balance.
  for (let attempt = 0; wait && !found && attempt < 10; attempt++) {
    await Bun.sleep(3000)
    found = await mirrorAccount(mirror, address)
  }
  if (!found) {
    console.log("Hedera account id: none yet. It appears once HBAR reaches the address.")
    return
  }
  console.log(`Hedera account id: ${found.id}${found.hollow
    ? " (hollow: it gets its key with its first signed transaction, which deploy sends)" : ""}`)
  if (await readEnvValue("HEDERA_OPERATOR_ID") !== found.id) {
    await setEnvValue("HEDERA_OPERATOR_ID", found.id)
    console.log(`Wrote HEDERA_OPERATOR_ID=${found.id} to ${envPath}`)
  }
}
