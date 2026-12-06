import Anthropic from "@anthropic-ai/sdk";
import { getAddress, isAddress, type Address } from "viem";

export const DEFAULT_MODEL = "claude-sonnet-5-5";

export type Decision =
  | { kind: "swap"; tokenIn: Address; tokenOut: Address; amountIn: bigint; why: string }
  | { kind: "hold"; why: string };

export class DecideError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecideError";
  }
}

/** What the tick asks for a decision; `Decider` is the production one. */
export type DecisionSource = { decide(readings: unknown): Promise<Decision> };

export type TokenChoice = { symbol: string; address: Address; decimals: number };

function tools(tokens: TokenChoice[]): Anthropic.Tool[] {
  const addresses = tokens.map((t) => t.address);
  const list = tokens.map((t) => `${t.symbol} ${t.address} (${t.decimals} decimals)`).join(", ");
  return [
    {
      name: "swap",
      description:
        "Swap tokenIn for tokenOut through the pool. amountIn is an integer in base units of tokenIn, " +
        `written as a decimal string. Tokens: ${list}. HBAR amounts are in tinybars.`,
      strict: true,
      input_schema: {
        type: "object",
        properties: {
          tokenIn: { type: "string", enum: addresses, description: "Address of the token to sell." },
          tokenOut: { type: "string", enum: addresses, description: "Address of the token to buy." },
          amountIn: { type: "string", description: "Integer amount of tokenIn in base units, digits only." },
          why: { type: "string", description: "One or two sentences on why, at most 400 characters." },
        },
        required: ["tokenIn", "tokenOut", "amountIn", "why"],
        additionalProperties: false,
      },
    },
    {
      name: "hold",
      description: "Make no trade this tick.",
      strict: true,
      input_schema: {
        type: "object",
        properties: {
          why: { type: "string", description: "One or two sentences on why, at most 400 characters." },
        },
        required: ["why"],
        additionalProperties: false,
      },
    },
  ];
}

export class Decider {
  private readonly client: Anthropic;

  constructor(
    private readonly strategy: string,
    private readonly tokens: TokenChoice[],
    private readonly model: string = DEFAULT_MODEL,
    apiKey?: string,
  ) {
    this.client = apiKey ? new Anthropic({ apiKey }) : new Anthropic();
  }

  /** One model call. The readings go in as JSON; the answer is a swap or a hold. */
  async decide(readings: unknown): Promise<Decision> {
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: 16000,
      system: this.strategy,
      tools: tools(this.tokens),
      tool_choice: { type: "auto", disable_parallel_tool_use: true },
      messages: [{ role: "user", content: JSON.stringify(readings, bigintReplacer, 2) }],
    });

    const call = response.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (!call) {
      const text = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join(" ")
        .trim();
      return { kind: "hold", why: `no tool call (stop ${response.stop_reason})${text ? ": " + text : ""}` };
    }

    // A call cut off by max_tokens or a refusal may carry incomplete input.
    if (response.stop_reason !== "tool_use") return { kind: "hold", why: `tool call ended with stop ${response.stop_reason}` };
    const input = call.input as Record<string, unknown>;
    if (call.name === "hold") return { kind: "hold", why: String(input.why ?? "") };
    if (call.name !== "swap") throw new DecideError(`unknown tool ${call.name}`);

    const { tokenIn, tokenOut, amountIn, why } = input;
    if (typeof tokenIn !== "string" || !isAddress(tokenIn)) throw new DecideError(`bad tokenIn ${String(tokenIn)}`);
    if (typeof tokenOut !== "string" || !isAddress(tokenOut)) throw new DecideError(`bad tokenOut ${String(tokenOut)}`);
    if (typeof amountIn !== "string" || !/^[0-9]+$/.test(amountIn)) {
      throw new DecideError(`amountIn is not a base unit integer: ${String(amountIn)}`);
    }
    const amount = BigInt(amountIn);
    if (amount === 0n) throw new DecideError("amountIn is zero");
    if (getAddress(tokenIn) === getAddress(tokenOut)) throw new DecideError("tokenIn equals tokenOut");
    return { kind: "swap", tokenIn: getAddress(tokenIn), tokenOut: getAddress(tokenOut), amountIn: amount, why: String(why ?? "") };
  }
}

export function bigintReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}
