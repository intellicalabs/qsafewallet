// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MockToken} from "./MockToken.sol";

/// Uniswap V2 style router at a constant price, with hostile modes.
/// HBAR in: out = amountIn * tokensPerHbar. Token in: out = amountIn / tokensPerHbar.
contract MockRouter {
    enum Mode {
        Normal,
        Revert,
        Reenter,
        HugeRevert,
        BurnGas
    }

    address public immutable whbar;
    uint256 public tokensPerHbar = 2;
    Mode public mode;

    address public reenterTarget;
    bytes public reenterCall;
    bool public reentered;

    uint256 public blobSize = 600_000;
    uint256 public sink;

    constructor(address whbar_) {
        whbar = whbar_;
    }

    receive() external payable {}

    function setMode(Mode m) external {
        mode = m;
    }

    function setPrice(uint256 tokensPerHbar_) external {
        tokensPerHbar = tokensPerHbar_;
    }

    function setReenter(address target, bytes calldata data) external {
        reenterTarget = target;
        reenterCall = data;
        reentered = false;
    }

    function setBlobSize(uint256 size) external {
        blobSize = size;
    }

    function getAmountsOut(uint256 amountIn, address[] calldata path)
        external
        view
        returns (uint256[] memory amounts)
    {
        require(path.length == 2, "path");
        amounts = new uint256[](2);
        amounts[0] = amountIn;
        amounts[1] = path[0] == whbar ? amountIn * tokensPerHbar : amountIn / tokensPerHbar;
    }

    function swapExactETHForTokens(uint256 amountOutMin, address[] calldata path, address to, uint256 deadline)
        external
        payable
        returns (uint256[] memory amounts)
    {
        _hostile();
        require(path.length == 2 && path[0] == whbar && path[1] != whbar, "path");
        require(deadline >= block.timestamp, "deadline");
        uint256 out = msg.value * tokensPerHbar;
        require(out >= amountOutMin, "slippage");
        require(MockToken(path[1]).transfer(to, out), "token transfer");
        amounts = new uint256[](2);
        amounts[0] = msg.value;
        amounts[1] = out;
    }

    function swapExactTokensForETH(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts) {
        _hostile();
        require(path.length == 2 && path[1] == whbar && path[0] != whbar, "path");
        require(deadline >= block.timestamp, "deadline");
        uint256 out = amountIn / tokensPerHbar;
        require(out >= amountOutMin, "slippage");
        require(MockToken(path[0]).transferFrom(msg.sender, address(this), amountIn), "token pull");
        (bool ok,) = payable(to).call{value: out}("");
        require(ok, "hbar payout");
        amounts = new uint256[](2);
        amounts[0] = amountIn;
        amounts[1] = out;
    }

    function _hostile() internal {
        Mode m = mode;
        if (m == Mode.Revert) {
            revert("router_down");
        }
        if (m == Mode.HugeRevert) {
            uint256 size = blobSize;
            assembly {
                revert(0, size)
            }
        }
        if (m == Mode.BurnGas) {
            while (true) {
                sink = uint256(keccak256(abi.encode(sink)));
            }
        }
        if (m == Mode.Reenter && !reentered) {
            reentered = true;
            (bool ok, bytes memory ret) = reenterTarget.call(reenterCall);
            if (!ok) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
        }
    }
}
