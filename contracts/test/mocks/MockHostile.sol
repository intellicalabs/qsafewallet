// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Hostile callee that plays two roles.
/// As a token: `balanceOf` answers, `transfer` reverts with a blob of `blobSize` bytes.
/// As a router: in mode Nested, a swap calls `target` with `payload` once, records the
/// outcome and returns normally, so the record survives the outer reveal.
contract MockHostile {
    enum Mode {
        Off,
        Nested
    }

    Mode public mode;
    uint256 public blobSize = 600_000;

    address public target;
    bytes public payload;
    bool public called;
    bool public nestedOk;
    bytes public nestedRet;

    receive() external payable {}

    function setMode(Mode m) external {
        mode = m;
    }

    function setNested(address target_, bytes calldata payload_) external {
        target = target_;
        payload = payload_;
    }

    // Token role

    function balanceOf(address) external pure returns (uint256) {
        return type(uint128).max;
    }

    function transfer(address, uint256) external view returns (bool) {
        uint256 size = blobSize;
        assembly {
            revert(0, size)
        }
    }

    // Router role

    function swapExactETHForTokens(uint256, address[] calldata, address, uint256)
        external
        payable
        returns (uint256[] memory amounts)
    {
        if (mode == Mode.Nested && !called) {
            called = true;
            (bool ok, bytes memory ret) = target.call(payload);
            nestedOk = ok;
            nestedRet = ret;
        }
        amounts = new uint256[](2);
    }
}
