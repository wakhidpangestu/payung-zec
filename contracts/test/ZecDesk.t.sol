// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

import {Base} from "./Base.t.sol";
import {ISemaphore} from "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import {PayungPool} from "../src/PayungPool.sol";
import {TestUSDT} from "../src/TestnetDesk.sol";
import {ZecDesk} from "../src/ZecDesk.sol";

contract ZecDeskTest is Base {
    uint256 constant WATCHER_PK = 0xA11CE;
    bytes constant ZEC_KEY = hex"0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
    bytes32 constant TXID = keccak256("transaksi zcash");
    ZecDesk desk;
    TestUSDT money;

    function setUp() public override {
        super.setUp();
        money = new TestUSDT();
        desk = new ZecDesk(money, semaphore, vm.addr(WATCHER_PK), ZEC_KEY);
        pool = desk.pool();
    }

    function _sign(uint256 pk, PayungPool.Order memory o, bytes32 txid, uint64 zats) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, desk.paymentDigest(pool.orderSalt(o), txid, zats));
        return abi.encodePacked(r, s, v);
    }

    function _payZec(PayungPool.Order memory o) internal returns (uint256) {
        uint64 zats = desk.zecPrice(o.commitments.length);
        bytes memory sig = _sign(WATCHER_PK, o, TXID, zats);
        vm.expectEmit(address(desk));
        emit ZecDesk.PaidWithZec(1, pool.orderSalt(o), TXID, zats);
        vm.prank(anyone);
        return desk.buyWithZec(o, TXID, zats, sig);
    }

    function test_ZecPaymentBecomesTicketAndPaysOut() public {
        uint256[] memory c = _realTickets("zec", 1);
        PayungPool.Order memory o = _order(c);
        uint256 id = _payZec(o);
        assertEq(pool.getBatch(id).tickets, 1);

        vm.warp(block.timestamp + 3 minutes);
        desk.finish(id, 430e8);
        address to = makeAddr("alamat baru");
        ISemaphore.SemaphoreProof memory p = _proof("zec", 0, id, to, address(0), 0, c);
        pool.claim(id, to, address(0), 0, p);
        assertEq(money.balanceOf(to), pool.payoutFor(728.3e8, 430e8));
    }

    function test_OnePaymentMakesOneTicketOnly() public {
        PayungPool.Order memory o = _order(_fake(1, 5));
        uint64 zats = desk.zecPrice(5);
        bytes memory sig = _sign(WATCHER_PK, o, TXID, zats);
        desk.buyWithZec(o, TXID, zats, sig);
        vm.expectRevert(PayungPool.OrderAlreadyUsed.selector);
        desk.buyWithZec(o, TXID, zats, sig);
        PayungPool.Order memory other = _order(_fake(2, 5));
        vm.expectRevert(ZecDesk.NotFromWatcher.selector);
        desk.buyWithZec(other, TXID, zats, sig);
    }

    function test_OnlyTheWatcherCanConfirm() public {
        PayungPool.Order memory o = _order(_fake(1, 1));
        uint64 zats = desk.zecPrice(1);
        bytes memory fake = _sign(0xBAD, o, TXID, zats);
        vm.expectRevert(ZecDesk.NotFromWatcher.selector);
        desk.buyWithZec(o, TXID, zats, fake);
        bytes memory sig = _sign(WATCHER_PK, o, TXID, zats);
        vm.expectRevert(ZecDesk.NotFromWatcher.selector);
        desk.buyWithZec(o, keccak256("lain"), zats, sig);
        vm.expectRevert(ZecDesk.NotFromWatcher.selector);
        desk.buyWithZec(o, TXID, zats + 1, sig);
    }

    function test_ConfirmationIsTiedToOneContractAndChain() public {
        PayungPool.Order memory o = _order(_fake(1, 1));
        uint64 zats = desk.zecPrice(1);
        bytes memory sig = _sign(WATCHER_PK, o, TXID, zats);
        ZecDesk other = new ZecDesk(money, semaphore, vm.addr(WATCHER_PK), ZEC_KEY);
        vm.expectRevert(ZecDesk.NotFromWatcher.selector);
        other.buyWithZec(o, TXID, zats, sig);
        vm.chainId(98);
        vm.expectRevert(ZecDesk.NotFromWatcher.selector);
        desk.buyWithZec(o, TXID, zats, sig);
    }

    function test_UnderpaymentIsRefused() public {
        PayungPool.Order memory o = _order(_fake(1, 5));
        uint64 zats = desk.zecPrice(5) - 1;
        bytes memory sig = _sign(WATCHER_PK, o, TXID, zats);
        vm.expectRevert(ZecDesk.NotEnoughZec.selector);
        desk.buyWithZec(o, TXID, zats, sig);
    }

    /// Kode publik kelihatan semua orang dan testnet memberi tiket gratis, jadi kodenya bisa disalin.
    /// Tiket aslinya tetap cair, dan salinannya cuma bisa dicairkan pemilik kode rahasianya.
    function test_CopiedCodesInALaterBatchLeaveTheTicketAlone() public {
        uint256[] memory c = _realTickets("zec", 1);
        PayungPool.Order memory o = _order(c);
        uint256 id = _payZec(o);
        vm.warp(block.timestamp + 61);
        o.maxPremium += 1;
        assertEq(desk.buy(o), id + 1);

        vm.warp(block.timestamp + 3 minutes);
        desk.finish(id, 430e8);
        address to = makeAddr("alamat baru");
        ISemaphore.SemaphoreProof memory p = _proof("zec", 0, id, to, address(0), 0, c);
        pool.claim(id, to, address(0), 0, p);
        assertEq(money.balanceOf(to), pool.payoutFor(728.3e8, 430e8));
    }

    function test_FullBatchOnlyDelaysAZecPayment() public {
        for (uint256 i; i < 3; ++i) desk.buy(_order(_fake(100 + i, 10)));
        desk.buy(_order(_fake(200, 1)));
        desk.buy(_order(_fake(201, 1)));
        PayungPool.Order memory o = _order(_fake(1, 1));
        uint64 zats = desk.zecPrice(1);
        bytes memory sig = _sign(WATCHER_PK, o, TXID, zats);
        vm.expectRevert(PayungPool.SoldOut.selector);
        desk.buyWithZec(o, TXID, zats, sig);
        vm.warp(block.timestamp + 61);
        assertEq(desk.buyWithZec(o, TXID, zats, sig), 2);
    }

    function test_PriceRoundsUp() public view {
        assertEq(desk.zecPrice(1), 300_701); // 2,19 / 728,3 = 0,003007003 ZEC
        assertEq(desk.zecPrice(5), 1_503_502);
    }

    function test_DepositAddressCommitsToTheOrder() public view {
        PayungPool.Order memory o = _order(_fake(1, 1));
        bytes memory script = abi.encodePacked(hex"20", pool.orderSalt(o), hex"7521", ZEC_KEY, hex"ac");
        assertEq(script.length, 69);
        bytes20 want = ripemd160(abi.encodePacked(sha256(script)));
        assertEq(desk.depositHash(o), want);
        o.maxPremium += 1;
        assertTrue(desk.depositHash(o) != want);
    }

    function test_BadKeysAreRefused() public {
        vm.expectRevert(ZecDesk.BadKey.selector);
        new ZecDesk(money, semaphore, address(0), ZEC_KEY);
        vm.expectRevert(ZecDesk.BadKey.selector);
        new ZecDesk(money, semaphore, address(1), hex"02");
        bytes memory wrong = ZEC_KEY;
        wrong[0] = 0x04;
        vm.expectRevert(ZecDesk.BadKey.selector);
        new ZecDesk(money, semaphore, address(1), wrong);
    }

    function test_RefusesMainnet() public {
        vm.chainId(56);
        vm.expectRevert();
        new ZecDesk(money, semaphore, address(1), ZEC_KEY);
    }
}
