// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

import {Base} from "./Base.t.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {LeafAlreadyExists} from "@zk-kit/lean-imt.sol/InternalLeanIMT.sol";
import {ISemaphore} from "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import {PayungPool} from "../src/PayungPool.sol";
import {PayBox} from "../src/PayBox.sol";

contract PoolTest is Base {
    // --- pembelian ---

    function test_MoneyArrivesBeforeBoxExists() public {
        uint256 id = _open();
        PayungPool.Order memory o = _order(_fake(1, 5));
        _pay(o);
        assertEq(pool.boxAddress(o).code.length, 0);
        pool.activate(id, o);
        assertEq(pool.getBatch(id).tickets, 5);
        assertEq(pool.reserved(), 150e18);
        assertEq(pool.owed(), PREMIUM * 5);
        assertEq(usdt.balanceOf(pool.boxAddress(o)), 0);
    }

    function test_UnpaidOrUnderpaidOrderFails() public {
        uint256 id = _open();
        PayungPool.Order memory o = _order(_fake(1, 1));
        vm.expectRevert();
        pool.activate(id, o);
        usdt.mint(pool.boxAddress(o), PREMIUM - 1);
        vm.expectRevert();
        pool.activate(id, o);
        assertEq(pool.owed() + pool.reserved(), 0);
    }

    function test_ChangingAnyOrderFieldChangesTheBox() public view {
        PayungPool.Order memory o = _order(_fake(1, 1));
        address box = pool.boxAddress(o);
        o.maxPremium++;
        assertNotEq(pool.boxAddress(o), box);
        o = _order(_fake(1, 1));
        o.expiresAt++;
        assertNotEq(pool.boxAddress(o), box);
        o = _order(_fake(1, 1));
        o.refundKey = address(1);
        assertNotEq(pool.boxAddress(o), box);
        assertNotEq(pool.boxAddress(_order(_fake(2, 1))), box);
    }

    /// Orang iseng menyalin kode tiket dari transaksi yang belum masuk lalu membelinya lebih dulu.
    function test_CopiedTicketCodeOnlyDelaysTheVictim() public {
        uint256 id = _open();
        uint256[] memory c = _fake(1, 5);
        PayungPool.Order memory victim = _order(c);
        _pay(victim);

        uint256[] memory copied = new uint256[](1);
        copied[0] = c[2];
        PayungPool.Order memory thief = _order(copied);
        thief.refundKey = address(0xBAD);
        _pay(thief);
        pool.activate(id, thief);

        vm.expectRevert(LeafAlreadyExists.selector);
        pool.activate(id, victim);
        assertEq(pool.getBatch(id).tickets, 1);

        address to = makeAddr("korban");
        pool.refundBox(victim, to, _signRefund(victim, to));
        assertEq(usdt.balanceOf(to), PREMIUM * 5);
    }

    function test_BadTicketCodesFail() public {
        uint256 id = _open();
        uint256[] memory c = _fake(1, 5);
        c[4] = c[0];
        PayungPool.Order memory o = _order(c);
        _pay(o);
        vm.expectRevert(LeafAlreadyExists.selector);
        pool.activate(id, o);
        c = new uint256[](1);
        o = _order(c);
        _pay(o);
        vm.expectRevert();
        pool.activate(id, o);
    }

    function test_OnlyStandardPacks() public {
        uint256 id = _open();
        for (uint256 n; n < 12; ++n) {
            if (n == 1 || n == 5 || n == 10) continue;
            PayungPool.Order memory o = _order(_fake(n, n));
            _pay(o);
            vm.expectRevert(PayungPool.BadPack.selector);
            pool.activate(id, o);
        }
    }

    function test_BuyerLimitsAreRespected() public {
        vm.prank(owner);
        uint256 id = pool.openBatch(3.01e18, 1 days, 100);
        PayungPool.Order memory o = _order(_fake(1, 1));
        usdt.mint(pool.boxAddress(o), 5e18);
        vm.expectRevert(PayungPool.PremiumTooHigh.selector);
        pool.activate(id, o);

        o.maxPremium = 4e18;
        o.expiresAt = uint64(block.timestamp);
        usdt.mint(pool.boxAddress(o), 5e18);
        vm.warp(block.timestamp + 1);
        vm.expectRevert(PayungPool.TooLate.selector);
        pool.activate(id, o);
    }

    function test_LatePaymentCanJoinTheNextBatch() public {
        uint256 id = _open();
        PayungPool.Order memory o = _order(_fake(1, 1));
        _pay(o);
        vm.warp(pool.getBatch(id).saleEndsAt);
        vm.expectRevert(PayungPool.TooLate.selector);
        pool.activate(id, o);
        uint256 id2 = _open();
        pool.activate(id2, o);
        assertEq(pool.getBatch(id2).tickets, 1);
    }

    function test_SaleCaps() public {
        vm.prank(owner);
        uint256 id = pool.openBatch(PREMIUM, 1 days, 5);
        _buy(id, _fake(1, 5));
        PayungPool.Order memory o = _order(_fake(2, 1));
        _pay(o);
        vm.expectRevert(PayungPool.SoldOut.selector);
        pool.activate(id, o);
    }

    function test_AtMostHalfOfCapitalIsUsed() public {
        vm.prank(owner);
        pool.withdraw(owner, 1880e18); // sisa $120
        uint256 id = _open();
        _buy(id, _fake(1, 1));
        _buy(id, _fake(2, 1)); // $60 dari $120
        PayungPool.Order memory o = _order(_fake(3, 1));
        _pay(o);
        vm.expectRevert(PayungPool.NotEnoughReserve.selector);
        pool.activate(id, o);
    }

    // --- pengembalian isi kotak ---

    function test_RefundNeedsTheOrderKey() public {
        PayungPool.Order memory o = _order(_fake(1, 1));
        _pay(o);
        address to = makeAddr("pembeli");
        bytes memory sig = _signRefund(o, to);
        vm.expectRevert(PayungPool.BadSignature.selector);
        pool.refundBox(o, anyone, sig);
        vm.prank(owner);
        pool.setSalesPaused(true);
        pool.refundBox(o, to, sig);
        assertEq(usdt.balanceOf(to), PREMIUM);
        vm.expectRevert(PayungPool.NothingToPay.selector);
        pool.refundBox(o, to, sig);
    }

    function test_OverpaymentStaysRefundable() public {
        uint256 id = _open();
        PayungPool.Order memory o = _order(_fake(1, 1));
        _pay(o);
        usdt.mint(pool.boxAddress(o), 1e18);
        pool.activate(id, o);
        address to = makeAddr("pembeli");
        pool.refundBox(o, to, _signRefund(o, to));
        assertEq(usdt.balanceOf(to), 1e18);
    }

    /// Temuan audit M-1: dulu uang lebih bisa dipakai orang lain untuk membeli tiket lagi di rombongan berikutnya.
    function test_OverpaymentCannotBuyTwice() public {
        uint256 id = _open();
        PayungPool.Order memory o = _order(_fake(1, 1));
        _pay(o);
        _pay(o);
        pool.activate(id, o);
        assertTrue(pool.orderUsed(pool.orderSalt(o)));
        vm.warp(pool.getBatch(id).saleEndsAt);
        uint256 id2 = _open();
        vm.prank(anyone);
        vm.expectRevert(PayungPool.OrderAlreadyUsed.selector);
        pool.activate(id2, o);
        address to = makeAddr("pembeli");
        pool.refundBox(o, to, _signRefund(o, to));
        assertEq(usdt.balanceOf(to), PREMIUM);
    }

    function test_CommitmentsCanBeReadWithoutLogs() public {
        uint256 id = _open();
        uint256[] memory a = _fake(1, 5);
        _buy(id, a);
        _buy(id, _fake(2, 1));
        uint256[] memory all = pool.getCommitments(id);
        assertEq(all.length, 6);
        assertEq(all[4], a[4]);
        assertEq(all[5], _fake(2, 1)[0]);
    }

    function test_MainnetScheduleCannotBeShortened() public {
        vm.chainId(56);
        vm.expectRevert(PayungPool.BadTerms.selector);
        new PayungPool(usdt, semaphore, prices, owner, PayungPool.Schedule(1 hours, 6 days));
        vm.expectRevert(PayungPool.BadTerms.selector);
        new PayungPool(usdt, semaphore, prices, owner, PayungPool.Schedule(2 minutes, 7 days));
        new PayungPool(usdt, semaphore, prices, owner, PayungPool.Schedule(1 hours, 7 days));
        vm.chainId(97);
        vm.expectRevert(PayungPool.BadTerms.selector);
        new PayungPool(usdt, semaphore, prices, owner, PayungPool.Schedule(0, 7 days));
        vm.expectRevert(PayungPool.BadTerms.selector);
        new PayungPool(usdt, semaphore, prices, owner, PayungPool.Schedule(25 hours, 7 days));
        vm.expectRevert(PayungPool.BadTerms.selector);
        new PayungPool(usdt, semaphore, prices, owner, PayungPool.Schedule(1 hours, 0));
    }

    /// Batas-batas persis, supaya kesalahan satu detik atau satu satuan langsung ketahuan.
    function test_ExactLimitsAreAllowed() public {
        new PayungPool(usdt, semaphore, prices, owner, PayungPool.Schedule(1 days, 1));
        vm.prank(owner);
        uint256 id = pool.openBatch(PREMIUM, 1 hours, 100);
        PayungPool.Order memory o = _order(_fake(1, 1));
        o.expiresAt = uint64(block.timestamp);
        o.maxPremium = PREMIUM;
        _pay(o);
        pool.activate(id, o);
        assertEq(pool.getBatch(id).tickets, 1);
    }

    function test_PricesAreAcceptedUntilTheLastSecond() public {
        uint256 id = _open();
        _buy(id, _fake(1, 1));
        PayungPool.Batch memory b = pool.getBatch(id);
        prices.set(b.openedAt, P0);
        prices.set(b.saleEndsAt, P0);
        prices.set(b.saleEndsAt + 7 days, P0 / 2);
        vm.warp(b.saleEndsAt + 1 days);
        pool.start(id, none, none);
        vm.warp(b.saleEndsAt + 14 days);
        pool.settle(id, none);
        assertEq(pool.getBatch(id).payout, 30e18);
    }

    function test_PauseStopsNewBatches() public {
        vm.startPrank(owner);
        pool.setSalesPaused(true);
        vm.expectRevert(PayungPool.SalesArePaused.selector);
        pool.openBatch(PREMIUM, 1 days, 1);
        pool.setSalesPaused(false);
        pool.openBatch(PREMIUM, 1 days, 1);
        vm.stopPrank();
    }

    /// Premi yang belum pasti dan ganti rugi yang belum diambil bukan modal.
    function test_CustomerMoneyIsNotCapital() public {
        uint256 id = _open();
        vm.prank(owner);
        pool.withdraw(owner, 1400e18); // sisa modal $600: cukup untuk 10 tiket saja
        _buy(id, _fake(1, 5));
        _buy(id, _fake(2, 5));
        PayungPool.Order memory o = _order(_fake(3, 1));
        _pay(o);
        usdt.mint(address(pool), 60e18 - 1); // kurang satu satuan terkecil
        vm.expectRevert(PayungPool.NotEnoughReserve.selector);
        pool.activate(id, o);
        usdt.mint(address(pool), 1);
        pool.activate(id, o);
    }

    function test_BoxOnlyObeysPool() public {
        PayBox box = new PayBox();
        vm.prank(anyone);
        vm.expectRevert(PayBox.NotPool.selector);
        box.sweep(usdt, anyone, 0);
    }

    // --- hak pemilik ---

    function test_OwnerCannotTouchCustomerMoney() public {
        uint256 id = _open();
        _buy(id, _fake(1, 10));
        uint256 free = pool.freeFunds();
        assertEq(free, 1700e18);
        vm.startPrank(owner);
        vm.expectRevert(PayungPool.Locked.selector);
        pool.withdraw(owner, free + 1);
        pool.withdraw(owner, free);
        vm.expectRevert(PayungPool.Locked.selector);
        pool.renounceOwnership();
        vm.stopPrank();
    }

    function test_OnlyOwnerFunctions() public {
        vm.startPrank(anyone);
        bytes memory err = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, anyone);
        vm.expectRevert(err);
        pool.openBatch(PREMIUM, 1 days, 1);
        vm.expectRevert(err);
        pool.withdraw(anyone, 1);
        vm.expectRevert(err);
        pool.withdrawFees(anyone);
        vm.expectRevert(err);
        pool.setSalesPaused(true);
        vm.stopPrank();
    }

    function test_BatchTermsAreBounded() public {
        vm.startPrank(owner);
        vm.expectRevert(PayungPool.BadTerms.selector);
        pool.openBatch(0.4e18, 1 days, 1);
        vm.expectRevert(PayungPool.BadTerms.selector);
        pool.openBatch(20.1e18, 1 days, 1);
        vm.expectRevert(PayungPool.BadTerms.selector);
        pool.openBatch(PREMIUM, 1 days, 0);
        vm.expectRevert(PayungPool.BadTerms.selector);
        pool.openBatch(PREMIUM, 59 minutes, 1);
        vm.expectRevert(PayungPool.BadTerms.selector);
        pool.openBatch(PREMIUM, 25 hours, 1);
        pool.openBatch(PREMIUM, 1 days, 1);
        vm.expectRevert(PayungPool.TooEarly.selector);
        pool.openBatch(PREMIUM, 1 days, 1);
        vm.stopPrank();
    }

    function test_PauseStopsOnlySales() public {
        uint256 id = _open();
        _buy(id, _fake(1, 1));
        vm.prank(owner);
        pool.setSalesPaused(true);
        PayungPool.Order memory o = _order(_fake(2, 1));
        _pay(o);
        vm.expectRevert(PayungPool.SalesArePaused.selector);
        pool.activate(id, o);
        _start(id, P0, P0);
        _settle(id, 100e8);
        assertEq(pool.getBatch(id).payout, 30e18);
    }

    // --- waktu dan harga ---

    function test_Lifecycle() public {
        uint256 id = _open();
        _buy(id, _fake(1, 10));
        vm.expectRevert(PayungPool.TooEarly.selector);
        pool.start(id, none, none);
        vm.expectRevert(PayungPool.WrongState.selector);
        pool.settle(id, none);
        _start(id, P0, P0);
        assertEq(pool.fees(), PREMIUM);
        assertEq(pool.owed(), PREMIUM);
        vm.expectRevert(PayungPool.WrongState.selector);
        pool.start(id, none, none);
        vm.expectRevert(PayungPool.TooEarly.selector);
        pool.settle(id, none);
        _settle(id, 100e8);
        assertEq(pool.getBatch(id).endPrice, 100e8);
        assertEq(pool.owed(), 300e18 + PREMIUM);
        assertEq(pool.reserved(), 0);
        vm.prank(owner);
        pool.withdrawFees(owner);
        assertEq(usdt.balanceOf(owner), PREMIUM);
        assertEq(pool.owed(), 300e18);
        vm.expectRevert(PayungPool.WrongState.selector);
        pool.settle(id, none);
        vm.expectRevert(PayungPool.WrongState.selector);
        pool.refundStuckBatch(id);
    }

    function test_TenPercentRuleBothWays() public {
        uint256[4] memory startPrices = [P0 * 110 / 100, P0 * 90 / 100, P0 * 110 / 100 + 1, P0 * 90 / 100 - 1];
        for (uint256 i; i < 4; ++i) {
            uint256 id = _open();
            _buy(id, _fake(i, 1));
            _start(id, P0, startPrices[i]);
            PayungPool.State want = i < 2 ? PayungPool.State.Active : PayungPool.State.Refunded;
            assertEq(uint8(pool.getBatch(id).state), uint8(want));
        }
    }

    function test_EmptyBatchJustCloses() public {
        uint256 id = _open();
        _start(id, P0, P0);
        assertEq(uint8(pool.getBatch(id).state), uint8(PayungPool.State.Refunded));
        assertEq(pool.owed() + pool.reserved(), 0);
    }

    function test_NoStartPriceReturnsPremium() public {
        uint256 id = _open();
        _buy(id, _fake(1, 5));
        uint256 limit = pool.getBatch(id).saleEndsAt + 1 days;
        vm.warp(limit);
        vm.expectRevert(PayungPool.TooEarly.selector);
        pool.refundStuckBatch(id);
        vm.warp(limit + 1);
        vm.expectRevert(PayungPool.TooLate.selector);
        pool.start(id, none, none);
        pool.refundStuckBatch(id);
        assertEq(pool.getBatch(id).payout, PREMIUM);
        assertEq(pool.owed(), PREMIUM * 5);
        assertEq(pool.reserved(), 0);
    }

    function test_NoEndPriceReturnsPremiumFromReserve() public {
        uint256 id = _open();
        _buy(id, _fake(1, 5));
        _start(id, P0, P0);
        vm.startPrank(owner);
        pool.withdrawFees(owner);
        pool.withdraw(owner, pool.freeFunds());
        vm.stopPrank();
        uint256 limit = pool.getBatch(id).saleEndsAt + 7 days + 7 days;
        vm.warp(limit);
        vm.expectRevert(PayungPool.TooEarly.selector);
        pool.refundStuckBatch(id);
        vm.warp(limit + 1);
        vm.expectRevert(PayungPool.TooLate.selector);
        pool.settle(id, none);
        pool.refundStuckBatch(id);
        assertEq(pool.owed(), PREMIUM * 5);
        assertGe(usdt.balanceOf(address(pool)), pool.owed());
    }

    function test_KnownPayouts() public view {
        assertEq(pool.payoutFor(730e8, 584e8), 0);
        assertEq(pool.payoutFor(730e8, 365e8), 30e18);
        assertEq(pool.payoutFor(100e8, 75e8), 5e18);
        assertEq(pool.payoutFor(730e8, 1), 30e18);
        assertApproxEqAbs(pool.payoutFor(609.69e8, 389.43e8), 16.13e18, 0.01e18);
    }

    function testFuzz_Payout(uint256 p0, uint256 p1) public view {
        p0 = bound(p0, 1e6, 1e14);
        p1 = bound(p1, 1, 1e14);
        uint256 pay = pool.payoutFor(p0, p1);
        assertLe(pay, 30e18);
        if (p1 * 100 >= p0 * 80) assertEq(pay, 0);
        if (p1 * 2 <= p0) assertEq(pay, 30e18);
        if (p1 > 1) assertGe(pool.payoutFor(p0, p1 - 1), pay);
    }

    function test_StrayBnbIsRejected() public {
        vm.deal(anyone, 1 ether);
        vm.prank(anyone);
        (bool ok,) = address(pool).call{value: 1}("");
        assertFalse(ok);
    }
}
