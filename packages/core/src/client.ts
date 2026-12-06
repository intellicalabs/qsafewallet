import {
  BaseError, decodeAbiParameters, isAddressEqual, parseEventLogs, zeroAddress, zeroHash,
  type Address, type Hex, type PublicClient, type WalletClient,
} from "viem"
import { rotatingAccountAbi } from "./abi.ts"
import { ACTION_TYPE, commitOf, digestOf, encodeAction, newSalt, signDigest, type Action } from "./action.ts"
import { deriveKey, ZERO_ACCOUNT } from "./keys.ts"
import type { Store } from "./store.ts"

/** Gas limit for `reveal`; the contract requires 3400000 gas left at its start. */
export const REVEAL_GAS = 3_500_000n

export type Outcome = "executed" | "pending" | "refused" | "failed" | "superseded" | "removed"
export type Receipt = {
  index: bigint, commitTx: Hex, revealTx: Hex, outcome: Outcome,
  reason?: string, pendingId?: bigint, received?: bigint,
}
export type SubmitEvent = { state: "signed" | "committed" | "revealing" | "done", c: Hex, readyAt?: bigint }

export class SeedMismatch extends Error { constructor() { super("seed_mismatch"); this.name = "SeedMismatch" } }
export class OutstandingAction extends Error { constructor() { super("outstanding_action"); this.name = "OutstandingAction" } }
export class KeyCompromised extends Error {
  constructor(readonly receipt: Receipt) { super("key_compromised"); this.name = "KeyCompromised" }
}
export class RevealStalled extends Error {
  constructor(readonly completion: Promise<Receipt>) { super("reveal_stalled"); this.name = "RevealStalled" }
}
export class SignerRemoved extends Error { constructor() { super("signer_removed"); this.name = "SignerRemoved" } }

type Options = {
  store: Store, publicClient: PublicClient, walletClient: WalletClient, account: Address,
  signerId: number, seedName?: string, onEvent?: (e: SubmitEvent) => void,
}
type RecordedAction = {
  chainId: number, account: Address, signerId: number, index: string, fromBlock: string, wait: string,
  actionType: number, actionData: Hex, salt: Hex, signature: Hex, nextKey: Address, c: Hex,
  phase: "signed" | "committed" | "revealing", commitTx?: Hex, exposedAt?: number,
  lastReveal?: { payer: Address, nonce: number, hash: Hex },
}
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
const decode = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes))
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const busy = new Set<string>()
const trace: (...a: unknown[]) => void = (globalThis as any).process?.env?.RKW_TRACE
  ? (...a) => console.error(`[rkw ${new Date().toISOString().slice(11, 23)}]`, ...a)
  : () => {}

