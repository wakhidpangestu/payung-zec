// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

import {Base} from "./Base.t.sol";
import {ISemaphore} from "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import {PayungPool} from "../src/PayungPool.sol";
import {TestnetDesk, TestUSDT} from "../src/TestnetDesk.sol";

contract TestnetDeskTest is Base {
    TestnetDesk desk;
    TestUSDT money;

    function setUp() public override {
        super.setUp();
        money = new TestUSDT();
        desk = new TestnetDesk(money, semaphore);
        pool = desk.pool();
    }

    /// Satu putaran penuh persis seperti yang dijalankan web: beli, selesaikan, klaim dengan bukti asli.
    function test_FullRoundByStrangers() public {
        uint256[] memory c = _realTickets("meja", 5);
        vm.prank(makeAddr("pembeli"));
        uint256 id = desk.buy(_order(c));
        vm.prank(makeAddr("pembeli lain"));
        assertEq(desk.buy(_order(_fake(9, 10))), id, "ikut rombongan yang sama");

        vm.expectRevert(PayungPool.TooEarly.selector);
        desk.finish(id, 430e8);
        vm.warp(block.timestamp + 3 minutes);
        vm.prank(anyone);
        desk.finish(id, 430e8);

        address to = makeAddr("alamat baru");
        uint256[] memory members = pool.getCommitments(id);
        ISemaphore.SemaphoreProof memory p = _proof("meja", 3, id, to, address(0), 0, members);
        pool.claim(id, to, address(0), 0, p);
        assertEq(money.balanceOf(to), pool.payoutFor(728.3e8, 430e8));
        assertGt(money.balanceOf(to), 20e18);
    }

    function test_AbandonedBatchesCanBeClosedAndSalesGoOn() public {
        uint256 id = desk.buy(_order(_fake(1, 1)));
        vm.warp(block.timestamp + 2 days);
        assertEq(desk.buy(_order(_fake(2, 1))), id + 1);
        desk.finish(id, 1);
        assertEq(uint8(pool.getBatch(id).state), uint8(PayungPool.State.Refunded));
        vm.warp(block.timestamp + 2 minutes);
        vm.expectRevert(PayungPool.TooEarly.selector);
        desk.finish(id + 1, 1);
    }

    function test_CapitalGrowsWithDemand() public {
        for (uint256 i; i < 3; ++i) desk.buy(_order(_fake(i, 10)));
        assertEq(pool.reserved(), 900e18);
        assertGe(money.balanceOf(address(pool)), pool.reserved() + pool.owed());

        vm.expectRevert(PayungPool.SoldOut.selector);
        desk.buy(_order(_fake(3, 5))); // 32 tiket sirkuit web sudah penuh
        vm.warp(block.timestamp + 1 minutes);
        assertEq(desk.buy(_order(_fake(4, 5))), 2, "rombongan berikutnya langsung dibuka");
    }

    function test_NothingFakeOnMainnet() public {
        vm.chainId(56);
        vm.expectRevert("testnet only");
        new TestUSDT();
        vm.expectRevert("testnet only");
        new TestnetDesk(money, semaphore);
    }
}
