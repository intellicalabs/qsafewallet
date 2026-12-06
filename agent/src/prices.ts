import { formatUnits, isAddressEqual, type Address, type PublicClient } from "viem";
import { HBAR, routerAbi } from "@rkw/core";

export const SAMPLE_LIMIT = 20;
export const HBAR_DECIMALS = 8;
export const USDC_DECIMALS = 6;
export const ORACLE_DECIMALS = 8;

const chainlinkAbi = [
  {
    type: "function",
    name: "latestRoundData",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
  },
] as const;

export class PriceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PriceError";
  }
}

/** One pool sample: USDC base units received for one HBAR, at `time` (unix seconds). */
export type PoolSample = { time: number; usdcPerHbar: bigint };

export type OracleReading = { answer: bigint; updatedAt: bigint };

/**
 * `oracle` is context only, so a failed read is carried as `null` with `oracleError` instead of stopping the tick.
 */
export type PriceReading = {
  pool: PoolSample;
  samples: PoolSample[];
  oracle: OracleReading | null;
  oracleError?: string;
};

/** Output of the pool for `amountIn` of `tokenIn`, in base units of `tokenOut`. */
export type Quoter = (tokenIn: Address, tokenOut: Address, amountIn: bigint) => Promise<bigint>;

export type OracleReader = () => Promise<OracleReading>;

/** Quotes through a Uniswap V2 style router; HBAR is routed as `whbar`. */
export function routerQuoter(publicClient: PublicClient, router: Address, whbar: Address): Quoter {
  return async (tokenIn, tokenOut, amountIn) => {
    const path = [tokenIn, tokenOut].map((t) => (isAddressEqual(t, HBAR) ? whbar : t));
    const amounts = await publicClient.readContract({
      address: router,
      abi: routerAbi,
      functionName: "getAmountsOut",
      args: [amountIn, path],
    });
    return amounts[1];
  };
}

/** Reads HBAR/USD from a Chainlink feed. */
export function chainlinkOracle(publicClient: PublicClient, feed: Address): OracleReader {
  return async () => {
    const [, answer, , updatedAt] = await publicClient.readContract({
      address: feed,
      abi: chainlinkAbi,
      functionName: "latestRoundData",
    });
    if (answer <= 0n) throw new PriceError(`oracle answer is not positive: ${answer}`);
    return { answer, updatedAt };
  };
}

export class PriceBook {
  private readonly samples: PoolSample[] = [];

  constructor(
    private readonly quote: Quoter,
    private readonly usdc: Address,
    private readonly readOracle: OracleReader,
  ) {}

  /** Takes one pool sample, keeps the last 20, and reads the oracle. Only a failed pool quote throws. */
  async read(): Promise<PriceReading> {
    const [usdcPerHbar, oracle] = await Promise.all([
      this.quote(HBAR, this.usdc, 10n ** BigInt(HBAR_DECIMALS)),
      this.readOracle().then(
        (reading): { reading: OracleReading | null; error?: string } => ({ reading }),
        (e: unknown) => ({ reading: null, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }),
      ),
    ]);
    if (usdcPerHbar <= 0n) throw new PriceError("pool quote for 1 HBAR is zero");
    const pool: PoolSample = { time: Math.floor(Date.now() / 1000), usdcPerHbar };
    this.samples.push(pool);
    if (this.samples.length > SAMPLE_LIMIT) this.samples.splice(0, this.samples.length - SAMPLE_LIMIT);
    return {
      pool,
      samples: [...this.samples],
      oracle: oracle.reading,
      ...(oracle.error !== undefined ? { oracleError: oracle.error } : {}),
    };
  }
}

/** Pool price as a decimal string of USDC per HBAR. */
export function poolPriceText(s: PoolSample): string {
  return formatUnits(s.usdcPerHbar, USDC_DECIMALS);
}

/** Oracle price as a decimal string of USD per HBAR, or `unavailable` when the read failed. */
export function oraclePriceText(o: OracleReading | null): string {
  return o === null ? "unavailable" : formatUnits(o.answer, ORACLE_DECIMALS);
}

/** Largest relative move across the samples, in basis points of the lowest sample. */
export function poolMoveBps(samples: PoolSample[]): number {
  if (samples.length < 2) return 0;
  let lo = samples[0].usdcPerHbar;
  let hi = lo;
  for (const s of samples) {
    if (s.usdcPerHbar < lo) lo = s.usdcPerHbar;
    if (s.usdcPerHbar > hi) hi = s.usdcPerHbar;
  }
  return Number(((hi - lo) * 10_000n) / lo);
}
