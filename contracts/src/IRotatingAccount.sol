// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Shared interface. Source of truth for the ABI used by every TypeScript package.
/// Behaviour is specified in SPEC.md section 4.
interface IRotatingAccount {
    struct Rule {
        address token; // address(0) is HBAR
        uint256 perAction;
        uint256 perDay;
    }

    error GasTooLow();
    error DataTooLong();
    error Reentered();
    error CommitMissing();
    error CommitTooYoung(uint64 readyAt);
    error BadIndex();
    error BadNextKey();
    error BadSigner();
    error OnlySelf();
    error InsufficientFunds();

    event Committed(bytes32 indexed c, uint64 time);
    event KeyRetired(uint32 indexed signerId, uint64 index, address retiredKey, address nextKey);
    event ActionExecuted(uint32 indexed signerId, uint64 index, uint8 actionType, bytes actionData, bytes result);
    event ActionRefused(uint32 indexed signerId, uint64 index, uint8 actionType, bytes actionData, string reason);
    event ActionFailed(uint32 indexed signerId, uint64 index, uint8 actionType, bytes actionData, string reason);
    event ApprovalNeeded(
        uint64 indexed pendingId, uint32 indexed signerId, uint64 index, bytes actionData, uint64 expiresAt
    );
    event AgentAdded(uint32 indexed id, address firstKey);
    event AgentRemoved(uint32 indexed id);

    function commit(bytes32 c) external;

    function reveal(
        uint32 signerId,
        uint64 index,
        address nextKey,
        uint8 actionType,
        bytes calldata actionData,
        bytes32 salt,
        bytes calldata signature
    ) external;

    function handle(uint32 signerId, uint64 index, uint8 actionType, bytes calldata actionData) external;

    function wait() external view returns (uint64);
    function router() external view returns (address);
    function whbar() external view returns (address);
    function domain() external view returns (bytes32);
    function retired() external view returns (uint64);
    function nextPendingId() external view returns (uint64);
    function signers(uint32 id) external view returns (address key, uint64 index, bool active, bool everExisted);
    function commits(bytes32 c) external view returns (uint64 time);
    function agentIds() external view returns (uint32[] memory);
    function policyOf(uint32 id) external view returns (Rule memory a, Rule memory b);
    function spentOf(uint32 id, address token) external view returns (uint256 amount, uint64 windowStart);
    function pending(uint64 pendingId)
        external
        view
        returns (uint32 signerId, uint64 createdAt, bytes memory actionData);
    function digestOf(
        uint32 signerId,
        uint64 index,
        address nextKey,
        uint8 actionType,
        bytes32 salt,
        bytes calldata actionData
    ) external view returns (bytes32);
}

/// Uniswap V2 style router, as deployed by SaucerSwap V1.
interface IRouter {
    function swapExactETHForTokens(uint256 amountOutMin, address[] calldata path, address to, uint256 deadline)
        external
        payable
        returns (uint256[] memory amounts);

    function swapExactTokensForETH(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts);

    function getAmountsOut(uint256 amountIn, address[] calldata path) external view returns (uint256[] memory amounts);
}

interface IERC20Min {
    function balanceOf(address who) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
    function allowance(address owner, address spender) external view returns (uint256);
}

/// HIP-719 facade on every HTS token. Response code 22 is success.
interface IHRC719 {
    function associate() external returns (uint256 responseCode);
}
