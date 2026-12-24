// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

import {ISemaphore} from "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import {Base} from "./Base.t.sol";
import {PayungPool} from "../src/PayungPool.sol";

/// @notice Gladi di jaringan utama dengan uang sekecil mungkin: satu tiket, modal $60, dan tidak ada
/// harga yang dikirim. Premi harus kembali lewat bukti, lalu semua modal bisa ditarik lagi.
contract RehearsalTest is Base {
    function test_SmallestMainnetRoundReturnsEverything() public {
        vm.chainId(56);
        pool = new PayungPool(usdt, semaphore, prices, owner, PayungPool.Schedule(1 hours, 7 days));
        usdt.mint(address(pool), 60e18);
        vm.prank(owner);
        uint256 id = pool.openBatch(PREMIUM, 1 hours, 1);

        // Layanan tukar mengirim USDT ke kotak yang kontraknya belum ada.
        uint256[] memory mine = _realTickets("gladi", 1);
        PayungPool.Order memory o = _order(mine);
        assertEq(pool.boxAddress(o).code.length, 0);
        _pay(o);
        vm.prank(anyone);
        pool.activate(id, o);

        vm.prank(owner);
        vm.expectRevert(PayungPool.Locked.selector);
        pool.withdraw(owner, 30e18 + 1);

        vm.warp(pool.getBatch(id).saleEndsAt + 1 days + 1); // 25 jam setelah dibuka
        vm.prank(anyone);
        pool.refundStuckBatch(id);

        address fresh = makeAddr("alamat baru");
        ISemaphore.SemaphoreProof memory proof = _proof("gladi", 0, id, fresh, address(0), 0, mine);
        vm.prank(anyone);
        pool.claim(id, fresh, address(0), 0, proof);
        assertEq(usdt.balanceOf(fresh), PREMIUM);

        vm.prank(owner);
        pool.withdraw(owner, 60e18);
        assertEq(usdt.balanceOf(address(pool)), 0);
    }

    function test_OneDollarLessIsNotEnoughCapital() public {
        vm.chainId(56);
        pool = new PayungPool(usdt, semaphore, prices, owner, PayungPool.Schedule(1 hours, 7 days));
        usdt.mint(address(pool), 59e18);
        vm.prank(owner);
        uint256 id = pool.openBatch(PREMIUM, 1 hours, 1);
        PayungPool.Order memory o = _order(_fake(1, 1));
        _pay(o);
        vm.expectRevert(PayungPool.NotEnoughReserve.selector);
        pool.activate(id, o);
    }
}
