import { createSigner, fileStore, HBAR, hederaTestnet, readAccount, readHistory, rotatingAccountAbi } from "@rkw/core"
import { createPublicClient, createWalletClient, getAddress, http, isAddress, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { hederaTestnet as chain } from "viem/chains"
import { CliError, ConfigurationError, type parse } from "./args"
import { associationSlots, loadBytecode, prepareOwner } from "./deploy"

function required(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new ConfigurationError(`Set ${name} before running this command`)
  return value
}

function payer(rpc: string) {
  const key = required("FEE_PAYER_KEY").replace(/^0x/i, "")
  if (!/^[\da-f]{64}$/i.test(key)) throw new ConfigurationError("FEE_PAYER_KEY must encode a 32 byte ECDSA private key")
  const account = privateKeyToAccount(`0x${key}` as Hex)
  return createWalletClient({ chain, transport: http(rpc), account })
}

function print(value: unknown) {
  console.log(JSON.stringify(value, (_, field) => typeof field === "bigint" ? field.toString() : field, 2))
}

const constructorAbi = [{
  type: "constructor", stateMutability: "nonpayable",
  inputs: [{ name: "ownerFirstKey", type: "address" }, { name: "wait_", type: "uint64" },
    { name: "router_", type: "address" }, { name: "whbar_", type: "address" }],
}] as const

export async function run(command: ReturnType<typeof parse>) {
  const rpc = process.env.RPC_URL ?? hederaTestnet.rpcUrl
  const mirror = process.env.MIRROR_URL ?? hederaTestnet.mirrorUrl
  const client = createPublicClient({ chain, transport: http(rpc) })
  if (command.name === "deploy") {
    const wallet = payer(rpc)
    const bytecode = await loadBytecode()
    const first = await prepareOwner(required("SEED_PATH"))
    const hash = await wallet.deployContract({ abi: constructorAbi, bytecode,
      args: [first, 10n, hederaTestnet.router, hederaTestnet.whbar], gas: 8_000_000n })
    console.error(`Deployment transaction ${hash}`)
    const receipt = await client.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success" || !receipt.contractAddress) throw new CliError("Deployment failed: " + hash)
    const slots = await associationSlots(mirror, receipt.contractAddress)
    console.log(`max_automatic_token_associations=${slots}`)
    console.log(receipt.contractAddress)
    return
  }
  const raw = required("ACCOUNT")
  if (!isAddress(raw)) throw new ConfigurationError("ACCOUNT must be an EVM address")
  const account = getAddress(raw)
  switch (command.name) {
    case "owner": {
      const signer = createSigner({ store: fileStore(required("SEED_PATH")), publicClient: client,
        walletClient: payer(rpc), account, signerId: 0 })
      print(await signer.submit(command.action))
      break
    }
    case "status":
      print(await readAccount(client, account, [HBAR, hederaTestnet.usdc, hederaTestnet.sauce]))
      break
    case "replay": {
      const [latest] = await readHistory(mirror, account)
      if (!latest) throw new CliError("No landed reveal found for " + account)
      const [, currentIndex, active] = await client.readContract({
        address: account, abi: rotatingAccountAbi, functionName: "signers", args: [latest.signerId],
      })
      print({ revealTx: latest.tx, signerId: latest.signerId, revealIndex: latest.index,
        currentIndex, active, indexRetired: currentIndex > latest.index })
      break
    }
  }
}
