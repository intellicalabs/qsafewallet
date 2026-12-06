/**
 * Shared ENSv2 Sepolia constants and helpers for register-name.ts, set-resolver.ts and check-name.ts.
 *
 * Addresses come from the ENS deployments page, section "Sepolia (ENSv2)":
 * https://docs.ens.domains/learn/deployments
 * ABIs come from the deployment records in ensdomains/contracts-v2 at commit
 * 241fa261ebece028d908610f7c1a306efa947a89, contracts/deployments/sepolia/*.json.
 * The registry address is not hard coded: it is read from ETH_REGISTRY() on the registrar.
 */
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  decodeErrorResult,
  encodeErrorResult,
  hexToBytes,
  getAddress,
  http,
  isAddress,
  isHex,
  keccak256,
  parseAbi,
  toHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { normalize } from "viem/ens";

export const DEFAULT_SEPOLIA_RPC = "https://ethereum-sepolia-rpc.publicnode.com";

/** ENSv2 ETHRegistrar on Sepolia: commit and register for new .eth names. */
export const ETH_REGISTRAR: Address = "0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3";
/** MockUSDC on Sepolia: the registration fee token. Its mint has no access control. */
export const MOCK_USDC: Address = "0x240b0316df57887dbbe58b586508b19e633a14aa";

/** ERC-165 interface id of IExtendedResolver, resolve(bytes,bytes) (ENSIP-10). */
export const EXTENDED_RESOLVER_ID: Hex = "0x9061b923";
/** RegistryRolesLib.ROLE_SET_RESOLVER in contracts-v2. */
export const ROLE_SET_RESOLVER = 1n << 24n;
/** Storage slot of ETHRegistrar.commitmentAt, from the deployment record's storageLayout. */
export const COMMITMENT_AT_SLOT = 2n;
/** Storage slots of MockUSDC _balances and _allowances, from the deployment record's storageLayout. */
export const USDC_BALANCES_SLOT = 0n;
export const USDC_ALLOWANCES_SLOT = 1n;

export const registrarAbi = parseAbi([
  "function ETH_REGISTRY() view returns (address)",
  "function BENEFICIARY() view returns (address)",
  "function MIN_COMMITMENT_AGE() view returns (uint64)",
  "function MAX_COMMITMENT_AGE() view returns (uint64)",
  "function MIN_REGISTER_DURATION() view returns (uint64)",
  "function rentPriceOracle() view returns (address)",
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function commitmentAt(bytes32 commitment) view returns (uint64)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)",
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)",
  "error CommitmentTooNew(bytes32 commitment, uint64 validFrom, uint64 blockTimestamp)",
  "error CommitmentTooOld(bytes32 commitment, uint64 validTo, uint64 blockTimestamp)",
  "error DurationTooShort(uint64 duration, uint64 minDuration)",
  "error InvalidOwner()",
  "error NameNotAvailable(string label)",
  "error UnexpiredCommitmentExists(bytes32 commitment)",
  "error SafeERC20FailedOperation(address token)",
]);

export const oracleAbi = parseAbi(["function isPaymentToken(address paymentToken) view returns (bool)"]);

export const registryAbi = parseAbi([
  "struct State { uint8 status; uint64 expiry; address latestOwner; uint256 tokenId; uint256 resource; }",
  "function getState(uint256 anyId) view returns (State state)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function getResolver(string label) view returns (address)",
  "function getSubregistry(string label) view returns (address)",
  "function hasRoles(uint256 anyId, uint256 roleBitmap, address account) view returns (bool)",
  "function setResolver(uint256 anyId, address resolver)",
  "error EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account)",
]);

export const erc20Abi = parseAbi([
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 value) returns (bool)",
  "function mint(address to, uint256 amount)",
]);

export const erc165Abi = parseAbi(["function supportsInterface(bytes4 interfaceId) view returns (bool)"]);

/** PermissionedRegistry Status enum: AVAILABLE, RESERVED, REGISTERED. */
export const STATUS = ["AVAILABLE", "RESERVED", "REGISTERED"] as const;

export function env(name: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v === "" ? undefined : v;
}

export function requireEnv(name: string): string {
  const v = env(name);
  if (v === undefined) throw new Error(`missing env ${name}`);
  return v;
}

export function deployerFromEnv(): PrivateKeyAccount | undefined {
  const v = env("SEPOLIA_DEPLOYER_KEY");
  if (v === undefined) return undefined;
  if (!isHex(v, { strict: true }) || v.length !== 66) throw new Error("env SEPOLIA_DEPLOYER_KEY must be a 32 byte hex key");
  return privateKeyToAccount(v);
}

export function resolverFromEnv(required: boolean): Address | undefined {
  const v = required ? requireEnv("RESOLVER_ADDRESS") : env("RESOLVER_ADDRESS");
  if (v === undefined) return undefined;
  if (!isAddress(v, { strict: false })) throw new Error("env RESOLVER_ADDRESS is not an address");
  return getAddress(v);
}

