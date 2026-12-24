// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

import {Base} from "./Base.t.sol";
import {ISemaphore} from "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import {PayungPool} from "../src/PayungPool.sol";

/// Semua tes di sini memakai bukti Semaphore asli.
contract ClaimTest is Base {
    address to = makeAddr("penerima baru");
    uint256[] a;
    uint256[] all;
    uint256 id;

    function setUp() public override {
        super.setUp();
        id = _open();
        a = _realTickets("a", 5);
        uint256[] memory b = _realTickets("b", 1);
        _buy(id, a);
        _buy(id, b);
        for (uint256 i; i < 5; ++i) {
            all.push(a[i]);
        }
        all.push(b[0]);
    }

    function _finish(uint256 endPrice) internal returns (uint256 payout) {
        _start(id, P0, P0);
        _settle(id, endPrice);
        return pool.getBatch(id).payout;
    }

    function test_AllTicketsArePaidOnce() public {
        uint256 payout = _finish(500e8);
        assertApproxEqAbs(payout, 11.5068e18, 0.001e18);
        for (uint256 i; i < 6; ++i) {
            address t = address(uint160(0x1000 + i));
            ISemaphore.SemaphoreProof memory p = _proof(i < 5 ? "a" : "b", i % 5, id, t, address(0), 0, all);
            pool.claim(id, t, address(0), 0, p);
            assertEq(usdt.balanceOf(t), payout);
        }
        assertEq(pool.owed(), pool.fees());
        assertEq(pool.reserved(), 0);
    }

    function test_TicketCannotBeUsedTwice() public {
        _finish(500e8);
        ISemaphore.SemaphoreProof memory p = _proof("a", 0, id, to, address(0), 0, all);
        pool.claim(id, to, address(0), 0, p);
        vm.expectRevert(PayungPool.TicketAlreadyUsed.selector);
        pool.claim(id, to, address(0), 0, p);

        address other = makeAddr("lain");
        p = _proof("a", 0, id, other, address(0), 0, all);
        vm.expectRevert(PayungPool.TicketAlreadyUsed.selector);
        pool.claim(id, other, address(0), 0, p);
    }

    function test_RecipientRelayerAndFeeAreBound() public {
        uint256 payout = _finish(500e8);
        address relayer = makeAddr("relayer");
        ISemaphore.SemaphoreProof memory p = _proof("a", 1, id, to, relayer, 0.1e18, all);
        vm.expectRevert(PayungPool.WrongProofTarget.selector);
        pool.claim(id, anyone, relayer, 0.1e18, p);
        vm.expectRevert(PayungPool.WrongProofTarget.selector);
        pool.claim(id, to, anyone, 0.1e18, p);
        vm.expectRevert(PayungPool.WrongProofTarget.selector);
        pool.claim(id, to, relayer, 1e18, p);
        pool.claim(id, to, relayer, 0.1e18, p);
        assertEq(usdt.balanceOf(to), payout - 0.1e18);
        assertEq(usdt.balanceOf(relayer), 0.1e18);
    }

    function test_ChangingProofMessageFails() public {
        _finish(500e8);
        ISemaphore.SemaphoreProof memory p = _proof("a", 0, id, to, address(0), 0, all);
        p.message = pool.claimMessage(anyone, address(0), 0);
        vm.expectRevert(PayungPool.InvalidProof.selector);
        pool.claim(id, anyone, address(0), 0, p);
    }

    /// Angka yang sama di lingkaran bilangan pembuktian (n + r) tidak boleh dihitung sebagai tiket baru.
    function test_AliasedNullifierCannotDoubleSpend() public {
        _finish(500e8);
        ISemaphore.SemaphoreProof memory p = _proof("a", 0, id, to, address(0), 0, all);
        pool.claim(id, to, address(0), 0, p);
        uint256 r = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
        for (uint256 k; k < 4; ++k) {
            p.nullifier += r;
            vm.expectRevert(PayungPool.InvalidProof.selector);
            pool.claim(id, to, address(0), 0, p);
        }
    }

    /// Bukti Groth16 bisa diubah bentuknya tanpa merusak isinya. Tanda sudah dipakai harus tetap sama.
    function test_MalleatedProofCannotDoubleSpend() public {
        _finish(500e8);
        ISemaphore.SemaphoreProof memory p = _proof("a", 0, id, to, address(0), 0, all);
        uint256 q = 21888242871839275222246405745257275088696311157297823662689037894645226208583;
        ISemaphore.SemaphoreProof memory m = abi.decode(abi.encode(p), (ISemaphore.SemaphoreProof));
        m.points[1] = q - m.points[1]; // -A
        m.points[4] = q - m.points[4]; // -B
        m.points[5] = q - m.points[5];
        assertTrue(semaphore.verifyProof(pool.getBatch(id).groupId, m), "bentuk lain tetap sah");
        pool.claim(id, to, address(0), 0, p);
        vm.expectRevert(PayungPool.TicketAlreadyUsed.selector);
        pool.claim(id, to, address(0), 0, m);
    }

    /// Penerima ongkos yang jahat tidak bisa menghanguskan tiket.
    function test_FailedPayoutKeepsTheTicket() public {
        uint256 payout = _finish(500e8);
        ISemaphore.SemaphoreProof memory p = _proof("a", 0, id, to, address(0), 1e18, all);
        vm.expectRevert(); // ongkos ke alamat nol ditolak token
        pool.claim(id, to, address(0), 1e18, p);
        p = _proof("a", 0, id, to, address(0), 0, all);
        pool.claim(id, to, address(0), 0, p);
        assertEq(usdt.balanceOf(to), payout);
    }

    function test_ProofBurnedOnSemaphoreStillPays() public {
        uint256 payout = _finish(500e8);
        ISemaphore.SemaphoreProof memory p = _proof("a", 2, id, to, address(0), 0, all);
        vm.prank(anyone);
        semaphore.validateProof(pool.getBatch(id).groupId, p);
        pool.claim(id, to, address(0), 0, p);
        assertEq(usdt.balanceOf(to), payout);
    }

    function test_OutsiderCannotClaim() public {
        _finish(500e8);
        uint256[] memory fakeGroup = _realTickets("orang luar", 2);
        ISemaphore.SemaphoreProof memory p = _proof("orang luar", 0, id, to, address(0), 0, fakeGroup);
        vm.expectRevert(ISemaphore.Semaphore__MerkleTreeRootIsNotPartOfTheGroup.selector);
        pool.claim(id, to, address(0), 0, p);
    }

    function test_ProofFromAnotherBatchFails() public {
        _finish(500e8);
        uint256 id2 = _open();
        _buy(id2, a);
        _start(id2, P0, P0);
        _settle(id2, 500e8);
        ISemaphore.SemaphoreProof memory p = _proof("a", 0, id, to, address(0), 0, all);
        vm.expectRevert(PayungPool.WrongProofTarget.selector);
        pool.claim(id2, to, address(0), 0, p);
    }

    function test_CancelledBatchReturnsPremium() public {
        _start(id, P0, P0 * 111 / 100);
        assertEq(uint8(pool.getBatch(id).state), uint8(PayungPool.State.Refunded));
        pool.claim(id, to, address(0), 0, _proof("b", 0, id, to, address(0), 0, all));
        assertEq(usdt.balanceOf(to), PREMIUM);
    }

    function test_PausingAndOwnerCannotBlockClaims() public {
        uint256 payout = _finish(500e8);
        vm.startPrank(owner);
        pool.setSalesPaused(true);
        pool.withdraw(owner, pool.freeFunds());
        vm.stopPrank();
        pool.claim(id, to, address(0), 0, _proof("a", 3, id, to, address(0), 0, all));
        assertEq(usdt.balanceOf(to), payout);
    }

    function test_ClaimWindow() public {
        _finish(500e8);
        ISemaphore.SemaphoreProof memory p = _proof("a", 0, id, to, address(0), 0, all);
        vm.expectRevert(PayungPool.TooEarly.selector);
        pool.expire(id);
        vm.warp(pool.getBatch(id).claimEndsAt + 1);
        vm.expectRevert(PayungPool.TooLate.selector);
        pool.claim(id, to, address(0), 0, p);
        pool.expire(id);
        assertEq(pool.owed(), pool.fees());
        vm.expectRevert(PayungPool.NothingToPay.selector);
        pool.expire(id);
    }

    /// Rombongan yang masih dijual atau berjalan tidak bisa dihanguskan, selama apa pun menunggu.
    function test_RunningBatchCannotExpire() public {
        uint256 day = block.timestamp;
        vm.warp(day + 365 days);
        vm.expectRevert(PayungPool.WrongState.selector);
        pool.expire(id);
        vm.warp(day);
        _start(id, P0, P0);
        vm.warp(day + 365 days);
        vm.expectRevert(PayungPool.WrongState.selector);
        pool.expire(id);
    }

    /// Rombongan batal juga punya jendela 30 hari, sampai detik terakhir.
    function test_RefundedBatchExpiresAfterLastSecond() public {
        _start(id, P0, P0 * 111 / 100);
        uint256 end = pool.getBatch(id).claimEndsAt;
        vm.warp(end);
        vm.expectRevert(PayungPool.TooEarly.selector);
        pool.expire(id);
        vm.warp(end + 1);
        pool.expire(id);
        assertEq(pool.owed(), pool.fees());
    }

    /// Detik terakhir masih boleh, dan ongkos paling besar sama dengan seluruh ganti rugi.
    function test_LastSecondAndLargestFee() public {
        uint256 payout = _finish(500e8);
        address relayer = makeAddr("relayer");
        vm.warp(pool.getBatch(id).claimEndsAt);
        ISemaphore.SemaphoreProof memory p = _proof("a", 2, id, to, relayer, payout + 1, all);
        vm.expectRevert(PayungPool.NothingToPay.selector);
        pool.claim(id, to, relayer, payout + 1, p);
        p = _proof("a", 2, id, to, relayer, payout, all);
        pool.claim(id, to, relayer, payout, p);
        assertEq(usdt.balanceOf(relayer), payout);
    }

    function test_NothingToClaimWhenPriceHolds() public {
        _finish(P0);
        ISemaphore.SemaphoreProof memory p;
        vm.expectRevert(PayungPool.NothingToPay.selector);
        pool.claim(id, to, address(0), 0, p);
    }
}
