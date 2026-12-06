import {
  AbiEventSignatureNotFoundError, decodeEventLog, isAddressEqual,
  type Address, type Hex, type PublicClient,
} from "viem"
import { erc20Abi, rotatingAccountAbi, routerAbi } from "./abi.ts"
import { ACTION_TYPE, decodeAction, type Action, type Rule } from "./action.ts"
import { HBAR, hederaTestnet, weiToTinybar } from "./networks.ts"

export type SignerState = {
  id: number, key: Address, index: bigint, active: boolean,
  rules?: [Rule, Rule], spent?: { token: Address, amount: bigint, windowStart: bigint }[],
}
export type PendingSwap = {
  pendingId: bigint, signerId: number, createdAt: bigint, expiresAt: bigint, action: Action,
}
export type AccountState = {
  account: Address, wait: bigint, retired: bigint, balances: { token: Address, amount: bigint }[],
  owner: SignerState, agents: SignerState[], pending: PendingSwap[],
}

const PENDING_SCAN = 12n

export async function readAccount(publicClient: PublicClient, account: Address, tokens: Address[]): Promise<AccountState> {
  const blockNumber = await publicClient.getBlockNumber({ cacheTime: 0 })
  const contract = { address: account, abi: rotatingAccountAbi, blockNumber }
  async function signer(id: number): Promise<SignerState> {
    const [key, index, active] = await publicClient.readContract({ ...contract, functionName: "signers", args: [id] })
    const state = { id, key, index, active }
    if (id === 0) return state
    const [a, b] = await publicClient.readContract({ ...contract, functionName: "policyOf", args: [id] })
    const spent = await Promise.all([a, b].map(async ({ token }) => {
      const [amount, windowStart] = await publicClient.readContract({ ...contract, functionName: "spentOf", args: [id, token] })
      return { token, amount, windowStart }
    }))
    return { ...state, rules: [a, b], spent }
  }
  const assets = [HBAR, ...tokens].filter((t, i, all) => all.findIndex(other => isAddressEqual(t, other)) === i)
  const [wait, retired, ids, nextId, owner, balances] = await Promise.all([
    publicClient.readContract({ ...contract, functionName: "wait" }),
    publicClient.readContract({ ...contract, functionName: "retired" }),
    publicClient.readContract({ ...contract, functionName: "agentIds" }),
    publicClient.readContract({ ...contract, functionName: "nextPendingId" }),
    signer(0),
    Promise.all(assets.map(async token => ({
      token,
      amount: isAddressEqual(token, HBAR)
        ? weiToTinybar(await publicClient.getBalance({ address: account, blockNumber }))
        : await publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [account], blockNumber }),
    }))),
  ])
  const agents = await Promise.all(ids.map(signer))
  const pending: PendingSwap[] = []
  // Only the newest requests are read: each one costs a relay call, and a request expires after one hour.
  const first = nextId > PENDING_SCAN ? nextId - PENDING_SCAN : 1n
  for (let pendingId = first; pendingId < nextId; pendingId++) {
    const [signerId, createdAt, data] = await publicClient.readContract({ ...contract, functionName: "pending", args: [pendingId] })
    if (createdAt !== 0n) pending.push({
      pendingId, signerId, createdAt, expiresAt: createdAt + 3600n, action: decodeAction(ACTION_TYPE.swap, data),
    })
  }
  return { account, wait, retired, balances, owner, agents, pending }
}

export async function quote(publicClient: PublicClient, tokenIn: Address, tokenOut: Address, amountIn: bigint): Promise<bigint> {
  const path = [tokenIn, tokenOut].map(token => isAddressEqual(token, HBAR) ? hederaTestnet.whbar : token)
  const amounts = await publicClient.readContract({
    address: hederaTestnet.router, abi: routerAbi, functionName: "getAmountsOut", args: [amountIn, path],
  })
  return amounts[1]
}

export type HistoryItem = {
  tx: Hex, time: bigint, signerId: number, index: bigint, retiredKey: Address, nextKey: Address,
  kind: "executed" | "refused" | "failed" | "pending", actionType: number, actionData: Hex,
  reason?: string, result?: Hex, pendingId?: bigint,
}

type MirrorLog = {
  address: Address, transaction_hash: Hex, timestamp: string, index: number, data: Hex, topics: [Hex, ...Hex[]],
}

export async function readHistory(mirrorUrl: string, account: Address): Promise<HistoryItem[]> {
  let url: URL | null = new URL(`/api/v1/contracts/${account}/results/logs?order=desc&limit=100`, mirrorUrl)
  const items: HistoryItem[] = []
  const outcomes = new Map<string, Pick<HistoryItem, "kind" | "actionType" | "actionData" | "reason" | "result" | "pendingId">>()
  while (url) {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Mirror history request failed with HTTP ${response.status}`)
    const page: { logs: MirrorLog[], links: { next: string | null } } = await response.json()
    for (const log of page.logs) {
      if (!isAddressEqual(log.address, account) || !log.topics.length) continue
      let event
      try {
        event = decodeEventLog({ abi: rotatingAccountAbi, data: log.data, topics: log.topics })
      } catch (error) {
        if (error instanceof AbiEventSignatureNotFoundError) continue
        throw error
      }
      if (!("index" in event.args)) continue
      const key = `${log.transaction_hash}/${event.args.signerId}/${event.args.index}`
      switch (event.eventName) {
        case "ActionExecuted":
          outcomes.set(key, { kind: "executed", ...event.args })
          break
        case "ActionFailed":
        case "ActionRefused":
          outcomes.set(key, { kind: event.eventName === "ActionFailed" ? "failed" : "refused", ...event.args })
          break
        case "ApprovalNeeded":
          outcomes.set(key, { kind: "pending", actionType: ACTION_TYPE.swap, actionData: event.args.actionData, pendingId: event.args.pendingId })
          break
        case "KeyRetired": {
          const outcome = outcomes.get(key)
          if (!outcome) throw new Error("Mirror retirement is missing its outcome")
          items.push({ ...event.args, ...outcome, tx: log.transaction_hash, time: BigInt(log.timestamp.split(".")[0]) })
          outcomes.delete(key)
        }
      }
    }
    url = page.links.next ? new URL(page.links.next, url) : null
  }
  if (outcomes.size) throw new Error("Mirror outcome is missing its retirement")
  return items
}