/** Normalizes ENS_NAME and splits it into labels. */
export function nameFromEnv(): { name: string; labels: string[] } {
  const name = normalize(requireEnv("ENS_NAME"));
  return { name, labels: name.split(".") };
}

/** Returns the single label of a second level .eth name, or throws. */
export function secondLevelLabel(labels: string[]): string {
  if (labels.length !== 2 || labels[1] !== "eth") throw new Error(`ENS_NAME must be <label>.eth, got ${labels.join(".")}`);
  return labels[0]!;
}

/** LibLabel.id: the label id the PermissionedRegistry keys entries by. */
export function labelId(label: string): bigint {
  return BigInt(keccak256(toHex(label)));
}

export async function sepoliaClient(): Promise<PublicClient> {
  const rpcUrl = env("SEPOLIA_RPC_URL") ?? DEFAULT_SEPOLIA_RPC;
  const client = createPublicClient({ chain: sepolia, transport: http(rpcUrl) }) as PublicClient;
  const chainId = await client.getChainId();
  if (chainId !== sepolia.id) throw new Error(`SEPOLIA_RPC_URL serves chain ${chainId}, expected ${sepolia.id}`);
  return client;
}

/** Checks that an address holds code, so a typo or an undeployed contract fails early. */
export async function requireCode(client: PublicClient, address: Address, what: string): Promise<void> {
  const code = await client.getCode({ address });
  if (code === undefined || code === "0x") throw new Error(`${what} ${address} has no code on Sepolia`);
}

/** Checks the resolver has code and advertises IExtendedResolver, which subname fallback needs. */
export async function checkResolver(client: PublicClient, resolver: Address): Promise<void> {
  await requireCode(client, resolver, "resolver");
  const ok = await client
    .readContract({ address: resolver, abi: erc165Abi, functionName: "supportsInterface", args: [EXTENDED_RESOLVER_ID] })
    .catch(() => false);
  if (!ok) throw new Error(`resolver ${resolver} does not report IExtendedResolver (${EXTENDED_RESOLVER_ID})`);
}

/** Errors the Universal Resolver, the registrar and the registry can revert with, for decoding. */
const knownErrors = parseAbi([
  "error HttpError(uint16 status, string message)",
  "error ResolverError(bytes errorData)",
  "error ResolverNotContract(bytes name, address resolver)",
  "error ResolverNotFound(bytes name)",
  "error UnsupportedResolverProfile(bytes4 selector)",
  "error ReverseAddressMismatch(string primary, bytes primaryAddress)",
  "error EmptyAddress()",
  "error InvalidBatchGatewayResponse()",
  "error Error(string message)",
]);

function describeRevert(data: Hex): string {
  const all = [...knownErrors, ...registrarAbi, ...registryAbi];
  try {
    const d = decodeErrorResult({ abi: all, data });
    const args = (d.args ?? []) as readonly unknown[];
    if (d.errorName === "ResolverError" && typeof args[0] === "string") return `ResolverError(${describeRevert(args[0] as Hex)})`;
    if (d.errorName === "ResolverNotFound" || d.errorName === "ResolverNotContract") {
      const [name, ...rest] = args;
      return `${d.errorName}(${[bytesToPacket(name as Hex), ...rest.map(String)].join(", ")})`;
    }
    return `${d.errorName}(${args.map((a) => (typeof a === "string" ? JSON.stringify(a) : String(a))).join(", ")})`;
  } catch {
    return `revert data ${data}`;
  }
}

/** DNS wire format to a dotted name, for error messages. */
function bytesToPacket(dns: Hex): string {
  const b = hexToBytes(dns);
  const out: string[] = [];
  for (let i = 0; i < b.length && b[i]! > 0; i += b[i]! + 1) out.push(new TextDecoder().decode(b.slice(i + 1, i + 1 + b[i]!)));
  return out.join(".");
}

/** One line: viem's short message plus the decoded revert reason when there is one. */
export function explainError(e: unknown): string {
  if (!(e instanceof BaseError)) return e instanceof Error ? e.message.split("\n")[0]! : String(e);
  const reverted = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
  if (reverted?.raw !== undefined) return `${e.shortMessage} ${describeRevert(reverted.raw)}`;
  if (reverted?.data !== undefined) return `${e.shortMessage} ${describeRevert(encodeErrorResult({ abi: [...knownErrors, ...registrarAbi, ...registryAbi], errorName: reverted.data.errorName, args: reverted.data.args } as never))}`;
  const raw = e.walk((x) => typeof (x as { data?: unknown }).data === "string" && isHex((x as { data: string }).data)) as { data?: Hex } | null;
  if (raw?.data !== undefined && raw.data.length >= 10) return `${e.shortMessage} ${describeRevert(raw.data)}`;
  return e.shortMessage;
}
