import { Client, PrivateKey, TopicCreateTransaction } from "@hiero-ledger/sdk"
import { ConfigurationError, VerificationError } from "./args"

export async function createTopic() {
  const id = process.env.HEDERA_OPERATOR_ID?.trim()
  const encoded = process.env.HEDERA_OPERATOR_KEY?.trim()
  if (!id || !encoded) throw new ConfigurationError("Set HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY for topic creation")
  let key: PrivateKey
  try {
    key = PrivateKey.fromString(encoded)
  } catch {
    throw new ConfigurationError("Invalid HEDERA_OPERATOR_KEY. Use a DER encoded key or a raw Ed25519 key.")
  }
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
