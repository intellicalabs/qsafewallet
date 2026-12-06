// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {IRotatingAccount} from "../src/IRotatingAccount.sol";
import {RotatingAccount} from "../src/RotatingAccount.sol";
import {MockRouter} from "./mocks/MockRouter.sol";
import {MockToken} from "./mocks/MockToken.sol";
import {MockHostile} from "./mocks/MockHostile.sol";

/// Edge cases of SPEC.md section 4.5 that the main suite leaves unproven.
contract RotatingAccountEdgeTest is Test {
    uint256 constant N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    uint256 constant HALF_N = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;
    uint64 constant WAIT = 10;
    uint256 constant REVEAL_GAS = 4_000_000;
    address constant HBAR = address(0);

    uint8 constant T_SWAP = 1;
    uint8 constant T_TRANSFER = 2;
    uint8 constant T_ADD_AGENT = 3;

    RotatingAccount account;
    MockRouter router;
    MockToken whbar;
    MockToken usdc;
    MockHostile hostile;

    address bob = makeAddr("bob");
    uint256 saltNonce;

    struct Rev {
        uint32 signerId;
        uint64 index;
        address key;
        address nextKey;
        uint8 actionType;
        bytes data;
        bytes32 salt;
        bytes sig;
    }

    function setUp() public {
        vm.warp(1_700_000_000);
        whbar = new MockToken("WHBAR", 8);
        usdc = new MockToken("USDC", 6);
        router = new MockRouter(address(whbar));
        hostile = new MockHostile();
        vm.deal(address(router), 1_000_000e8);
        usdc.mint(address(router), 1e30);
        _deploy(address(router));
    }

    // Helpers, copied in minimum from RotatingAccount.t.sol

    function _deploy(address router_) internal {
        account = new RotatingAccount(vm.addr(_pk(0, 0)), WAIT, router_, address(whbar));
        vm.deal(address(account), 1_000e8);
        usdc.mint(address(account), 1_000e6);
    }

    function _pk(uint32 id, uint64 i) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode("rkw-test-key", id, i))) % (N - 1) + 1;
    }

    function _keyAddr(uint32 id, uint64 i) internal pure returns (address) {
        return vm.addr(_pk(id, i));
    }

    function _index(uint32 id) internal view returns (uint64 index) {
        (, index,,) = account.signers(id);
    }

    function _key(uint32 id) internal view returns (address key) {
        (key,,,) = account.signers(id);
    }

    function _build(uint32 id, uint8 t, bytes memory data) internal returns (Rev memory r) {
        uint64 i = _index(id);
        r.signerId = id;
        r.index = i;
        r.key = _keyAddr(id, i);
        r.nextKey = _keyAddr(id, i + 1);
        r.actionType = t;
        r.data = data;
        r.salt = keccak256(abi.encode("edge-salt", ++saltNonce));
        bytes32 digest = account.digestOf(id, i, r.nextKey, t, r.salt, data);
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(_pk(id, i), digest);
        if (uint256(s) > HALF_N) {
            s = bytes32(N - uint256(s));
            v = v == 27 ? uint8(28) : uint8(27);
        }
        r.sig = abi.encodePacked(rr, s, v);
        account.commit(keccak256(abi.encode(digest, r.sig)));
    }

    function _ready(uint32 id, uint8 t, bytes memory data) internal returns (Rev memory r) {
        r = _build(id, t, data);
        vm.warp(block.timestamp + WAIT);
    }

    function _revealCall(Rev memory r) internal pure returns (bytes memory) {
        return abi.encodeCall(
            IRotatingAccount.reveal, (r.signerId, r.index, r.nextKey, r.actionType, r.data, r.salt, r.sig)
        );
    }

    function _revealWith(Rev memory r, uint256 gasLimit) internal {
        account.reveal{gas: gasLimit}(r.signerId, r.index, r.nextKey, r.actionType, r.data, r.salt, r.sig);
    }

    function _expectRotated(Rev memory r) internal {
        vm.expectEmit(true, true, true, true, address(account));
        emit IRotatingAccount.KeyRetired(r.signerId, r.index, r.key, r.nextKey);
    }

    function _expectFailed(Rev memory r) internal {
        _expectRotated(r);
        vm.expectEmit(true, true, true, true, address(account));
        emit IRotatingAccount.ActionFailed(r.signerId, r.index, r.actionType, r.data, "execution_failed");
    }

    function _assertRetired(Rev memory r) internal view {
        assertEq(_index(r.signerId), r.index + 1, "key retired: index");
        assertEq(_key(r.signerId), r.nextKey, "key retired: next key");
    }

    /// Counts the account's outcome events in recorded logs.
    function _outcomes(Vm.Log[] memory logs)
        internal
        view
        returns (uint256 executed, uint256 refused, uint256 failed)
    {
        for (uint256 k = 0; k < logs.length; k++) {
            if (logs[k].emitter != address(account)) continue;
            bytes32 t0 = logs[k].topics[0];
            if (t0 == IRotatingAccount.ActionExecuted.selector) executed++;
            if (t0 == IRotatingAccount.ActionRefused.selector) refused++;
            if (t0 == IRotatingAccount.ActionFailed.selector) failed++;
        }
    }

    function _addAgent(uint32 id) internal {
        IRotatingAccount.Rule memory a = IRotatingAccount.Rule({token: HBAR, perAction: 10e8, perDay: 25e8});
        IRotatingAccount.Rule memory b = IRotatingAccount.Rule({token: address(usdc), perAction: 20e6, perDay: 50e6});
        Rev memory r = _ready(0, T_ADD_AGENT, abi.encode(id, _keyAddr(id, 0), a, b));
        _revealWith(r, REVEAL_GAS);
        (,, bool active,) = account.signers(id);
        assertTrue(active, "agent added");
    }

    // Tests

    function test_huge_return_data_is_not_copied() public {
        assertEq(hostile.blobSize(), 600_000, "blob is 600 KB");
        Rev memory r = _ready(0, T_TRANSFER, abi.encode(address(hostile), bob, uint256(1)));

        // Generous limit, so a full copy of the blob would show up in the measure rather than as a revert.
        uint256 limit = 30_000_000;
        _expectFailed(r);
        vm.recordLogs();
        uint256 g0 = gasleft();
        _revealWith(r, limit);
        uint256 used = g0 - gasleft();
        (uint256 executed, uint256 refused, uint256 failed) = _outcomes(vm.getRecordedLogs());

        emit log_named_uint("reveal gas with 600 KB revert", used);
        assertLt(used, 4_000_000, "reveal gas under 4,000,000");
        // A full copy of 600,000 bytes into the reveal's memory costs at least 799,145 gas
        // (memory expansion of 18,750 words plus the copy), on top of the about 790,000 the
        // callee spends building the blob. The 4,000,000 bound alone would not catch it.
        assertLt(used, 1_300_000, "blob not copied into the reveal");
        assertEq(failed, 1, "one ActionFailed");
        assertEq(executed + refused, 0, "no other outcome");
        _assertRetired(r);
        assertEq(account.retired(), 1);
    }

    function test_nested_reveal_cannot_land() public {
        _deploy(address(hostile));
        _addAgent(1);

        // A ready and valid agent action, which the router tries to land inside the owner's swap.
        Rev memory inner = _ready(1, T_SWAP, abi.encode(HBAR, address(usdc), uint256(1e8), uint256(0)));
        hostile.setNested(address(account), _revealCall(inner));
        hostile.setMode(MockHostile.Mode.Nested);

        Rev memory outer = _ready(0, T_SWAP, abi.encode(HBAR, address(usdc), uint256(1e8), uint256(0)));
        _expectRotated(outer);
        _revealWith(outer, REVEAL_GAS);

        assertTrue(hostile.called(), "router made the nested call");
        assertFalse(hostile.nestedOk(), "nested reveal reverted");
        assertEq(
            hostile.nestedRet(), abi.encodeWithSelector(IRotatingAccount.GasTooLow.selector), "nested error is GasTooLow"
        );

        assertEq(_index(1), 0, "nested action did not land: index");
        assertEq(_key(1), _keyAddr(1, 0), "nested action did not land: key");
        (uint256 spent,) = account.spentOf(1, HBAR);
        assertEq(spent, 0, "nested action did not land: spent");
        _assertRetired(outer);

        // Control: the inner reveal is valid on its own.
        hostile.setMode(MockHostile.Mode.Off);
        _revealWith(inner, REVEAL_GAS);
        assertEq(_index(1), 1, "control: inner lands alone");
        (spent,) = account.spentOf(1, HBAR);
        assertEq(spent, 1e8, "control: inner spent");
    }

    function test_out_of_gas_inside_handle() public {
        router.setMode(MockRouter.Mode.BurnGas);
        uint256 hbarBefore = address(account).balance;
        Rev memory r = _ready(0, T_SWAP, abi.encode(HBAR, address(usdc), uint256(1e8), uint256(0)));

        _expectFailed(r);
        vm.recordLogs();
        _revealWith(r, 4_000_000);
        (uint256 executed, uint256 refused, uint256 failed) = _outcomes(vm.getRecordedLogs());

        assertEq(failed, 1, "one ActionFailed");
        assertEq(executed + refused, 0, "no other outcome");
        _assertRetired(r);
        assertEq(address(account).balance, hbarBefore, "swap undone");
    }

    function test_low_gas_caller_reverts_before_rotation() public {
        Rev memory r = _ready(0, T_TRANSFER, abi.encode(HBAR, bob, uint256(1e8)));
        uint256 hbarBefore = address(account).balance;
        bytes32 c = keccak256(abi.encode(account.digestOf(0, 0, r.nextKey, T_TRANSFER, r.salt, r.data), r.sig));
        uint64 committedAt = account.commits(c);
        assertTrue(committedAt != 0, "commit in place");

        vm.expectRevert(IRotatingAccount.GasTooLow.selector);
        _revealWith(r, 3_300_000);

        assertEq(_index(0), 0, "index unchanged");
        assertEq(_key(0), r.key, "key unchanged");
        assertEq(account.retired(), 0, "retired unchanged");
        assertEq(account.commits(c), committedAt, "commit unchanged");
        assertEq(bob.balance, 0, "bob unchanged");
        assertEq(address(account).balance, hbarBefore, "account unchanged");

        _expectRotated(r);
        _revealWith(r, 4_000_000);
        _assertRetired(r);
        assertEq(bob.balance, 1e8, "transfer landed");
    }

    function test_insufficient_funds_reason_is_decoded() public {
        uint256 hbarBefore = address(account).balance;
        Rev memory r = _ready(0, T_SWAP, abi.encode(HBAR, address(usdc), hbarBefore + 1, uint256(0)));

        _expectRotated(r);
        vm.expectEmit(true, true, true, true, address(account));
        emit IRotatingAccount.ActionRefused(r.signerId, r.index, r.actionType, r.data, "insufficient_funds");
        vm.recordLogs();
        _revealWith(r, REVEAL_GAS);
        (uint256 executed, uint256 refused, uint256 failed) = _outcomes(vm.getRecordedLogs());

        assertEq(refused, 1, "one ActionRefused");
        assertEq(failed, 0, "not ActionFailed");
        assertEq(executed, 0, "not executed");
        _assertRetired(r);
        assertEq(address(account).balance, hbarBefore, "balance unchanged");
    }
}
