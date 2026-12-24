// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

import {Test} from "forge-std/Test.sol";
import {ISemaphore} from "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import {PayungPool} from "../src/PayungPool.sol";
import {TestnetPriceSource} from "../src/TestnetPriceSource.sol";
import {MockUSDT} from "./Base.t.sol";

/// Menerima semua bukti, supaya tes acak bisa menjalankan ribuan langkah.
contract FakeSemaphore {
    uint256 groups;

    function createGroup(address) external returns (uint256) {
        return groups++;
    }

    function addMembers(uint256, uint256[] calldata) external {}

    function verifyProof(uint256, ISemaphore.SemaphoreProof calldata) external pure returns (bool) {
        return true;
    }
}

contract Handler is Test {
    PayungPool public pool;
    MockUSDT public usdt;
    TestnetPriceSource prices;
    address owner;
    uint256 nonce;
    bytes[][] none;

    constructor(PayungPool pool_, MockUSDT usdt_, TestnetPriceSource prices_, address owner_) {
        (pool, usdt, prices, owner) = (pool_, usdt_, prices_, owner_);
    }

    function _pick(uint256 seed) internal view returns (uint256 id, PayungPool.Batch memory b) {
        uint256 n = pool.batchCount();
        if (n == 0) return (0, b);
        id = n - seed % (n < 4 ? n : 4);
        b = pool.getBatch(id);
    }

    function _warpTo(uint256 at) internal {
        if (block.timestamp < at) vm.warp(at);
    }

    function skipTime(uint256 s) external {
        vm.warp(block.timestamp + bound(s, 1 hours, 2 days));
    }

    function fund(uint256 amount) external {
        usdt.mint(address(pool), bound(amount, 0, 500e18));
    }

    function withdraw(uint256 amount) external {
        uint256 value = bound(amount, 0, pool.freeFunds());
        vm.prank(owner);
        pool.withdraw(owner, value);
    }

    function withdrawFees() external {
        vm.prank(owner);
        pool.withdrawFees(owner);
    }

    function open(uint256 premium) external {
        if (pool.batchCount() > 0 && block.timestamp < pool.getBatch(pool.batchCount()).saleEndsAt) return;
        vm.prank(owner);
        pool.openBatch(bound(premium, 0.5e18, 20e18), 1 days, 60);
    }

    function buy(uint256 seed) external {
        (uint256 id, PayungPool.Batch memory b) = _pick(0);
        uint256 n = seed % 3 == 0 ? 1 : seed % 3 == 1 ? 5 : 10;
        if (b.state != PayungPool.State.Selling || block.timestamp >= b.saleEndsAt || b.tickets + n > 60) return;
        uint256 capital = usdt.balanceOf(address(pool)) - pool.owed();
        if ((pool.reserved() + 30e18 * n) * 2 > capital) return;
        uint256[] memory c = new uint256[](n);
        c[0] = ++nonce;
        PayungPool.Order memory o = PayungPool.Order(c, 20e18, type(uint64).max, address(1));
        usdt.mint(pool.boxAddress(o), b.premium * n);
        pool.activate(id, o);
    }

    function start(uint256 seed, uint256 openPrice, uint256 startPrice) external {
        (uint256 id, PayungPool.Batch memory b) = _pick(seed);
        if (b.state != PayungPool.State.Selling || block.timestamp > b.saleEndsAt + 1 days) return;
        _warpTo(b.saleEndsAt);
        openPrice = bound(openPrice, 100e8, 1000e8);
        prices.set(b.openedAt, openPrice);
        prices.set(b.saleEndsAt, bound(startPrice, openPrice * 88 / 100, openPrice * 112 / 100));
        pool.start(id, none, none);
    }

    function settle(uint256 seed, uint256 price) external {
        (uint256 id, PayungPool.Batch memory b) = _pick(seed);
        uint64 endsAt = b.saleEndsAt + 7 days;
        if (b.state != PayungPool.State.Active || block.timestamp > endsAt + 7 days) return;
        _warpTo(endsAt);
        prices.set(endsAt, bound(price, 1, b.startPrice * 12 / 10));
        pool.settle(id, none);
    }

    function refundStuck(uint256 seed) external {
        (uint256 id, PayungPool.Batch memory b) = _pick(seed);
        bool late = b.state == PayungPool.State.Selling && block.timestamp > b.saleEndsAt + 1 days
            || b.state == PayungPool.State.Active && block.timestamp > b.saleEndsAt + 14 days;
        if (!late) return;
        pool.refundStuckBatch(id);
    }

    function claim(uint256 seed) external {
        (uint256 id, PayungPool.Batch memory b) = _pick(seed);
        if (b.state != PayungPool.State.Settled && b.state != PayungPool.State.Refunded) return;
        if (b.payout == 0 || b.claimed == b.tickets || block.timestamp > b.claimEndsAt) return;
        ISemaphore.SemaphoreProof memory p;
        p.nullifier = ++nonce;
        p.scope = pool.claimScope(id);
        p.message = pool.claimMessage(address(0xCAFE), address(0), 0);
        pool.claim(id, address(0xCAFE), address(0), 0, p);
    }

    function expire(uint256 seed) external {
        (uint256 id, PayungPool.Batch memory b) = _pick(seed);
        if (b.claimEndsAt == 0 || b.claimed == b.tickets || seed % 8 != 0) return;
        _warpTo(b.claimEndsAt + 1);
        pool.expire(id);
    }
}

contract SolvencyTest is Test {
    PayungPool pool;
    MockUSDT usdt;
    Handler handler;

    function setUp() public {
        vm.warp(1_798_000_000);
        address owner = makeAddr("owner");
        usdt = new MockUSDT();
        // Handler dipasang setelah pool, jadi alamatnya dihitung dulu untuk hak mengisi harga.
        address handlerAt = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 3);
        TestnetPriceSource prices = new TestnetPriceSource(handlerAt);
        pool = new PayungPool(usdt, ISemaphore(address(new FakeSemaphore())), prices, owner, PayungPool.Schedule(1 hours, 7 days));
        handler = new Handler(pool, usdt, prices, owner);
        assertEq(address(handler), handlerAt);
        usdt.mint(address(pool), 2000e18);
        targetContract(address(handler));
    }

    /// Uang di kontrak selalu cukup untuk semua janji.
    function invariant_AlwaysSolvent() public view {
        assertGe(usdt.balanceOf(address(pool)), pool.reserved() + pool.owed());
    }

    /// Catatan total sama persis dengan jumlah kewajiban setiap rombongan.
    function invariant_BooksMatchBatches() public view {
        uint256 reserved;
        uint256 owed = pool.fees();
        for (uint256 i = 1; i <= pool.batchCount(); ++i) {
            PayungPool.Batch memory b = pool.getBatch(i);
            if (b.state == PayungPool.State.Selling) {
                reserved += 30e18 * uint256(b.tickets);
                owed += b.premium * b.tickets;
            } else if (b.state == PayungPool.State.Active) {
                reserved += 30e18 * uint256(b.tickets);
            } else {
                owed += b.payout * (b.tickets - b.claimed);
            }
        }
        assertEq(pool.reserved(), reserved);
        assertEq(pool.owed(), owed);
    }
}
