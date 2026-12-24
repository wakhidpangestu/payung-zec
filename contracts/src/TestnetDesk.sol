// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ISemaphore} from "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import {PayungPool} from "./PayungPool.sol";
import {TestnetPriceSource} from "./TestnetPriceSource.sol";

/// @notice Uang mainan, khusus testnet. Siapa pun boleh mencetaknya dan nilainya nol.
contract TestUSDT is ERC20("Payung Test USDT", "tUSDT") {
    constructor() {
        require(block.chainid != 56 && block.chainid != 1, "testnet only");
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @title Meja uji Payung
/// @notice KHUSUS TESTNET. Memiliki satu PayungPool dan membuka semua tugas pemilik untuk umum, supaya
/// siapa pun bisa mencoba satu putaran penuh tanpa server. Uang dan harganya tiruan, sedangkan aturan
/// tiket, cadangan, bukti, dan klaimnya memakai kontrak yang sama dengan jaringan utama.
contract TestnetDesk {
    uint256 public constant PREMIUM = 2.19e18;
    uint256 public constant START_PRICE = 728.3e8; // harga penutupan 24 Desember 2026
    uint32 public constant MAX_TICKETS = 32; // muat di sirkuit bukti kecil yang dimuat web

    TestUSDT public immutable usdt;
    TestnetPriceSource public immutable prices;
    PayungPool public immutable pool;

    constructor(TestUSDT usdt_, ISemaphore semaphore_) {
        usdt = usdt_;
        prices = new TestnetPriceSource(address(this)); // menolak jaringan utama
        pool = new PayungPool(usdt_, semaphore_, prices, address(this), PayungPool.Schedule(1 minutes, 2 minutes));
    }

    /// @notice Beli dengan uang mainan. Membuka rombongan baru kalau tidak ada yang sedang dijual.
    function buy(PayungPool.Order calldata order) external returns (uint256 id) {
        return _buy(order);
    }

    function _buy(PayungPool.Order calldata order) internal returns (uint256 id) {
        id = pool.batchCount();
        PayungPool.Batch memory b = pool.getBatch(id);
        if (b.state != PayungPool.State.Selling || block.timestamp >= b.saleEndsAt) {
            id = pool.openBatch(PREMIUM, pool.MIN_SALE(), MAX_TICKETS);
        }
        uint256 count = order.commitments.length;
        // Modal penyedia dana dijaga cukup, karena batasnya setengah dari modal.
        uint256 need = 2 * (pool.reserved() + count * pool.MAX_PAYOUT());
        uint256 capital = usdt.balanceOf(address(pool)) - pool.owed();
        if (capital < need) usdt.mint(address(pool), need - capital);

        usdt.mint(pool.boxAddress(order), PREMIUM * count);
        pool.activate(id, order);
    }

    /// @notice Selesaikan rombongan dengan harga akhir pilihan pemanggil. Pemanggil pertama yang menang.
    function finish(uint256 id, uint256 endPrice) external {
        PayungPool.Batch memory b = pool.getBatch(id);
        bytes[][] memory none;
        if (b.state == PayungPool.State.Selling) {
            if (block.timestamp > b.saleEndsAt + pool.START_GRACE()) return pool.refundStuckBatch(id);
            prices.set(b.openedAt, START_PRICE);
            prices.set(b.saleEndsAt, START_PRICE);
            pool.start(id, none, none);
        }
        uint64 endsAt = b.saleEndsAt + pool.TERM();
        if (block.timestamp > endsAt + pool.SETTLE_GRACE()) return pool.refundStuckBatch(id);
        prices.set(endsAt, endPrice);
        pool.settle(id, none);
    }
}
