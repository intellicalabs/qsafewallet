// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {IRotatingAccount} from "../src/IRotatingAccount.sol";
import {RotatingAccount} from "../src/RotatingAccount.sol";
import {MockRouter} from "./mocks/MockRouter.sol";
import {MockToken} from "./mocks/MockToken.sol";

/// One test per row of SPEC.md section 11.
contract RotatingAccountTest is Test {
    uint256 constant N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    uint256 constant HALF_N = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;
    uint64 constant WAIT = 10;
    uint256 constant REVEAL_GAS = 4_000_000;
    address constant HBAR = address(0);

    uint8 constant T_SWAP = 1;
    uint8 constant T_TRANSFER = 2;
    uint8 constant T_ADD_AGENT = 3;
    uint8 constant T_REMOVE_AGENT = 4;
    uint8 constant T_APPROVE = 6;
    uint8 constant T_ASSOCIATE = 9;

    RotatingAccount account;
    MockRouter router;
    MockToken whbar;
    MockToken usdc;
    MockToken sauce;

    address bob = makeAddr("bob");
    address attacker = makeAddr("attacker");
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
        bytes32 digest;
        bytes32 c;
    }

    struct Bal {
        uint256 hbar;
        uint256 usdc;
        uint256 sauce;
    }

    function setUp() public {
        // Away from zero so that a window start of zero is distinguishable from a real one.
        vm.warp(1_700_000_000);
        whbar = new MockToken("WHBAR", 8);
        usdc = new MockToken("USDC", 6);
        sauce = new MockToken("SAUCE", 6);
        router = new MockRouter(address(whbar));
        account = new RotatingAccount(vm.addr(_pk(0, 0)), WAIT, address(router), address(whbar));

        vm.deal(address(router), 1_000_000e8);
        usdc.mint(address(router), 1e30);
        sauce.mint(address(router), 1e30);

        vm.deal(address(account), 1_000e8);
        usdc.mint(address(account), 1_000e6);
    }

    // Helpers

    function _pk(uint32 id, uint64 i) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode("rkw-test-key", id, i))) % (N - 1) + 1;
    }

    function _keyAddr(uint32 id, uint64 i) internal pure returns (address) {
        return vm.addr(_pk(id, i));
    }

    function _salt() internal returns (bytes32) {
        return keccak256(abi.encode("salt", ++saltNonce));
    }

    function _index(uint32 id) internal view returns (uint64 index) {
        (, index,,) = account.signers(id);
    }

    function _key(uint32 id) internal view returns (address key) {
        (key,,,) = account.signers(id);
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        if (uint256(s) > HALF_N) {
            s = bytes32(N - uint256(s));
            v = v == 27 ? uint8(28) : uint8(27);
        }
        return abi.encodePacked(r, s, v);
    }

    /// Builds digest (checked against section 4.4 and `digestOf`), signature and commit hash.
    function _buildWith(
        uint32 id,
        uint64 index,
        uint256 pk,
        address nextKey,
        uint8 t,
        bytes memory data,
        bytes32 salt
    ) internal view returns (Rev memory r) {
        r.signerId = id;
        r.index = index;
        r.key = vm.addr(pk);
        r.nextKey = nextKey;
        r.actionType = t;
        r.data = data;
        r.salt = salt;
        r.digest = account.digestOf(id, index, nextKey, t, salt, data);
        bytes32 domain = keccak256(abi.encode(keccak256("rkw/v1"), block.chainid, address(account)));
        assertEq(account.domain(), domain, "domain");
        assertEq(r.digest, keccak256(abi.encode(domain, id, index, nextKey, t, salt, data)), "digest");
        r.sig = _sign(pk, r.digest);
        r.c = keccak256(abi.encode(r.digest, r.sig));
    }

    /// Honest action by signer `id` at its current index, signed with its current key.
    function _build(uint32 id, uint8 t, bytes memory data) internal returns (Rev memory) {
        uint64 i = _index(id);
        return _buildWith(id, i, _pk(id, i), _keyAddr(id, i + 1), t, data, _salt());
    }

    function _withSig(Rev memory r, bytes memory sig) internal pure returns (Rev memory) {
        r.sig = sig;
        r.c = keccak256(abi.encode(r.digest, sig));
        return r;
    }

    function _commit(Rev memory r) internal {
        account.commit(r.c);
    }

    function _reveal(Rev memory r) internal {
        account.reveal{gas: REVEAL_GAS}(r.signerId, r.index, r.nextKey, r.actionType, r.data, r.salt, r.sig);
    }

    /// Build, commit and warp past the wait. The caller reveals.
    function _ready(uint32 id, uint8 t, bytes memory data) internal returns (Rev memory r) {
        r = _build(id, t, data);
        _commit(r);
        vm.warp(block.timestamp + WAIT);
    }

    /// Build, commit, warp, reveal.
    function _act(uint32 id, uint8 t, bytes memory data) internal returns (Rev memory r) {
        r = _ready(id, t, data);
        _reveal(r);
    }

    function _expectRotated(Rev memory r) internal {
        vm.expectEmit(true, true, true, true, address(account));
        emit IRotatingAccount.KeyRetired(r.signerId, r.index, r.key, r.nextKey);
    }

    function _expectRefused(Rev memory r, string memory reason) internal {
        _expectRotated(r);
        vm.expectEmit(true, true, true, true, address(account));
        emit IRotatingAccount.ActionRefused(r.signerId, r.index, r.actionType, r.data, reason);
    }

    function _expectFailed(Rev memory r) internal {
        _expectRotated(r);
        vm.expectEmit(true, true, true, true, address(account));
        emit IRotatingAccount.ActionFailed(r.signerId, r.index, r.actionType, r.data, "execution_failed");
    }

    function _expectExecuted(Rev memory r, bytes memory result) internal {
        _expectRotated(r);
        vm.expectEmit(true, true, true, true, address(account));
        emit IRotatingAccount.ActionExecuted(r.signerId, r.index, r.actionType, r.data, result);
    }

    function _refuse(uint32 id, uint8 t, bytes memory data, string memory reason) internal returns (Rev memory r) {
        r = _ready(id, t, data);
        _expectRefused(r, reason);
        _reveal(r);
        assertEq(_index(id), r.index + 1, "refusal retires the key");
    }

    function _bal() internal view returns (Bal memory b) {
        b.hbar = address(account).balance;
        b.usdc = usdc.balanceOf(address(account));
        b.sauce = sauce.balanceOf(address(account));
    }

    function _assertBal(Bal memory a, string memory what) internal view {
        Bal memory b = _bal();
        assertEq(b.hbar, a.hbar, string.concat(what, ": hbar"));
        assertEq(b.usdc, a.usdc, string.concat(what, ": usdc"));
        assertEq(b.sauce, a.sauce, string.concat(what, ": sauce"));
    }

    function _swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encode(tokenIn, tokenOut, amountIn, minOut);
    }

    function _transfer(address token, address to, uint256 amount) internal pure returns (bytes memory) {
        return abi.encode(token, to, amount);
    }

    function _rules() internal view returns (IRotatingAccount.Rule memory a, IRotatingAccount.Rule memory b) {
        a = IRotatingAccount.Rule({token: HBAR, perAction: 10e8, perDay: 25e8});
        b = IRotatingAccount.Rule({token: address(usdc), perAction: 20e6, perDay: 50e6});
    }

    function _addAgentData(uint32 id) internal view returns (bytes memory) {
        (IRotatingAccount.Rule memory a, IRotatingAccount.Rule memory b) = _rules();
        return abi.encode(id, _keyAddr(id, 0), a, b);
    }

    function _addAgent(uint32 id) internal {
        Rev memory r = _ready(0, T_ADD_AGENT, _addAgentData(id));
        _expectRotated(r);
        vm.expectEmit(true, true, true, true, address(account));
        emit IRotatingAccount.AgentAdded(id, _keyAddr(id, 0));
        vm.expectEmit(true, true, true, false, address(account));
        emit IRotatingAccount.ActionExecuted(0, r.index, T_ADD_AGENT, r.data, "");
        _reveal(r);
        (address key, uint64 index, bool active, bool ever) = account.signers(id);
        assertEq(key, _keyAddr(id, 0));
        assertEq(index, 0);
        assertTrue(active);
        assertTrue(ever);
    }

    function _removeAgent(uint32 id) internal {
        Rev memory r = _ready(0, T_REMOVE_AGENT, abi.encode(id));
        _expectRotated(r);
        vm.expectEmit(true, true, true, true, address(account));
        emit IRotatingAccount.AgentRemoved(id);
        vm.expectEmit(true, true, true, false, address(account));
        emit IRotatingAccount.ActionExecuted(0, r.index, T_REMOVE_AGENT, r.data, "");
        _reveal(r);
        (,, bool active,) = account.signers(id);
        assertFalse(active);
    }

    /// Agent swap over `perAction`, so it goes to pending. Returns the pending id.
    function _pendingSwap(uint32 agent, uint256 amountIn) internal returns (uint64 pendingId) {
        pendingId = account.nextPendingId();
        Rev memory r = _ready(agent, T_SWAP, _swap(HBAR, address(usdc), amountIn, 0));
        _expectRotated(r);
        vm.expectEmit(true, true, true, true, address(account));
        emit IRotatingAccount.ApprovalNeeded(pendingId, agent, r.index, r.data, uint64(block.timestamp) + 3600);
        _reveal(r);
        assertEq(account.nextPendingId(), pendingId + 1, "next pending id");
        (uint32 sid, uint64 createdAt, bytes memory data) = account.pending(pendingId);
        assertEq(sid, agent);
        assertEq(createdAt, uint64(block.timestamp));
        assertEq(data, r.data);
    }

    function _assertNoPending(uint64 pendingId) internal view {
        (uint32 sid, uint64 createdAt, bytes memory data) = account.pending(pendingId);
        assertEq(sid, 0, "pending signer");
        assertEq(createdAt, 0, "pending createdAt");
        assertEq(data.length, 0, "pending data");
    }

    function _assertSpent(uint32 id, address token, uint256 amount, uint64 windowStart) internal view {
        (uint256 a, uint64 w) = account.spentOf(id, token);
        assertEq(a, amount, "spent amount");
        assertEq(w, windowStart, "spent windowStart");
    }

    // Section 11 rows

    function test_retired_key_replay() public {
        Rev memory r = _act(0, T_TRANSFER, _transfer(HBAR, bob, 1e8));
        assertEq(bob.balance, 1e8, "transfer landed");
        assertEq(_index(0), 1);
        assertEq(account.retired(), 1);
        assertEq(_key(0), _keyAddr(0, 1));

        Bal memory before = _bal();
        vm.warp(block.timestamp + 100);
        vm.expectRevert(IRotatingAccount.BadIndex.selector);
        _reveal(r);

        assertEq(_index(0), 1, "index unchanged");
        assertEq(account.retired(), 1, "retired unchanged");
        assertEq(bob.balance, 1e8, "bob unchanged");
        _assertBal(before, "replay");
    }

    function test_reveal_without_commit() public {
        Rev memory r = _build(0, T_TRANSFER, _transfer(HBAR, bob, 1e8));
        vm.warp(block.timestamp + 1000);
        vm.expectRevert(IRotatingAccount.CommitMissing.selector);
        _reveal(r);
        assertEq(_index(0), 0);
        assertEq(account.retired(), 0);
        assertEq(bob.balance, 0);
    }

    function test_early_reveal() public {
        Rev memory r = _build(0, T_TRANSFER, _transfer(HBAR, bob, 1e8));
        uint64 t0 = uint64(block.timestamp);
        vm.expectEmit(true, true, true, true, address(account));
        emit IRotatingAccount.Committed(r.c, t0);
        _commit(r);
        assertEq(account.commits(r.c), t0);

        // A second commit of the same hash keeps the first time and does not revert.
        vm.warp(t0 + 5);
        _commit(r);
        assertEq(account.commits(r.c), t0, "first commit time kept");

        vm.warp(t0 + WAIT - 1);
        vm.expectRevert(abi.encodeWithSelector(IRotatingAccount.CommitTooYoung.selector, t0 + WAIT));
        _reveal(r);
        assertEq(_index(0), 0, "early reveal changed nothing");
        assertEq(bob.balance, 0);

        vm.warp(t0 + WAIT);
        _reveal(r);
        assertEq(_index(0), 1);
        assertEq(bob.balance, 1e8);
    }

    function test_late_attacker_commit() public {
        uint256 honestAmount = 1e8;
        Rev memory a = _build(0, T_TRANSFER, _transfer(HBAR, bob, honestAmount));
        uint64 t0 = uint64(block.timestamp);
        _commit(a);
        vm.warp(t0 + WAIT);

        // The attacker holds index 0's private key and picks its own next key.
        address attackerNext = vm.addr(0xA77AC4);
        Rev memory b = _buildWith(
            0, 0, _pk(0, 0), attackerNext, T_TRANSFER, _transfer(HBAR, attacker, 500e8), keccak256("attacker salt")
        );
        _commit(b);
        // via_ir may reuse an earlier block.timestamp read across vm.warp, so derive it.
        uint64 tb = t0 + WAIT;
        assertEq(account.commits(b.c), tb, "attacker commit time");
        vm.expectRevert(abi.encodeWithSelector(IRotatingAccount.CommitTooYoung.selector, tb + WAIT));
        _reveal(b);

        uint256 accountBefore = address(account).balance;
        _reveal(a);
        assertEq(bob.balance, honestAmount);

        vm.warp(tb + WAIT);
        vm.expectRevert(IRotatingAccount.BadIndex.selector);
        _reveal(b);

        assertEq(_key(0), _keyAddr(0, 1), "current key is the honest one");
        assertTrue(_key(0) != attackerNext);
        assertEq(_index(0), 1);
        assertEq(attacker.balance, 0, "attacker got nothing");
        assertEq(address(account).balance, accountBefore - honestAmount);
    }

    function test_abandoned_commit_needs_salt() public {
        bytes memory data = _transfer(HBAR, bob, 100e8);
        Rev memory a = _build(0, T_TRANSFER, data);
        _commit(a);
        // A is abandoned. Its commit stays old enough for ever.
        vm.warp(block.timestamp + 30 days);

        // The attacker knows the key and every field of A except its salt.
        bytes32[3] memory guesses = [bytes32(0), keccak256("guess"), keccak256(abi.encode("salt", uint256(2)))];
        for (uint256 k = 0; k < guesses.length; k++) {
            if (guesses[k] == a.salt) continue;
            Rev memory g = _buildWith(0, 0, _pk(0, 0), a.nextKey, T_TRANSFER, data, guesses[k]);
            assertTrue(g.c != a.c, "guess matches the commit");
            assertEq(account.commits(g.c), 0);
            vm.expectRevert(IRotatingAccount.CommitMissing.selector);
            _reveal(g);
        }
        // Without a salt, signing is deterministic: the same digest gives the same commit.
        Rev memory again = _buildWith(0, 0, _pk(0, 0), a.nextKey, T_TRANSFER, data, a.salt);
        assertEq(again.c, a.c, "deterministic signing control");

        assertEq(_index(0), 0);
        assertEq(bob.balance, 0, "nothing moved");
        // Control: the abandoned commit is still live for whoever holds the salt.
        _reveal(a);
        assertEq(bob.balance, 100e8);
    }

    function test_refused_action_rotates() public {
        _addAgent(1);
        Bal memory before = _bal();
        uint64 retiredBefore = account.retired();

        Rev memory r = _ready(1, T_SWAP, _swap(HBAR, address(sauce), 1e8, 0));
        _expectRefused(r, "not_allowed_token");
        _reveal(r);

        assertEq(_index(1), 1, "index up by one");
        assertEq(_key(1), _keyAddr(1, 1));
        assertEq(account.retired(), retiredBefore + 1);
        _assertBal(before, "refused");
        _assertSpent(1, HBAR, 0, 0);
    }

    function test_over_action_limit_needs_owner() public {
        _addAgent(1);
        Bal memory before = _bal();

        // Over perAction: pending, nothing spent.
        uint64 p1 = _pendingSwap(1, 15e8);
        _assertBal(before, "pending");
        _assertSpent(1, HBAR, 0, 0);

        // Approve executes the stored swap. The agent's spent is unchanged.
        Rev memory ap = _ready(0, T_APPROVE, abi.encode(p1));
        _expectExecuted(ap, abi.encode(uint256(30e8)));
        _reveal(ap);
        assertEq(address(account).balance, before.hbar - 15e8);
        assertEq(usdc.balanceOf(address(account)), before.usdc + 30e8);
        _assertSpent(1, HBAR, 0, 0);
        _assertNoPending(p1);

        // Expired after 3,601 seconds.
        before = _bal();
        uint64 p2 = _pendingSwap(1, 15e8);
        (, uint64 created2,) = account.pending(p2);
        Rev memory ex = _build(0, T_APPROVE, abi.encode(p2));
        _commit(ex);
        vm.warp(created2 + 3601);
        _expectRefused(ex, "approval_expired");
        _reveal(ex);
        _assertNoPending(p2);
        _assertBal(before, "expired");

        // Agent removed.
        uint64 p3 = _pendingSwap(1, 15e8);
        _removeAgent(1);
        _refuse(0, T_APPROVE, abi.encode(p3), "agent_removed");
        _assertNoPending(p3);
        _assertBal(before, "agent removed");

        // Failing swap: ActionFailed and the entry stays.
        _addAgent(2);
        uint64 p4 = _pendingSwap(2, 15e8);
        router.setMode(MockRouter.Mode.Revert);
        Rev memory fl = _ready(0, T_APPROVE, abi.encode(p4));
        _expectFailed(fl);
        _reveal(fl);
        assertEq(_index(0), fl.index + 1, "failed approve retires the key");
        (uint32 sid,, bytes memory data) = account.pending(p4);
        assertEq(sid, 2, "entry stays");
        assertEq(data, _swap(HBAR, address(usdc), 15e8, 0));
        _assertBal(before, "failed approve");

        // The owner may approve again.
        router.setMode(MockRouter.Mode.Normal);
        Rev memory again = _ready(0, T_APPROVE, abi.encode(p4));
        _expectExecuted(again, abi.encode(uint256(30e8)));
        _reveal(again);
        _assertNoPending(p4);
        _assertSpent(2, HBAR, 0, 0);
    }

    function test_over_day_limit() public {
        _addAgent(1);
        uint256[3] memory amounts = [uint256(10e8), 10e8, 5e8];
        uint256 total;
        uint64 windowStart;
        for (uint256 k = 0; k < amounts.length; k++) {
            Rev memory r = _ready(1, T_SWAP, _swap(HBAR, address(usdc), amounts[k], 0));
            if (k == 0) windowStart = uint64(block.timestamp);
            _expectExecuted(r, abi.encode(amounts[k] * 2));
            _reveal(r);
            total += amounts[k];
            _assertSpent(1, HBAR, total, windowStart);
        }
        assertEq(total, 25e8, "exactly at perDay");

        Bal memory before = _bal();
        uint64 idx = _index(1);
        _refuse(1, T_SWAP, _swap(HBAR, address(usdc), 1, 0), "over_day_limit");
        assertEq(_index(1), idx + 1, "refusal still retires the key");
        _assertSpent(1, HBAR, total, windowStart);
        _assertBal(before, "over day limit");

        Rev memory next = _build(1, T_SWAP, _swap(HBAR, address(usdc), 1e8, 0));
        _commit(next);
        vm.warp(windowStart + 86400);
        _expectExecuted(next, abi.encode(uint256(2e8)));
        _reveal(next);
        _assertSpent(1, HBAR, 1e8, windowStart + 86400);
    }

    function test_agent_cannot_act_as_owner() public {
        _addAgent(1);
        uint64 p = _pendingSwap(1, 15e8);
        Bal memory before = _bal();
        address agentAddr = _keyAddr(1, 0);

        _refuse(1, T_TRANSFER, _transfer(HBAR, agentAddr, 1e8), "not_owner");
        _refuse(1, T_TRANSFER, _transfer(address(usdc), agentAddr, 1e6), "not_owner");
        _refuse(1, T_ADD_AGENT, _addAgentData(5), "not_owner");
        _refuse(1, T_APPROVE, abi.encode(p), "not_owner");
        _refuse(1, T_ASSOCIATE, abi.encode(address(sauce)), "not_owner");

        _assertBal(before, "agent as owner");
        assertEq(agentAddr.balance, 0);
        (,,, bool ever5) = account.signers(5);
        assertFalse(ever5, "agent 5 not created");
        (uint32 sid,,) = account.pending(p);
        assertEq(sid, 1, "pending untouched");
        assertFalse(sauce.associated(address(account)), "not associated");

        // Control: the owner's Associate does take effect.
        Rev memory r = _ready(0, T_ASSOCIATE, abi.encode(address(sauce)));
        vm.expectEmit(true, true, true, false, address(account));
        emit IRotatingAccount.ActionExecuted(0, r.index, T_ASSOCIATE, r.data, "");
        _reveal(r);
        assertTrue(sauce.associated(address(account)));
    }

    function test_foreign_key_cannot_move_funds() public {
        Bal memory before = _bal();
        uint256 foreign = 0xF0E16;
        bytes memory data = _transfer(HBAR, attacker, 500e8);
        Rev memory r = _buildWith(0, 0, foreign, vm.addr(0xF0E17), T_TRANSFER, data, _salt());
        _commit(r);
        vm.warp(block.timestamp + WAIT);
        vm.expectRevert(IRotatingAccount.BadSigner.selector);
        _reveal(r);
        assertEq(_index(0), 0);
        assertEq(_key(0), _keyAddr(0, 0));

        vm.prank(attacker);
        vm.expectRevert(IRotatingAccount.OnlySelf.selector);
        account.handle(0, 0, T_TRANSFER, data);

        vm.prank(_keyAddr(0, 0));
        vm.expectRevert(IRotatingAccount.OnlySelf.selector);
        account.handle(0, 0, T_TRANSFER, data);

        assertEq(attacker.balance, 0);
        _assertBal(before, "foreign key");
    }

    function test_stage_a_reverts() public {
        // GasTooLow, then the same reveal lands with enough gas.
        Rev memory g = _ready(0, T_TRANSFER, _transfer(HBAR, bob, 1e8));
        vm.expectRevert(IRotatingAccount.GasTooLow.selector);
        account.reveal{gas: 3_000_000}(g.signerId, g.index, g.nextKey, g.actionType, g.data, g.salt, g.sig);
        assertEq(_index(0), 0);
        _reveal(g);
        assertEq(_index(0), 1);

        uint64 retiredBefore = account.retired();

        // DataTooLong, with a commit in place.
        Rev memory d = _ready(0, T_TRANSFER, new bytes(257));
        vm.expectRevert(IRotatingAccount.DataTooLong.selector);
        _reveal(d);

        // BadNextKey: zero, and the current key.
        bytes memory data = _transfer(HBAR, bob, 1e8);
        uint64 i = _index(0);
        Rev memory z = _buildWith(0, i, _pk(0, i), address(0), T_TRANSFER, data, _salt());
        _commit(z);
        Rev memory same = _buildWith(0, i, _pk(0, i), _keyAddr(0, i), T_TRANSFER, data, _salt());
        _commit(same);
        vm.warp(block.timestamp + WAIT);
        vm.expectRevert(IRotatingAccount.BadNextKey.selector);
        _reveal(z);
        vm.expectRevert(IRotatingAccount.BadNextKey.selector);
        _reveal(same);

        // BadIndex: a future index of the owner.
        Rev memory fut = _buildWith(0, i + 1, _pk(0, i + 1), _keyAddr(0, i + 2), T_TRANSFER, data, _salt());
        _commit(fut);
        vm.warp(block.timestamp + WAIT);
        vm.expectRevert(IRotatingAccount.BadIndex.selector);
        _reveal(fut);

        // Signature shapes, each committed so that only the signature is wrong.
        Rev memory base = _build(0, T_TRANSFER, data);
        bytes memory sig = base.sig;
        bytes32 rr;
        bytes32 ss;
        assembly {
            rr := mload(add(sig, 32))
            ss := mload(add(sig, 64))
        }
        uint8 v = uint8(sig[64]);
        Rev memory highS =
            _withSig(_cloneRev(base), abi.encodePacked(rr, bytes32(N - uint256(ss)), v == 27 ? uint8(28) : uint8(27)));
        assertEq(ecrecover(base.digest, v == 27 ? uint8(28) : uint8(27), rr, bytes32(N - uint256(ss))), base.key, "high s recovers");
        Rev memory v0 = _withSig(_cloneRev(base), abi.encodePacked(rr, ss, uint8(0)));
        Rev memory len64 = _withSig(_cloneRev(base), abi.encodePacked(rr, ss));
        _commit(highS);
        _commit(v0);
        _commit(len64);
        vm.warp(block.timestamp + WAIT);
        vm.expectRevert(IRotatingAccount.BadSigner.selector);
        _reveal(highS);
        vm.expectRevert(IRotatingAccount.BadSigner.selector);
        _reveal(v0);
        vm.expectRevert(IRotatingAccount.BadSigner.selector);
        _reveal(len64);

        assertEq(_index(0), i, "owner index unchanged");
        assertEq(account.retired(), retiredBefore, "retired unchanged");

        // BadIndex for a removed agent.
        _addAgent(3);
        Rev memory ag = _ready(3, T_SWAP, _swap(HBAR, address(usdc), 1e8, 0));
        _removeAgent(3);
        vm.warp(block.timestamp + WAIT);
        vm.expectRevert(IRotatingAccount.BadIndex.selector);
        _reveal(ag);
        assertEq(_index(3), 0);
    }

    function _cloneRev(Rev memory r) internal pure returns (Rev memory c) {
        c = Rev(r.signerId, r.index, r.key, r.nextKey, r.actionType, r.data, r.salt, r.sig, r.digest, r.c);
    }

    function test_never_reverts_after_rotation() public {
        // Malformed data: short, and both sides HBAR.
        Bal memory before = _bal();
        _refuse(0, T_SWAP, new bytes(127), "bad_action_data");
        _refuse(0, T_SWAP, _swap(HBAR, HBAR, 1e8, 0), "bad_action_data");
        // An address word with dirty high bits: refused or failed, never a revert.
        bytes memory dirty = abi.encodePacked(bytes32(type(uint256).max), bytes32(uint256(uint160(bob))), uint256(1e8));
        _endsAfterRotation(0, T_TRANSFER, dirty);
        _assertBal(before, "malformed");
        assertEq(bob.balance, 0);

        bytes memory buy = _swap(HBAR, address(usdc), 1e8, 0);
        bytes memory sell = _swap(address(usdc), HBAR, 1e6, 0);

        // Reverting router, both directions.
        router.setMode(MockRouter.Mode.Revert);
        _fail(0, T_SWAP, buy);
        _fail(0, T_SWAP, sell);
        assertEq(usdc.allowance(address(account), address(router)), 0, "approve undone");

        // Huge revert blob.
        router.setMode(MockRouter.Mode.HugeRevert);
        _fail(0, T_SWAP, buy);
        _fail(0, T_SWAP, sell);

        // Out of gas inside the swap.
        router.setMode(MockRouter.Mode.BurnGas);
        _fail(0, T_SWAP, buy);
        _fail(0, T_SWAP, sell);
        _assertBal(before, "hostile routers");

        // Reentrant router: it tries to land an agent's ready reveal inside the owner's swap.
        _addAgent(1);
        Rev memory inner = _ready(1, T_SWAP, _swap(HBAR, address(usdc), 1e8, 0));
        router.setReenter(
            address(account),
            abi.encodeCall(
                IRotatingAccount.reveal,
                (inner.signerId, inner.index, inner.nextKey, inner.actionType, inner.data, inner.salt, inner.sig)
            )
        );
        router.setMode(MockRouter.Mode.Reenter);
        before = _bal();
        _fail(0, T_SWAP, buy);
        assertEq(_index(1), 0, "inner reveal did not land");
        _assertSpent(1, HBAR, 0, 0);
        _assertBal(before, "reentrant router");

        // Control: the inner reveal was valid on its own.
        router.setMode(MockRouter.Mode.Normal);
        _reveal(inner);
        assertEq(_index(1), 1);
    }

    function _fail(uint32 id, uint8 t, bytes memory data) internal {
        Rev memory r = _ready(id, t, data);
        _expectFailed(r);
        _reveal(r);
        assertEq(_index(id), r.index + 1, "key retired");
        assertEq(_key(id), r.nextKey);
    }

    function _endsAfterRotation(uint32 id, uint8 t, bytes memory data) internal {
        Rev memory r = _ready(id, t, data);
        vm.recordLogs();
        _reveal(r);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool rotated;
        bool ended;
        for (uint256 k = 0; k < logs.length; k++) {
            if (logs[k].emitter != address(account)) continue;
            bytes32 t0 = logs[k].topics[0];
            if (t0 == IRotatingAccount.KeyRetired.selector) rotated = true;
            if (t0 == IRotatingAccount.ActionFailed.selector || t0 == IRotatingAccount.ActionRefused.selector) {
                assertTrue(rotated, "outcome after KeyRetired");
                ended = true;
            }
            assertTrue(t0 != IRotatingAccount.ActionExecuted.selector, "malformed data executed");
        }
        assertTrue(rotated && ended, "rotated and ended in an event");
        assertEq(_index(id), r.index + 1);
    }

    function test_refusal_reasons() public {
        _addAgent(1);

        // agent_exists: an existing id, and id 0.
        _refuse(0, T_ADD_AGENT, _addAgentData(1), "agent_exists");
        _refuse(0, T_ADD_AGENT, _addAgentData(0), "agent_exists");
        assertEq(_key(1), _keyAddr(1, 0), "agent 1 not reset");

        // unknown_agent: never added, id 0, already removed.
        _refuse(0, T_REMOVE_AGENT, abi.encode(uint32(9)), "unknown_agent");
        _refuse(0, T_REMOVE_AGENT, abi.encode(uint32(0)), "unknown_agent");
        _removeAgent(1);
        _refuse(0, T_REMOVE_AGENT, abi.encode(uint32(1)), "unknown_agent");
        // A removed id is never reused.
        _refuse(0, T_ADD_AGENT, _addAgentData(1), "agent_exists");

        // unknown_pending.
        _refuse(0, T_APPROVE, abi.encode(uint64(77)), "unknown_pending");

        // insufficient_funds.
        Bal memory before = _bal();
        _refuse(0, T_TRANSFER, _transfer(HBAR, bob, before.hbar + 1), "insufficient_funds");
        _refuse(0, T_TRANSFER, _transfer(address(usdc), bob, before.usdc + 1), "insufficient_funds");
        _refuse(0, T_SWAP, _swap(HBAR, address(usdc), before.hbar + 1, 0), "insufficient_funds");
        _refuse(0, T_SWAP, _swap(address(usdc), HBAR, before.usdc + 1, 0), "insufficient_funds");
        _assertBal(before, "insufficient funds");
        assertEq(bob.balance, 0);

        // bad_action_data.
        (IRotatingAccount.Rule memory a, IRotatingAccount.Rule memory b) = _rules();
        _refuse(0, T_TRANSFER, _transfer(HBAR, bob, 0), "bad_action_data");
        _refuse(0, T_TRANSFER, _transfer(HBAR, address(0), 1), "bad_action_data");
        _refuse(0, T_TRANSFER, _transfer(HBAR, address(account), 1), "bad_action_data");
        _refuse(0, T_TRANSFER, abi.encodePacked(_transfer(HBAR, bob, 1), uint256(0)), "bad_action_data");
        _refuse(0, T_SWAP, _swap(address(usdc), address(sauce), 1, 0), "bad_action_data");
        _refuse(0, T_SWAP, _swap(HBAR, address(usdc), 0, 0), "bad_action_data");
        _refuse(0, T_ADD_AGENT, abi.encode(uint32(7), address(0), a, b), "bad_action_data");
        _refuse(0, T_ADD_AGENT, abi.encode(uint32(7), _keyAddr(7, 0), a, a), "bad_action_data");
        _refuse(0, T_ADD_AGENT, abi.encode(uint32(7), _keyAddr(7, 0), b, b), "bad_action_data");
        _refuse(0, T_REMOVE_AGENT, new bytes(31), "bad_action_data");
        _refuse(0, T_APPROVE, new bytes(64), "bad_action_data");
        _refuse(0, T_ASSOCIATE, new bytes(0), "bad_action_data");
        (,,, bool ever7) = account.signers(7);
        assertFalse(ever7, "agent 7 not created");
        _assertBal(before, "bad data");

        // unknown_action.
        _refuse(0, 5, abi.encode(uint256(1)), "unknown_action");
        _refuse(0, 0, "", "unknown_action");
    }
}
