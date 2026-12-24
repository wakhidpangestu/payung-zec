// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

import {Base} from "./Base.t.sol";
import {IPyth} from "@pythnetwork/pyth-sdk-solidity/IPyth.sol";
import {MockPyth} from "@pythnetwork/pyth-sdk-solidity/MockPyth.sol";
import {PythStructs} from "@pythnetwork/pyth-sdk-solidity/PythStructs.sol";
import {PythErrors} from "@pythnetwork/pyth-sdk-solidity/PythErrors.sol";
import {PythMedian} from "../src/PythMedian.sol";
import {PayungPool} from "../src/PayungPool.sol";
import {ISemaphore} from "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// MockPyth resmi tidak memeriksa keunikan di parsePriceFeedUpdatesUnique, jadi diperiksa di sini.
contract StrictPyth {
    MockPyth immutable mock = new MockPyth(60, 1);

    function getUpdateFee(bytes[] calldata d) external view returns (uint256) {
        return mock.getUpdateFee(d);
    }

    function parsePriceFeedUpdatesUnique(bytes[] calldata d, bytes32[] calldata ids, uint64 min, uint64 max)
        external
        payable
        returns (PythStructs.PriceFeed[] memory feeds)
    {
        (feeds,) = mock.parsePriceFeedUpdatesWithConfig{value: msg.value}(d, ids, min, max, true, true, false);
    }
}

/// Waktu menerima sisa biaya, kontrak ini mencoba memanggil balik semua fungsi yang memindahkan uang.
contract Reenterer {
    address immutable pool;
    bytes[] calls;
    uint256 public refused;

    constructor(address pool_) {
        pool = pool_;
    }

    function run(bytes[] memory calls_, bytes calldata outer) external payable {
        calls = calls_;
        (bool ok,) = pool.call{value: msg.value}(outer);
        require(ok, "panggilan luar gagal");
    }

    function accept() external {
        PayungPool(payable(pool)).acceptOwnership();
    }

    receive() external payable {
        for (uint256 i; i < calls.length; ++i) {
            (bool ok, bytes memory why) = pool.call(calls[i]);
            if (!ok && bytes4(why) == ReentrancyGuard.ReentrancyGuardReentrantCall.selector) ++refused;
        }
    }
}

