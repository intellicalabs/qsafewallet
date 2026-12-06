import { createSigner, fileStore, HBAR, hederaTestnet, readAccount, readHistory, rotatingAccountAbi, tinybarToWei } from "@rkw/core"
import {
  BaseError, ContractFunctionRevertedError, createPublicClient, createWalletClient, decodeErrorResult, decodeFunctionData,
  getAddress, http, isAddress, isHex, type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { hederaTestnet as chain } from "viem/chains"
import { CliError, ConfigurationError, VerificationError, type parse } from "./args"
import { associationSlots, loadBytecode, mirrorRecord, prepareOwner } from "./deploy"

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

function revertName(data: unknown): string {
  if (!isHex(data) || data.length < 10) return `unknown (${String(data)})`
  try {
    return decodeErrorResult({ abi: rotatingAccountAbi, data }).errorName
  } catch {
    return `unknown (${data})`
  }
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
    console.error(`Deployed ${receipt.contractAddress}. Verifying admin key and association slots.`)
    const slots = await associationSlots(mirror, receipt.contractAddress)
    console.log(`max_automatic_token_associations=${slots}`)
    if (slots !== -1) console.error(`Association slots are limited. Run: owner associate ${hederaTestnet.usdc}`)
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
    case "fund": {
      const wallet = payer(rpc)
      const hash = await wallet.sendTransaction({ to: account, value: tinybarToWei(command.tinybars), gas: 200_000n })
      console.error(`Funding transaction ${hash}`)
      const receipt = await client.waitForTransactionReceipt({ hash })
      if (receipt.status !== "success") throw new CliError("Funding reverted: " + hash)
      print({ fundTx: hash, tinybars: command.tinybars })
      break
    }
    case "replay": {
      const [latest] = await readHistory(mirror, account)
      if (!latest) throw new CliError("No landed reveal found for " + account)
      const api = mirror.replace(/\/+$/, "") + "/api/v1"
      const original = await mirrorRecord(`${api}/contracts/results/${latest.tx}`)
      const input = original.function_parameters
      if (!isHex(input)) throw new VerificationError("Mirror result lacks the reveal input for " + latest.tx)
      const call = decodeFunctionData({ abi: rotatingAccountAbi, data: input })
      if (call.functionName !== "reveal") throw new VerificationError(`Transaction ${latest.tx} did not call reveal directly`)
      const wallet = payer(rpc)
      let simulated: string
      try {
        await client.simulateContract({ address: account, abi: rotatingAccountAbi, functionName: "reveal",
          args: call.args, account: wallet.account, gas: 4_000_000n })
        simulated = ""
      } catch (error) {
        const reverted = error instanceof BaseError ? error.walk(e => e instanceof ContractFunctionRevertedError) : null
        if (!(reverted instanceof ContractFunctionRevertedError)) throw error
        simulated = reverted.data?.errorName ?? revertName(reverted.raw)
      }
      // A replay that would succeed is a contract defect; sending it would repeat a signed action.
      if (!simulated) throw new VerificationError(`Replay of ${latest.tx} would succeed. Not sending it.`)
      console.error(`Simulated revert ${simulated}. Sending the replay.`)
      const hash = await wallet.sendTransaction({ to: account, data: input, gas: 4_000_000n })
      const receipt = await client.waitForTransactionReceipt({ hash })
      const landed = await mirrorRecord(`${api}/contracts/results/${hash}`)
      print({ originalTx: latest.tx, signerId: latest.signerId, revealIndex: latest.index, simulatedRevert: simulated,
        replayTx: hash, replayStatus: receipt.status, onChainRevert: revertName(landed.error_message) })
      if (receipt.status === "success") throw new VerificationError("Replay landed without reverting: " + hash)
      break
    }
  }
}
