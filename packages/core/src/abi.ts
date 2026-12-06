import { parseAbi } from "viem"

export const rotatingAccountAbi = parseAbi([
  "struct Rule { address token; uint256 perAction; uint256 perDay; }",
  "error GasTooLow()",
  "error DataTooLong()",
  "error Reentered()",
  "error CommitMissing()",
  "error CommitTooYoung(uint64 readyAt)",
  "error BadIndex()",
  "error BadNextKey()",
  "error BadSigner()",
  "error OnlySelf()",
  "error InsufficientFunds()",
  "event Committed(bytes32 indexed c, uint64 time)",
  "event KeyRetired(uint32 indexed signerId, uint64 index, address retiredKey, address nextKey)",
  "event ActionExecuted(uint32 indexed signerId, uint64 index, uint8 actionType, bytes actionData, bytes result)",
  "event ActionRefused(uint32 indexed signerId, uint64 index, uint8 actionType, bytes actionData, string reason)",
  "event ActionFailed(uint32 indexed signerId, uint64 index, uint8 actionType, bytes actionData, string reason)",
  "event ApprovalNeeded(uint64 indexed pendingId, uint32 indexed signerId, uint64 index, bytes actionData, uint64 expiresAt)",
  "event AgentAdded(uint32 indexed id, address firstKey)",
  "event AgentRemoved(uint32 indexed id)",
  "function commit(bytes32 c)",
  "function reveal(uint32 signerId, uint64 index, address nextKey, uint8 actionType, bytes actionData, bytes32 salt, bytes signature)",
  "function handle(uint32 signerId, uint64 index, uint8 actionType, bytes actionData)",
  "function wait() view returns (uint64)",
  "function router() view returns (address)",
  "function whbar() view returns (address)",
  "function domain() view returns (bytes32)",
  "function retired() view returns (uint64)",
  "function nextPendingId() view returns (uint64)",
  "function signers(uint32 id) view returns (address key, uint64 index, bool active, bool everExisted)",
  "function commits(bytes32 c) view returns (uint64 time)",
  "function agentIds() view returns (uint32[])",
  "function policyOf(uint32 id) view returns (Rule a, Rule b)",
  "function spentOf(uint32 id, address token) view returns (uint256 amount, uint64 windowStart)",
  "function pending(uint64 pendingId) view returns (uint32 signerId, uint64 createdAt, bytes actionData)",
  "function digestOf(uint32 signerId, uint64 index, address nextKey, uint8 actionType, bytes32 salt, bytes actionData) view returns (bytes32)",
])

export const routerAbi = parseAbi([
  "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
  "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)",
  "function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)",
])

export const erc20Abi = parseAbi([
  "function balanceOf(address who) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
])