export function createSigner(p: Options): {
  submit(action: Action): Promise<Receipt>, resume(): Promise<Receipt | null>, address(): Promise<Address>,
} {
  const { publicClient: rpc, walletClient: wallet, store, account, signerId } = p
  const contract = { address: account, abi: rotatingAccountAbi }
  const signer = () => rpc.readContract({ ...contract, functionName: "signers", args: [signerId] })
  const save = (r: RecordedAction) => store.set("outstanding", encode(r))
  const notify = (r: RecordedAction, state: SubmitEvent["state"], readyAt?: bigint) =>
    p.onEvent?.({ state, c: r.c, readyAt })
  // The relay requires the payer to cover gas limit times the offered price, so offer exactly the network price.
  const fees = async () => ({ maxFeePerGas: await rpc.getGasPrice(), maxPriorityFeePerGas: 0n })
  const scope = (chainId: number) => `rkw/${chainId}/${account.toLowerCase()}/${signerId}`
  let verifiedChain: number | undefined
  let running: Promise<Receipt | null> | undefined

  async function checkDigest(chainId: number) {
    if (verifiedChain === chainId) return
    const dummy = { signerId: 0, index: 0n, nextKey: zeroAddress, salt: zeroHash,
      ...encodeAction({ type: "transfer", token: zeroAddress, to: zeroAddress, amount: 0n }) }
    const remote = await rpc.readContract({ ...contract, functionName: "digestOf",
      args: [dummy.signerId, dummy.index, dummy.nextKey, dummy.actionType, dummy.salt, dummy.actionData] })
    if (digestOf({ ...dummy, chainId, account }) !== remote) throw new Error("Contract digest mismatch")
    verifiedChain = chainId
  }

  async function checkHalt(chainId: number) {
    const bytes = await store.get(scope(chainId) + "/compromised")
    if (!bytes) return
    const { index, commitTx, revealTx } = decode(bytes)
    throw new KeyCompromised({ index: BigInt(index), commitTx, revealTx, outcome: "superseded" })
  }

  async function current(chainId: number) {
    const [onChain, index, active] = await signer()
    if (!active) throw new SignerRemoved()
    const seed = await store.get(p.seedName ?? "seed")
    if (!seed || seed.length !== 32) throw new SeedMismatch()
    const domainAccount = signerId === 0 && index === 0n ? ZERO_ACCOUNT : account
    const key = deriveKey(seed, chainId, domainAccount, signerId, index)
    if (!isAddressEqual(key.address, onChain)) throw new SeedMismatch()
    return { key, seed, index }
  }

  async function record(action: Action, chainId: number): Promise<RecordedAction> {
    const [fromBlock, wait] = await Promise.all([
      rpc.getBlockNumber({ cacheTime: 0 }), rpc.readContract({ ...contract, functionName: "wait" }),
    ])
    const { key, seed, index } = await current(chainId)
    const nextKey = deriveKey(seed, chainId, account, signerId, index + 1n).address
    if (isAddressEqual(nextKey, zeroAddress) || isAddressEqual(nextKey, key.address)) throw new SeedMismatch()
    const payload = { ...encodeAction(action), nextKey, salt: newSalt(), signerId, chainId, account }
    const digest = digestOf({ ...payload, index })
    const signature = signDigest(digest, key.privateKey)
    const r: RecordedAction = { ...payload, index: String(index), fromBlock: String(fromBlock),
      wait: String(wait), signature, c: commitOf(digest, signature), phase: "signed" }
    await save(r)
    notify(r, "signed")
    return r
  }

  async function* blockRanges(r: RecordedAction) {
    const latest = await rpc.getBlockNumber({ cacheTime: 0 })
    for (let fromBlock = BigInt(r.fromBlock); fromBlock <= latest; fromBlock += 100n) {
      yield { fromBlock, toBlock: fromBlock + 99n < latest ? fromBlock + 99n : latest }
    }
  }

  async function retirement(r: RecordedAction, index: bigint) {
    for await (const range of blockRanges(r)) {
      // No topic filter: the Hedera relay returns nothing for a topic of all zeros, which is the owner's signer id.
      const logs = await rpc.getContractEvents({ ...contract, ...range, eventName: "KeyRetired", strict: true })
      const match = logs.find(log => log.args.signerId === signerId && log.args.index === index)
      if (match) return match
    }
    throw new BaseError("Retirement log unavailable for advanced signer index")
  }

  async function ending(r: RecordedAction): Promise<Receipt | undefined> {
    const [, chainIndex, active] = await signer()
    const index = BigInt(r.index)
    const base = { index, commitTx: r.commitTx ?? zeroHash }
    if (chainIndex <= index) return active ? undefined : { ...base, revealTx: r.lastReveal?.hash ?? zeroHash, outcome: "removed" }
    const retired = await retirement(r, index)
    const revealTx = retired.transactionHash
    if (!isAddressEqual(retired.args.nextKey, r.nextKey)) return { ...base, revealTx, outcome: "superseded" }
    const receipt = await rpc.getTransactionReceipt({ hash: revealTx })
    const events = parseEventLogs({ abi: rotatingAccountAbi, logs: receipt.logs.filter(log => isAddressEqual(log.address, account)) })
    const position = events.findIndex(e => e.eventName === "KeyRetired" && e.args.signerId === signerId && e.args.index === index)
    if (position >= 0) {
      for (const e of events.slice(position + 1)) {
        if (e.eventName === "KeyRetired") break
        if (!("index" in e.args) || e.args.index !== index || e.args.signerId !== signerId) continue
        switch (e.eventName) {
          case "ApprovalNeeded": return { ...base, revealTx, outcome: "pending", pendingId: e.args.pendingId }
          case "ActionFailed": return { ...base, revealTx, outcome: "failed", reason: e.args.reason }
          case "ActionRefused": return { ...base, revealTx, outcome: "refused", reason: e.args.reason }
          case "ActionExecuted": {
            const swap = e.args.actionType === ACTION_TYPE.swap || e.args.actionType === ACTION_TYPE.approve
            const received = swap ? decodeAbiParameters([{ type: "uint256" }], e.args.result)[0] : undefined
            return { ...base, revealTx, outcome: "executed", received }
          }
        }
      }
    }
    throw new Error("Winning receipt is missing the retirement or outcome")
  }

  async function drive(r: RecordedAction, fresh: boolean, arm: (deadline: number) => void): Promise<Receipt> {
    const payer = wallet.account
    if (!payer) throw new Error("Wallet requires a fee payer")
    const wait = BigInt(r.wait)
    const deadline = () => r.exposedAt! + Number(wait - 2n) * 1000
    let alarmArmed = false
    function armOnce() {
      if (alarmArmed || r.exposedAt === undefined) return
      arm(deadline())
      alarmArmed = true
    }
    const reveal = { ...contract, functionName: "reveal", gas: REVEAL_GAS, account: payer,
      args: [signerId, BigInt(r.index), r.nextKey, r.actionType, r.actionData, r.salt, r.signature] } as const
    let readyAt: bigint | undefined
    let nextCommit = 0
    let nextReveal = 0
    let skipped = false
    trace("drive start", { index: r.index, phase: r.phase, fresh, commitTx: r.commitTx, fromBlock: r.fromBlock })
    for (;;) {
      try {
        const t0 = Date.now()
        const result = await ending(r)
        trace("ending", result?.outcome ?? "none", Date.now() - t0, "ms")
        if (result) {
          if (result.outcome === "superseded") {
            await store.set(scope(r.chainId) + "/compromised", encode({ ...result, index: r.index }))
          }
          await store.delete("outstanding")
          trace("done", result.outcome)
          notify(r, "done")
          if (result.outcome === "superseded") throw new KeyCompromised(result)
          return result
        }
        armOnce()
        if (readyAt === undefined) {
          const time = fresh ? 0n : await rpc.readContract({ ...contract, functionName: "commits", args: [r.c] })
          fresh = false
          trace("commits(c)", time, "commitTx", r.commitTx)
          if (time !== 0n && r.commitTx) {
            readyAt = time + wait
            if (r.phase === "signed") {
              r.phase = "committed"
              await save(r)
            }
            notify(r, "committed", readyAt)
          } else if (time !== 0n) {
            // Recover the hash if the process stopped between broadcast and persistence.
            for await (const range of blockRanges(r)) {
              const logs = await rpc.getContractEvents({ ...contract, ...range, eventName: "Committed", strict: true })
              const found = logs.find(log => log.args.c === r.c)
              if (found) {
                r.commitTx = found.transactionHash
                await save(r)
                break
              }
            }
          } else if (Date.now() >= nextCommit) {
            nextCommit = Date.now() + 3000
            r.commitTx = await wallet.writeContract({ ...contract, functionName: "commit", args: [r.c],
              gas: 150_000n, chain: wallet.chain, account: payer, ...(await fees()) })
            trace("commit sent", r.commitTx)
            await save(r)
          }
        }
        if (readyAt !== undefined && Date.now() >= nextReveal && (await rpc.getBlock().then(b => (trace("block", b.number, b.timestamp, "readyAt", readyAt), b))).timestamp >= readyAt) {
          const pendingNonce = await rpc.getTransactionCount({ address: payer.address, blockTag: "pending" })
          const ahead = r.lastReveal !== undefined && isAddressEqual(r.lastReveal.payer, payer.address)
            && r.lastReveal.nonce >= pendingNonce
          // A reveal that was accepted but never used its nonce leaves every later nonce too high,
          // so every second attempt trusts the nonce the chain reports.
          const nonce = ahead && !skipped ? r.lastReveal!.nonce + 1 : pendingNonce
          skipped = ahead && !skipped
          if (r.exposedAt === undefined) {
            r.exposedAt = Date.now()
            r.phase = "revealing"
            await save(r)
            armOnce()
          }
          nextReveal = Date.now() + 3000
          await rpc.simulateContract(reveal)
          const hash = await wallet.writeContract({ ...reveal, chain: wallet.chain, nonce, ...(await fees()) })
          r.lastReveal = { payer: payer.address, nonce, hash }
          trace("reveal sent", { nonce, pendingNonce, ahead, hash })
          await save(r)
          notify(r, "revealing", readyAt)
        }
      } catch (error) {
        // Reconsult chain state after an ambiguous broadcast or a competing reveal.
        trace("caught", (error as Error).name, (error as BaseError).shortMessage ?? (error as Error).message)
        if (!(error instanceof BaseError)) throw error
        armOnce()
      }
      await sleep(2000)
    }
  }

  function start(action?: Action): Promise<Receipt | null> {
    if (running) return action ? Promise.reject(new OutstandingAction()) : running
    let timer: ReturnType<typeof setTimeout> | undefined
    let alarm!: (error: RevealStalled) => void
    const stalled = new Promise<never>((_, reject) => { alarm = reject })
    const work = async (chainId: number): Promise<Receipt | null> => {
      const lock = scope(chainId)
      trace("work", action ? "submit" : "resume", "busy", busy.has(lock), "running", running !== completion)
      if (busy.has(lock)) throw new OutstandingAction()
      busy.add(lock)
      try {
        const bytes = await store.get("outstanding")
        if (action && bytes) throw new OutstandingAction()
        if (!bytes) await checkHalt(chainId)
        if (!bytes && !action) return null
        if (!wallet.account) throw new Error("Wallet requires a fee payer")
        await checkDigest(chainId)
        const r: RecordedAction = bytes ? decode(bytes) : await record(action!, chainId)
        if (r.chainId !== chainId || r.signerId !== signerId || !isAddressEqual(r.account, account)) {
          throw new OutstandingAction()
        }
        if (bytes && commitOf(digestOf({ ...r, index: BigInt(r.index) }), r.signature) !== r.c) {
          throw new Error("Outstanding action does not match its commitment")
        }
        return await drive(r, !bytes, deadline => {
          // The alarm releases the caller while the same worker retains the signing lock.
          trace("arm", deadline - Date.now(), "ms")
          timer = setTimeout(() => alarm(new RevealStalled(completion as Promise<Receipt>)), Math.max(0, deadline - Date.now()))
        })
      } finally {
        busy.delete(lock)
      }
    }
    const completion: Promise<Receipt | null> = rpc.getChainId().then(async chainId => {
      const locks = globalThis.navigator?.locks
      if (!locks) return work(chainId)
      return locks.request(scope(chainId), { ifAvailable: true }, lock => {
        if (!lock) throw new OutstandingAction()
        return work(chainId)
      })
    }).finally(() => {
      trace("completion settled")
      clearTimeout(timer)
      running = undefined
    })
    running = completion
    return Promise.race([completion, stalled])
  }

  return {
    submit: action => start(action) as Promise<Receipt>,
    resume: () => start(),
    async address() {
      const chainId = await rpc.getChainId()
      await checkHalt(chainId)
      return (await current(chainId)).key.address
    },
  }
}