contract PythMedianTest is Base {
    bytes32 constant ZEC = bytes32(uint256(0x2EC));
    StrictPyth pyth;
    PythMedian median;
    uint64 from = 1_798_100_000;

    function setUp() public override {
        super.setUp();
        pyth = new StrictPyth();
        median = new PythMedian(IPyth(address(pyth)), ZEC);
        vm.deal(anyone, 1 ether);
    }

    function _update(int64 price, uint64 at, uint64 prev, bytes32 id, int32 expo)
        internal
        pure
        returns (bytes[] memory u)
    {
        PythStructs.PriceFeed memory f;
        f.id = id;
        f.price = PythStructs.Price(price, 0, expo, at);
        f.emaPrice = f.price;
        u = new bytes[](1);
        u[0] = abi.encode(f, prev);
    }

    function _five(int64[5] memory p, uint64 start) internal pure returns (bytes[][] memory u) {
        u = new bytes[][](5);
        for (uint64 i; i < 5; ++i) {
            uint64 at = start + i * 12 minutes;
            u[i] = _update(p[i], at + 1, at - 1, ZEC, -8);
        }
    }

    function _ask(bytes[][] memory u, uint256 value) internal returns (uint256) {
        vm.prank(anyone);
        return median.priceAt{value: value}(u, from, anyone);
    }

    function test_TakesTheMiddleAndIgnoresSpikes() public {
        assertEq(_ask(_five([int64(730e8), 1, 729e8, 9999e8, 731e8], from), 5), 730e8);
    }

    function testFuzz_MedianIsOrderIndependent(uint32[5] memory raw, uint256 swap) public {
        int64[5] memory p;
        for (uint256 i; i < 5; ++i) {
            p[i] = int64(uint64(raw[i])) + 1;
        }
        uint256 first = _ask(_five(p, from), 5);
        uint256 below;
        uint256 above;
        for (uint256 i; i < 5; ++i) {
            if (uint256(int256(p[i])) <= first) ++below;
            if (uint256(int256(p[i])) >= first) ++above;
        }
        assertGe(below, 3);
        assertGe(above, 3);
        (p[swap % 5], p[(swap >> 8) % 5]) = (p[(swap >> 8) % 5], p[swap % 5]);
        assertEq(_ask(_five(p, from), 5), first);
    }

    function test_ReturnsUnusedFee() public {
        _ask(_five([int64(1e8), 1e8, 1e8, 1e8, 1e8], from), 1 ether);
        assertEq(anyone.balance, 1 ether - 5);
        vm.expectRevert(PythMedian.FeeTooLow.selector);
        _ask(_five([int64(1e8), 1e8, 1e8, 1e8, 1e8], from), 4);
    }

    function test_SenderCannotPickALaterPrice() public {
        bytes[][] memory u = _five([int64(1e8), 1e8, 1e8, 1e8, 1e8], from);
        u[2] = _update(1, from + 24 minutes + 30, from + 24 minutes + 29, ZEC, -8);
        vm.expectRevert(PythErrors.PriceFeedNotFoundWithinRange.selector);
        _ask(u, 5);
    }

    function test_RejectsMissingWrongAndLateSamples() public {
        bytes[][] memory u = new bytes[][](4);
        vm.expectRevert(PythMedian.WrongSampleCount.selector);
        _ask(u, 5);
        u = _five([int64(1e8), 1e8, 1e8, 1e8, 1e8], from);
        u[0] = _update(1e8, from + 1, from - 1, bytes32(uint256(1)), -8);
        vm.expectRevert(PythErrors.PriceFeedNotFoundWithinRange.selector);
        _ask(u, 5);
        u[0] = _update(1e8, from + 11 minutes, from - 1, ZEC, -8);
        vm.expectRevert(PythErrors.PriceFeedNotFoundWithinRange.selector);
        _ask(u, 5);
        u[0] = _update(0, from + 1, from - 1, ZEC, -8);
        vm.expectRevert(PythMedian.BadPrice.selector);
        _ask(u, 5);
    }

    function test_ConvertsDecimals() public {
        bytes[][] memory u = _five([int64(1), 1, 1, 1, 1], from);
        for (uint64 i; i < 5; ++i) {
            u[i] = _update(73_000, from + i * 12 minutes, from + i * 12 minutes - 1, ZEC, -2);
        }
        assertEq(_ask(u, 5), 730e8);
    }

    /// Satu catatan yang rusak menggagalkan semuanya, walaupun bukan harga tengahnya.
    function test_RejectsBrokenPrices() public {
        int64[3] memory price = [int64(-730e8), 730e8, 730e8];
        int32[3] memory expo = [int32(-8), 1, -19];
        for (uint256 i; i < 3; ++i) {
            bytes[][] memory u = _five([int64(730e8), 730e8, 730e8, 730e8, 730e8], from);
            u[4] = _update(price[i], from + 48 minutes, from + 48 minutes - 1, ZEC, expo[i]);
            vm.expectRevert(PythMedian.BadPrice.selector);
            _ask(u, 5);
        }
    }

    function test_AcceptsSmallestAndLargestExponent() public {
        bytes[][] memory u = _five([int64(1), 1, 1, 1, 1], from);
        for (uint64 i; i < 5; ++i) {
            u[i] = _update(730, from + i * 12 minutes, from + i * 12 minutes - 1, ZEC, 0);
        }
        assertEq(_ask(u, 5), 730e8);
        for (uint64 i; i < 5; ++i) {
            u[i] = _update(7e18, from + i * 12 minutes, from + i * 12 minutes - 1, ZEC, -18);
        }
        assertEq(_ask(u, 5), 7e8);
    }

    function test_RejectsPriceTooSmallToCount() public {
        bytes[][] memory u = _five([int64(730e8), 730e8, 730e8, 730e8, 730e8], from);
        u[0] = _update(1, from + 1, from - 1, ZEC, -18);
        vm.expectRevert(PythMedian.BadPrice.selector);
        _ask(u, 5);
    }

    function test_SenderMustBeAbleToTakeTheRefund() public {
        bytes[][] memory u = _five([int64(1e8), 1e8, 1e8, 1e8, 1e8], from);
        vm.deal(address(this), 1 ether);
        vm.expectRevert(PythMedian.RefundFailed.selector);
        median.priceAt{value: 6}(u, from, address(usdt)); // kontrak yang tidak menerima BNB
    }

    /// Sisa biaya Pyth dikirim ke pemanggil di tengah `start` dan `settle`. Di situ semua pintu uang terkunci,
    /// bahkan kalau pemanggilnya pemilik kontrak.
    function test_CannotReenterWhileStartingOrSettling() public {
        pool = new PayungPool(usdt, semaphore, median, owner, PayungPool.Schedule(1 hours, 7 days));
        usdt.mint(address(pool), 1000e18);
        uint256 id = _open();
        _buy(id, _fake(1, 5));
        PayungPool.Batch memory b = pool.getBatch(id);
        Reenterer attacker = new Reenterer(address(pool));
        vm.prank(owner);
        pool.transferOwnership(address(attacker));
        attacker.accept();
        vm.warp(b.saleEndsAt + 1 hours);

        bytes[][] memory o = _five([int64(730e8), 730e8, 730e8, 730e8, 730e8], b.openedAt);
        bytes[][] memory s = _five([int64(730e8), 730e8, 730e8, 730e8, 730e8], b.saleEndsAt);
        uint64 endsAt = b.saleEndsAt + 7 days;
        bytes[][] memory e = _five([int64(500e8), 500e8, 500e8, 500e8, 500e8], endsAt);
        PayungPool.Order memory order;
        ISemaphore.SemaphoreProof memory proof;

        bytes[] memory calls = new bytes[](10);
        calls[0] = abi.encodeCall(pool.start, (id, o, s));
        calls[1] = abi.encodeCall(pool.settle, (id, e));
        calls[2] = abi.encodeCall(pool.refundStuckBatch, (id));
        calls[3] = abi.encodeCall(pool.claim, (id, address(attacker), address(0), 0, proof));
        calls[4] = abi.encodeCall(pool.expire, (id));
        calls[5] = abi.encodeCall(pool.withdraw, (address(attacker), 1));
        calls[6] = abi.encodeCall(pool.withdrawFees, (address(attacker)));
        calls[7] = abi.encodeCall(pool.activate, (id, order));
        calls[8] = abi.encodeCall(pool.refundBox, (order, address(attacker), new bytes(65)));
        calls[9] = abi.encodeCall(pool.openBatch, (1e18, 1 hours, 10));

        attacker.run{value: 1 ether}(calls, calls[0]);
        assertEq(attacker.refused(), 10);
        vm.warp(endsAt + 1 hours);
        attacker.run{value: 1 ether}(calls, calls[1]);
        assertEq(attacker.refused(), 20);
        assertEq(uint8(pool.getBatch(id).state), uint8(PayungPool.State.Settled));
        assertEq(pool.reserved(), 0);
    }

    /// Satu rombongan penuh memakai jalur Pyth, bukan harga tiruan.
    function test_FullBatchThroughPyth() public {
        pool = new PayungPool(usdt, semaphore, median, owner, PayungPool.Schedule(1 hours, 7 days));
        usdt.mint(address(pool), 1000e18);
        uint256 id = _open();
        _buy(id, _fake(1, 5));
        PayungPool.Batch memory b = pool.getBatch(id);
        vm.warp(b.saleEndsAt + 1 hours);
        bytes[][] memory o = _five([int64(730e8), 731e8, 729e8, 728e8, 732e8], b.openedAt);
        bytes[][] memory s = _five([int64(720e8), 721e8, 719e8, 718e8, 722e8], b.saleEndsAt);
        vm.prank(anyone);
        pool.start{value: 1 ether}(id, o, s);
        assertEq(anyone.balance, 1 ether - 10);
        assertEq(address(pool).balance, 0);
        assertEq(pool.getBatch(id).startPrice, 720e8);

        uint64 endsAt = b.saleEndsAt + 7 days;
        vm.warp(endsAt + 1 hours);
        bytes[][] memory e = _five([int64(500e8), 504e8, 1, 9999e8, 503e8], endsAt);
        vm.prank(anyone);
        pool.settle{value: 0.5 ether}(id, e);
        assertEq(anyone.balance, 1 ether - 15);
        // $100 x 503/720 = $69,861, jadi kurang $10,139 dari batas $80.
        assertEq(pool.getBatch(id).payout, 10138888888888888889);
    }
}
