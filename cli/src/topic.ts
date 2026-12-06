import { Client, PrivateKey, TopicCreateTransaction } from "@hiero-ledger/sdk"
import { hederaTestnet } from "@rkw/core"
import { ConfigurationError, VerificationError } from "./args"

// A raw hex key carries no curve. Pick the parse whose public key the mirror node holds for the account.
async function operatorKey(id: string, encoded: string): Promise<PrivateKey> {
  const raw = encoded.replace(/^0x/i, "")
  let candidates: PrivateKey[]
  try {
    candidates = PrivateKey.isDerKey(raw) ? [PrivateKey.fromStringDer(raw)]
      : /^[\da-f]{64}$/i.test(raw) ? [PrivateKey.fromStringECDSA(raw), PrivateKey.fromStringED25519(raw)]
      : []
  } catch {
    candidates = []
  }
  if (!candidates.length) {
    throw new ConfigurationError("Invalid HEDERA_OPERATOR_KEY. Use a DER encoded key or a 32 byte hex key.")
  }
  const mirror = (process.env.MIRROR_URL ?? hederaTestnet.mirrorUrl).replace(/\/+$/, "")
  const response = await fetch(`${mirror}/api/v1/accounts/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(5000) })
  if (!response.ok) throw new VerificationError(`Mirror returned HTTP ${response.status} for operator ${id}`)
  const body: { key?: { _type?: string, key?: string } } = await response.json()
  const onChain = body.key?.key?.toLowerCase()
  const match = candidates.find(k => k.publicKey.toStringRaw().toLowerCase() === onChain)
  if (!match) throw new ConfigurationError(`HEDERA_OPERATOR_KEY does not match the ${body.key?._type ?? "unknown"} key of ${id}`)
  return match
}

export async function createTopic() {
  const id = process.env.HEDERA_OPERATOR_ID?.trim()
  const encoded = process.env.HEDERA_OPERATOR_KEY?.trim()
  if (!id || !encoded) throw new ConfigurationError("Set HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY for topic creation")
  const key = await operatorKey(id, encoded)
  const client = Client.forTestnet()
  try {
    client.setOperator(id, key)
    const tx = await new TopicCreateTransaction().execute(client)
    const receipt = await tx.getReceipt(client)
    if (!receipt.topicId) throw new VerificationError("Topic receipt is missing the topic id")
    console.log(receipt.topicId.toString())
  } finally {
    client.close()
  }
}
