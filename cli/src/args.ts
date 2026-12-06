import type { Action, Rule } from "@rkw/core"
import { getAddress, isAddress, type Address } from "viem"

export const usage = `Usage: bun run cli/src/index.ts <command>
  fee-wallet [--wait]              Create the fee wallet if needed, print its address and balance
  deploy
  fund <tinybars>                  Send HBAR from the fee payer to ACCOUNT
  status                           Balances, signers and pending swaps (pendingId for owner approve)
  topic create
  owner send <token> <to> <amount>
  owner swap <tokenIn> <tokenOut> <amountIn> <minAmountOut>
  owner associate <token>
  owner add-agent <id> <firstKey> <tokenA> <perActionA> <perDayA> <tokenB> <perActionB> <perDayB>
  owner remove-agent <id>
  owner approve <pendingId>
  owner resume                     Finish an owner action that was recorded but not completed
  attack replay                    Resend the newest landed reveal from the fee payer; expect BadIndex

Use EVM addresses for tokens, including the zero address for HBAR.
Amounts are unsigned decimal base units (tinybars for HBAR).
Deploy requires a fresh SEED_PATH.`

export class CliError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = new.target.name
  }
}
export class UsageError extends CliError {}
export class ConfigurationError extends CliError {}
export class VerificationError extends CliError {}
export class FeePayerError extends ConfigurationError {}

export const feeWalletCommand = "bun run cli/src/index.ts fee-wallet"

export function address(value: string, label: string): Address {
  if (!isAddress(value)) throw new UsageError(`${label} must be an EVM address`)
  return getAddress(value)
}

function uint(value: string, label: string, bits = 256): bigint {
  if (!/^\d+$/.test(value)) throw new UsageError(`${label} must be an unsigned decimal integer`)
  const n = BigInt(value)
  if (n >= 1n << BigInt(bits)) throw new UsageError(`${label} exceeds uint${bits}`)
  return n
}

function agentId(value: string): number {
  const id = uint(value, "id", 32)
  if (id === 0n) throw new UsageError("Agent id 0 is reserved for the owner")
  return Number(id)
}

function rule(token: string, perAction: string, perDay: string): Rule {
  return { token: address(token, "rule token"), perAction: uint(perAction, "perAction"), perDay: uint(perDay, "perDay") }
}

function owner(name: string, args: string[]): Action {
  const count = (expected: number) => {
    if (args.length !== expected) throw new UsageError(`owner ${name} requires ${expected} arguments`)
  }
  switch (name) {
    case "send":
      count(3)
      return { type: "transfer", token: address(args[0], "token"), to: address(args[1], "to"), amount: uint(args[2], "amount") }
    case "swap":
      count(4)
      return { type: "swap", tokenIn: address(args[0], "tokenIn"), tokenOut: address(args[1], "tokenOut"),
        amountIn: uint(args[2], "amountIn"), minAmountOut: uint(args[3], "minAmountOut") }
    case "associate":
      count(1)
      return { type: "associate", token: address(args[0], "token") }
    case "add-agent":
      count(8)
      return { type: "addAgent", id: agentId(args[0]), firstKey: address(args[1], "firstKey"),
        a: rule(args[2], args[3], args[4]), b: rule(args[5], args[6], args[7]) }
    case "remove-agent":
      count(1)
      return { type: "removeAgent", id: agentId(args[0]) }
    case "approve":
      count(1)
      return { type: "approve", pendingId: uint(args[0], "pendingId", 64) }
    default:
      throw new UsageError("Expected an owner action")
  }
}

type Command = { name: "help" | "deploy" | "status" | "topic" | "replay" } | { name: "owner", action: Action | "resume" }
  | { name: "fund", tinybars: bigint } | { name: "fee-wallet", wait: boolean }

export function parse(args: string[]): Command {
  const [name, sub, ...rest] = args
  if (name === "fee-wallet" && (args.length === 1 || (args.length === 2 && sub === "--wait"))) {
    return { name, wait: args.length === 2 }
  }
  if (args.length === 1) {
    if (name === "--help" || name === "-h" || name === "help") return { name: "help" }
    if (name === "deploy" || name === "status") return { name }
  }
  if (args.length === 2 && name === "fund") {
    const tinybars = uint(sub, "tinybars", 64)
    if (tinybars === 0n) throw new UsageError("tinybars must be above zero")
    return { name, tinybars }
  }
  if (args.length === 2 && name === "topic" && sub === "create") return { name: "topic" }
  if (args.length === 2 && name === "attack" && sub === "replay") return { name: "replay" }
  if (name === "owner") return { name, action: sub === "resume" && rest.length === 0 ? "resume" : owner(sub, rest) }
  throw new UsageError("Expected a command with the arguments shown below")
}
