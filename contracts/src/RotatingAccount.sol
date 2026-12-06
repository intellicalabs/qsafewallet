// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IRotatingAccount, IRouter, IERC20Min, IHRC719} from "./IRotatingAccount.sol";

contract RotatingAccount is IRotatingAccount {
    uint256 private constant EXEC_GAS = 3_000_000;
    uint256 private constant RESERVE_GAS = 400_000;
    uint64 private constant APPROVAL_LIFETIME = 3600;
    uint64 private constant WINDOW = 86400;
    uint256 private constant HALF_ORDER = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    error InvalidConfiguration();
    error ExecutionFailed();

    struct Signer {
        address key;
        uint64 index;
        bool active;
        bool everExisted;
    }

    struct Spending {
        uint256 amount;
        uint64 windowStart;
    }

    struct PendingSwap {
        uint32 signerId;
        uint64 createdAt;
        bytes actionData;
    }

    struct Swap {
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint256 minAmountOut;
    }

    uint64 public immutable wait;
    address public immutable router;
    address public immutable whbar;
    uint64 public retired;
    uint64 public nextPendingId = 1;
    mapping(uint32 => Signer) public signers;
    mapping(bytes32 => uint64) public commits;
    mapping(uint32 => Rule[2]) private policies;
    mapping(uint32 => mapping(address => Spending)) private spending;
    mapping(uint64 => PendingSwap) public pending;
    uint32[] private ids;
    bool private revealing;

    constructor(address ownerFirstKey, uint64 wait_, address router_, address whbar_) {
        if (ownerFirstKey == address(0) || wait_ < 8 || wait_ > 600) revert InvalidConfiguration();
        wait = wait_;
        router = router_;
        whbar = whbar_;
        signers[0] = Signer(ownerFirstKey, 0, true, true);
    }

    receive() external payable {}

    function agentIds() external view returns (uint32[] memory) {
        return ids;
    }

    function policyOf(uint32 id) external view returns (Rule memory a, Rule memory b) {
        return (policies[id][0], policies[id][1]);
    }

    function spentOf(uint32 id, address token) external view returns (uint256 amount, uint64 windowStart) {
        Spending storage s = spending[id][token];
        return (s.amount, s.windowStart);
    }

    function domain() public view returns (bytes32) {
        return keccak256(abi.encode(keccak256("rkw/v1"), block.chainid, address(this)));
    }

    function digestOf(uint32 signerId, uint64 index, address nextKey, uint8 actionType, bytes32 salt, bytes calldata actionData)
        public view returns (bytes32)
    {
        return keccak256(abi.encode(domain(), signerId, index, nextKey, actionType, salt, actionData));
    }

    function commit(bytes32 c) external {
        if (commits[c] != 0) return;
        uint64 time = uint64(block.timestamp);
        commits[c] = time;
        emit Committed(c, time);
    }

    function reveal(uint32 signerId, uint64 index, address nextKey, uint8 actionType, bytes calldata actionData,
        bytes32 salt, bytes calldata signature) external {
        if (gasleft() < EXEC_GAS + RESERVE_GAS) revert GasTooLow();
        if (actionData.length > 256) revert DataTooLong();
        if (revealing) revert Reentered();
        bytes32 digest = digestOf(signerId, index, nextKey, actionType, salt, actionData);
        uint64 time = commits[keccak256(abi.encode(digest, signature))];
        if (time == 0) revert CommitMissing();
        uint64 readyAt = time + wait;
        if (block.timestamp < readyAt) revert CommitTooYoung(readyAt);
        Signer storage signer = signers[signerId];
        if (!signer.active || index != signer.index) revert BadIndex();
        address oldKey = signer.key;
        if (nextKey == address(0) || nextKey == oldKey) revert BadNextKey();
        if (signature.length != 65) revert BadSigner();
        bytes32 r = bytes32(signature[:32]);
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        if ((v != 27 && v != 28) || uint256(s) > HALF_ORDER) revert BadSigner();
        address recovered = ecrecover(digest, v, r, s);
        if (recovered == address(0) || recovered != oldKey) revert BadSigner();

        revealing = true;
        signer.key = nextKey;
        signer.index++;
        retired++;
        emit KeyRetired(signerId, index, oldKey, nextKey);

        bytes memory input = abi.encodeCall(this.handle, (signerId, index, actionType, actionData));
        bool ok;
        bytes4 reason;
        assembly ("memory-safe") {
            ok := call(EXEC_GAS, address(), 0, add(input, 32), mload(input), 0, 0)
            if and(iszero(ok), iszero(lt(returndatasize(), 4))) {
                returndatacopy(0, 0, 4)
                reason := shl(224, shr(224, mload(0)))
            }
        }
        if (!ok) {
            if (reason == InsufficientFunds.selector) {
                emit ActionRefused(signerId, index, actionType, actionData, "insufficient_funds");
            } else {
                emit ActionFailed(signerId, index, actionType, actionData, "execution_failed");
            }
        }
        revealing = false;
    }

    function handle(uint32 signerId, uint64 index, uint8 actionType, bytes calldata data) external {
        if (msg.sender != address(this)) revert OnlySelf();
        uint256 size;
        if (actionType == 1) size = 128;
        else if (actionType == 2) size = 96;
        else if (actionType == 3) size = 256;
        else if (actionType == 4 || actionType == 6 || actionType == 9) size = 32;
        else {
            emit ActionRefused(signerId, index, actionType, data, "unknown_action");
            return;
        }
        if (signerId != 0 && actionType != 1) {
            emit ActionRefused(signerId, index, actionType, data, "not_owner");
            return;
        }
        if (data.length != size || !_validFields(actionType, data)) {
            emit ActionRefused(signerId, index, actionType, data, "bad_action_data");
            return;
        }

        bytes memory result;
        if (actionType == 1) {
            Swap memory swap = abi.decode(data, (Swap));
            if (signerId == 0) result = abi.encode(_swap(swap));
            else {
                _agentSwap(signerId, index, data, swap);
                return;
            }
        } else if (actionType == 2) {
            (address token, address to, uint256 amount) = abi.decode(data, (address, address, uint256));
            if (_balance(token) < amount) revert InsufficientFunds();
            if (token == address(0)) {
                (bool ok,) = to.call{value: amount}("");
                if (!ok) revert ExecutionFailed();
            } else {
                _call(token, 0, abi.encodeCall(IERC20Min.transfer, (to, amount)), 1);
            }
        } else if (actionType == 3) {
            (uint32 id, address key, Rule memory a, Rule memory b) = abi.decode(data, (uint32, address, Rule, Rule));
            if (signers[id].everExisted) {
                emit ActionRefused(0, index, actionType, data, "agent_exists");
                return;
            }
            signers[id] = Signer(key, 0, true, true);
            policies[id][0] = a;
            policies[id][1] = b;
            ids.push(id);
            emit AgentAdded(id, key);
        } else if (actionType == 4) {
            uint32 id = abi.decode(data, (uint32));
            if (id == 0 || !signers[id].active) {
                emit ActionRefused(0, index, actionType, data, "unknown_agent");
                return;
            }
            signers[id].active = false;
            emit AgentRemoved(id);
        } else if (actionType == 6) {
            uint64 id = abi.decode(data, (uint64));
            PendingSwap storage entry = pending[id];
            if (entry.signerId == 0) {
                emit ActionRefused(0, index, actionType, data, "unknown_pending");
                return;
            }
            if (block.timestamp > uint256(entry.createdAt) + APPROVAL_LIFETIME) {
                delete pending[id];
                emit ActionRefused(0, index, actionType, data, "approval_expired");
                return;
            }
            if (!signers[entry.signerId].active) {
                delete pending[id];
                emit ActionRefused(0, index, actionType, data, "agent_removed");
                return;
            }
            Swap memory swap = abi.decode(entry.actionData, (Swap));
            delete pending[id];
            result = abi.encode(_swap(swap));
        } else {
            _call(abi.decode(data, (address)), 0, abi.encodeCall(IHRC719.associate, ()), 22);
        }
        emit ActionExecuted(signerId, index, actionType, data, result);
    }

    function _validFields(uint8 actionType, bytes calldata data) private view returns (bool) {
        uint256 first = uint256(bytes32(data[:32]));
        if (actionType == 4) return first <= type(uint32).max;
        if (actionType == 6) return first <= type(uint64).max;
        if (actionType == 9) return first <= type(uint160).max;
        uint256 second = uint256(bytes32(data[32:64]));
        uint256 third = uint256(bytes32(data[64:96]));
        if (second > type(uint160).max) return false;
        if (actionType == 3) {
            uint256 otherToken = uint256(bytes32(data[160:192]));
            return first <= type(uint32).max && second != 0 && third <= type(uint160).max
                && otherToken <= type(uint160).max && ((third == 0) != (otherToken == 0));
        }
        if (first > type(uint160).max || third == 0) return false;
        if (actionType == 1) return (first == 0) != (second == 0);
        return second != 0 && second != uint160(address(this));
    }

    function _agentSwap(uint32 id, uint64 index, bytes calldata data, Swap memory swap) private {
        Rule[2] storage rules = policies[id];
        uint256 side = rules[0].token == swap.tokenIn ? 0 : 1;
        Rule storage rule = rules[side];
        if (rule.token != swap.tokenIn || rules[1 - side].token != swap.tokenOut) {
            emit ActionRefused(id, index, 1, data, "not_allowed_token");
            return;
        }
        if (swap.amountIn > rule.perAction) {
            uint64 pendingId = nextPendingId++;
            uint64 now_ = uint64(block.timestamp);
            pending[pendingId] = PendingSwap(id, now_, data);
            emit ApprovalNeeded(pendingId, id, index, data, now_ + APPROVAL_LIFETIME);
            return;
        }
        Spending storage s = spending[id][swap.tokenIn];
        bool lapsed = block.timestamp >= uint256(s.windowStart) + WINDOW;
        uint256 total = lapsed ? 0 : s.amount;
        if (swap.amountIn > rule.perDay || total > rule.perDay - swap.amountIn) {
            emit ActionRefused(id, index, 1, data, "over_day_limit");
            return;
        }
        uint256 received = _swap(swap);
        if (lapsed) s.windowStart = uint64(block.timestamp);
        s.amount = total + swap.amountIn;
        emit ActionExecuted(id, index, 1, data, abi.encode(received));
    }

    function _swap(Swap memory swap) private returns (uint256 received) {
        if (_balance(swap.tokenIn) < swap.amountIn) revert InsufficientFunds();
        uint256 beforeBalance = _balance(swap.tokenOut);
        address[] memory path = new address[](2);
        bool nativeIn = swap.tokenIn == address(0);
        path[0] = nativeIn ? whbar : swap.tokenIn;
        path[1] = nativeIn ? swap.tokenOut : whbar;
        if (nativeIn) {
            _call(router, swap.amountIn, abi.encodeCall(IRouter.swapExactETHForTokens,
                (swap.minAmountOut, path, address(this), block.timestamp)), 0);
        } else {
            _approve(swap.tokenIn, swap.amountIn);
            _call(router, 0, abi.encodeCall(IRouter.swapExactTokensForETH,
                (swap.amountIn, swap.minAmountOut, path, address(this), block.timestamp)), 0);
        }
        received = _balance(swap.tokenOut) - beforeBalance;
        if (received < swap.minAmountOut) revert ExecutionFailed();
        if (!nativeIn && _read(swap.tokenIn, abi.encodeCall(IERC20Min.allowance, (address(this), router))) != 0) {
            _approve(swap.tokenIn, 0);
        }
    }

    function _balance(address token) private view returns (uint256) {
        if (token == address(0)) return address(this).balance;
        return _read(token, abi.encodeCall(IERC20Min.balanceOf, (address(this))));
    }

    function _approve(address token, uint256 amount) private {
        _call(token, 0, abi.encodeCall(IERC20Min.approve, (router, amount)), 1);
    }

    function _read(address target, bytes memory input) private view returns (uint256 value) {
        bool ok;
        assembly ("memory-safe") {
            ok := staticcall(gas(), target, add(input, 32), mload(input), 0, 32)
            ok := and(ok, iszero(lt(returndatasize(), 32)))
            value := mload(0)
        }
        if (!ok) revert ExecutionFailed();
    }

    // A zero expected value means the router's output is ignored.
    function _call(address target, uint256 value, bytes memory input, uint256 expected) private {
        if (target.code.length == 0) revert ExecutionFailed();
        bool ok;
        assembly ("memory-safe") {
            ok := call(gas(), target, value, add(input, 32), mload(input), 0, mul(32, iszero(iszero(expected))))
            if expected {
                ok := and(ok, and(iszero(lt(returndatasize(), 32)), eq(mload(0), expected)))
            }
        }
        if (!ok) revert ExecutionFailed();
    }
}
