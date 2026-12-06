// Kill then resume over one store in one process, against an in memory chain, so the ordering is fixed.
// The tick test on Anvil (agent/test/tick.local.ts, step 5) once hung in this resume path; these cases pin the
// orderings that path can take after a kill and bound each resume in time.
import { expect, test } from "bun:test"
import {
  encodeAbiParameters, encodeEventTopics, isAddressEqual, keccak256, parseAbiParameters, toHex,
  type Address, type Hex, type PublicClient, type WalletClient,
} from "viem"
import { rotatingAccountAbi } from "../src/abi.ts"
import { digestOf } from "../src/action.ts"
import { createSigner, type SubmitEvent } from "../src/client.ts"
import { deriveKey, newSeed, ZERO_ACCOUNT } from "../src/keys.ts"
import { memoryStore } from "../src/store.ts"

const CHAIN_ID = 31337
const account: Address = "0x00000000000000000000000000000000000000aa"
const payer: Address = "0x00000000000000000000000000000000000000bb"

/** Commit and reveal land in the block they are sent in; every block read moves the clock past any wait. */
function fakeChain(firstKey: Address) {
  const s = {
    key: firstKey, index: 0n, block: 10n, time: 1_000n, nonce: 0,
    commits: new Map<Hex, { time: bigint, block: bigint, hash: Hex }>(),
    retired: [] as { block: bigint, hash: Hex, index: bigint, retiredKey: Address, nextKey: Address }[],
    receipts: new Map<Hex, { logs: { address: Address, topics: Hex[], data: Hex }[] }>(),
    sent: [] as { fn: string, nonce: number }[],
  }
  const hashOf = () => keccak256(toHex(`tx${s.nonce}`))
  const rpc = {
    getChainId: async () => CHAIN_ID,
    getBlockNumber: async () => s.block,
    getBlock: async () => { s.block += 1n; s.time += 100n; return { number: s.block, timestamp: s.time } },
    getTransactionCount: async () => s.nonce,
    getGasPrice: async () => 1n,
    simulateContract: async () => ({}),
    readContract: async ({ functionName, args }: { functionName: string, args: any[] }) => {
      switch (functionName) {
        case "signers": return [s.key, s.index, true]
        case "wait": return 8n
        case "commits": return s.commits.get(args[0])?.time ?? 0n
        case "digestOf": {
          const [signerId, index, nextKey, actionType, salt, actionData] = args
          return digestOf({ chainId: CHAIN_ID, account, signerId, index, nextKey, actionType, salt, actionData })
        }
      }
      throw new Error("unexpected read " + functionName)
    },
    getContractEvents: async ({ eventName, fromBlock, toBlock, args }: any) => {
      const inRange = (b: bigint) => b >= fromBlock && b <= toBlock
      if (eventName === "Committed") {
        // Like the Hedera relay, a topic filter of all zeros matches nothing, so the client must not send one.
        if (args) throw new Error("unexpected topic filter")
        return [...s.commits].filter(([, c]) => inRange(c.block))
          .map(([key, c]) => ({ transactionHash: c.hash, args: { c: key, time: c.time } }))
      }
      return s.retired.filter(r => inRange(r.block)).map(r => ({ transactionHash: r.hash,
        args: { signerId: 0, index: r.index, retiredKey: r.retiredKey, nextKey: r.nextKey } }))
    },
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => s.receipts.get(hash)!,
  }
  const wallet = {
    account: { address: payer },
    chain: undefined,
    writeContract: async ({ functionName, args, nonce }: { functionName: string, args: any[], nonce?: number }) => {
      const hash = hashOf()
      s.sent.push({ fn: functionName, nonce: nonce ?? s.nonce })
      s.nonce += 1
      s.block += 1n
      if (functionName === "commit") {
        if (!s.commits.has(args[0])) s.commits.set(args[0], { time: s.time, block: s.block, hash })
        return hash
      }
      const [signerId, index, nextKey, actionType, , actionData] = args
      if (index !== s.index) return hash
      s.retired.push({ block: s.block, hash, index, retiredKey: s.key, nextKey })
      const topics = (eventName: "KeyRetired" | "ActionExecuted") =>
        encodeEventTopics({ abi: rotatingAccountAbi, eventName, args: { signerId } }) as Hex[]
      s.receipts.set(hash, { logs: [
        { address: account, topics: topics("KeyRetired"),
          data: encodeAbiParameters(parseAbiParameters("uint64, address, address"), [index, s.key, nextKey]) },
        { address: account, topics: topics("ActionExecuted"),
          data: encodeAbiParameters(parseAbiParameters("uint64, uint8, bytes, bytes"), [index, actionType, actionData, "0x"]) },
      ] })
      s.key = nextKey
      s.index += 1n
      return hash
    },
  }
  return { s, rpc: rpc as unknown as PublicClient, wallet: wallet as unknown as WalletClient }
}

class Killed extends Error {}

async function killThenResume(kill: "committed" | "afterCommitSend") {
  const seed = newSeed()
  const chain = fakeChain(deriveKey(seed, CHAIN_ID, ZERO_ACCOUNT, 0, 0n).address)
  const store = memoryStore()
  await store.set("seed", seed)
  const onEvent = (e: SubmitEvent) => { if (kill === "committed" && e.state === "committed") throw new Killed() }
  // A wallet that throws once its commit is broadcast stands for a crash before the commit hash is saved.
  const killerWallet = kill === "afterCommitSend" ? { ...chain.wallet, writeContract: async (a: any) => {
    await (chain.wallet.writeContract as any)(a)
    throw new Killed()
  } } as unknown as WalletClient : chain.wallet
  const killer = createSigner({ store, publicClient: chain.rpc, walletClient: killerWallet, account, signerId: 0, onEvent })
  const action = { type: "transfer", token: payer, to: payer, amount: 1n } as const
  await expect(killer.submit(action)).rejects.toBeInstanceOf(Killed)
  expect(JSON.parse(new TextDecoder().decode((await store.get("outstanding"))!)).phase)
    .toBe(kill === "committed" ? "committed" : "signed")

  const fresh = createSigner({ store, publicClient: chain.rpc, walletClient: chain.wallet, account, signerId: 0 })
  const started = Date.now()
  const receipt = await fresh.resume()
  expect(Date.now() - started).toBeLessThan(10_000)
  expect(receipt?.outcome).toBe("executed")
  expect(receipt?.index).toBe(0n)
  expect(chain.s.sent.map(x => x.fn)).toEqual(["commit", "reveal"])
  expect(chain.s.sent[1]!.nonce).toBe(1)
  expect(isAddressEqual(chain.s.key, deriveKey(seed, CHAIN_ID, account, 0, 1n).address)).toBe(true)
  expect(await store.get("outstanding")).toBeNull()
  expect(await fresh.resume()).toBeNull()
}

test("a submit killed by its committed event leaves no lock, and a fresh signer reveals once", () =>
  killThenResume("committed"), 20_000)

test("a submit killed after its commit broadcast recovers the commit hash and reveals once", () =>
  killThenResume("afterCommitSend"), 20_000)
