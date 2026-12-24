// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ISemaphore} from "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import {IPriceSource} from "./IPriceSource.sol";
import {PayBox} from "./PayBox.sol";

/// @title Payung ZEC
/// @notice Perlindungan harga ZEC selama 7 hari dengan tiket yang semuanya kembar.
///
/// Uang di kontrak ini terbagi tiga:
///  - `reserved`: $30 untuk setiap tiket yang masih berjalan atau dijual;
///  - `owed`: premi yang belum pasti, ganti rugi yang belum diambil, dan potongan produk;
///  - sisanya milik penyedia dana dan boleh ditarik.
///
/// @dev Pemilik kontrak adalah penyedia dana. Pemilik bisa membuka rombongan, menghentikan penjualan,
/// dan menarik uang bebas. Pemilik tidak bisa mengubah rombongan yang sudah dibuka, menentukan harga,
/// membatalkan rombongan, atau menghentikan klaim dan pengembalian uang.
contract PayungPool is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum State {
        None,
        Selling,
        Active,
        Settled, // selesai dengan harga akhir
        Refunded // batal, premi dikembalikan
    }

    struct Batch {
        State state;
        uint64 openedAt;
        uint64 saleEndsAt; // juga awal perlindungan
        uint64 claimEndsAt;
        uint32 maxTickets;
        uint32 tickets;
        uint32 claimed;
        uint256 groupId;
        uint256 premium; // USDT per tiket
        uint256 startPrice;
        uint256 endPrice;
        uint256 payout; // USDT per tiket
    }

    /// @notice Pesanan yang menentukan alamat kotak bayar.
    struct Order {
        uint256[] commitments; // kode publik tiket: 1, 5, atau 10
        uint256 maxPremium; // premi tertinggi per tiket yang disetujui pembeli
        uint64 expiresAt; // setelah ini uang di kotak hanya bisa dikembalikan
        address refundKey; // kunci sekali pakai untuk mengambil uang yang tidak jadi tiket
    }

    /// @notice Waktu yang boleh dipersingkat di testnet supaya satu putaran bisa dicoba dalam hitungan menit.
    struct Schedule {
        uint64 minSale;
        uint64 term;
    }

    uint256 public constant COVER = 100e18;
    uint256 public constant MAX_PAYOUT = 30e18;
    uint256 public constant FLOOR_PERCENT = 80;
    uint256 public constant MIN_PREMIUM = 0.5e18;
    uint256 public constant MAX_PREMIUM = 20e18;
    uint256 public constant FEE_PERCENT = 10;
    uint256 public constant MAX_USE_PERCENT = 50;
    uint256 public constant MAX_SALE_MOVE_PERCENT = 10;
    uint64 public constant MAX_SALE = 1 days;
    uint64 public constant START_GRACE = 1 days;
    uint64 public constant SETTLE_GRACE = 7 days;
    uint64 public constant CLAIM_WINDOW = 30 days;

    IERC20 public immutable usdt;
    ISemaphore public immutable semaphore;
    IPriceSource public immutable priceSource;
    uint64 public immutable MIN_SALE; // 1 jam di jaringan utama
    uint64 public immutable TERM; // 7 hari di jaringan utama

    uint256 public reserved;
    uint256 public owed;
    uint256 public fees; // bagian dari `owed`
    uint256 public batchCount;
    bool public salesPaused;

    mapping(uint256 id => Batch) private _batches;
    mapping(uint256 id => uint256[]) private _commitments;
    mapping(uint256 id => mapping(uint256 nullifier => bool)) public ticketUsed;
    /// @notice Pesanan yang sudah jadi tiket. Uang lebih di kotaknya hanya bisa dikembalikan.
    mapping(bytes32 salt => bool) public orderUsed;

    event BatchOpened(uint256 indexed id, uint256 premium, uint64 saleEndsAt, uint32 maxTickets);
    event TicketsSold(uint256 indexed id, uint256 count);
    event BatchStarted(uint256 indexed id, uint256 startPrice);
    event BatchSettled(uint256 indexed id, uint256 endPrice, uint256 payout);
    event BatchRefunded(uint256 indexed id);
    event TicketClaimed(uint256 indexed id, uint256 nullifier, address to, uint256 amount);
    event BatchExpired(uint256 indexed id, uint256 unclaimed);
    event BoxRefunded(address indexed box, address to, uint256 amount);
    event SalesPaused(bool paused);

    error WrongState();
    error TooEarly();
    error TooLate();
    error BadTerms();
    error BadPack();
    error PremiumTooHigh();
    error SoldOut();
    error NotEnoughReserve();
    error SalesArePaused();
    error BadSignature();
    error WrongProofTarget();
    error TicketAlreadyUsed();
    error InvalidProof();
    error NothingToPay();
    error OrderAlreadyUsed();
    error Locked();

    constructor(
        IERC20 usdt_,
        ISemaphore semaphore_,
        IPriceSource priceSource_,
        address owner_,
        Schedule memory schedule
    ) Ownable(owner_) {
        bool standard = schedule.minSale == 1 hours && schedule.term == 7 days;
        if (!standard && block.chainid == 56) revert BadTerms();
        if (schedule.minSale == 0 || schedule.minSale > MAX_SALE || schedule.term == 0) revert BadTerms();
        MIN_SALE = schedule.minSale;
        TERM = schedule.term;
        usdt = usdt_;
        semaphore = semaphore_;
        priceSource = priceSource_;
    }

    // ------------------------------------------------------------------ dana

    /// @notice Uang yang tidak dijanjikan ke siapa pun.
    function freeFunds() public view returns (uint256) {
        return usdt.balanceOf(address(this)) - reserved - owed;
    }

    /// @notice Tarik uang bebas. Untuk menambah dana, cukup kirim USDT ke kontrak ini.
    function withdraw(address to, uint256 amount) external onlyOwner nonReentrant {
        if (amount > freeFunds()) revert Locked();
        usdt.safeTransfer(to, amount);
    }

    function withdrawFees(address to) external onlyOwner nonReentrant {
        uint256 amount = fees;
        fees = 0;
        owed -= amount;
        usdt.safeTransfer(to, amount);
    }

    /// @dev Tanpa pemilik, uang bebas akan terkunci selamanya.
    function renounceOwnership() public pure override {
        revert Locked();
    }

    // ------------------------------------------------------------- penjualan

    /// @notice Hanya satu rombongan boleh dijual pada satu waktu, supaya pembeli tidak terpecah.
    function openBatch(uint256 premium, uint64 saleDuration, uint32 maxTickets)
        external
        onlyOwner
        nonReentrant
        returns (uint256 id)
    {
        if (salesPaused) revert SalesArePaused();
        if (premium < MIN_PREMIUM || premium > MAX_PREMIUM || maxTickets == 0) revert BadTerms();
        if (saleDuration < MIN_SALE || saleDuration > MAX_SALE) revert BadTerms();
        if (block.timestamp < _batches[batchCount].saleEndsAt) revert TooEarly();

        id = ++batchCount;
        Batch storage b = _batches[id];
        b.state = State.Selling;
        b.openedAt = uint64(block.timestamp);
        b.saleEndsAt = uint64(block.timestamp) + saleDuration;
        b.maxTickets = maxTickets;
        b.premium = premium;
        b.groupId = semaphore.createGroup(address(this));
        emit BatchOpened(id, premium, b.saleEndsAt, maxTickets);
    }

    function setSalesPaused(bool paused) external onlyOwner {
        salesPaused = paused;
        emit SalesPaused(paused);
    }

    /// @notice Alamat yang harus dibayar pembeli untuk pesanan ini.
    function boxAddress(Order calldata order) external view returns (address) {
        return _boxAddress(_salt(order));
    }

    /// @notice Jadikan isi kotak sebagai tiket. Siapa pun boleh memanggil setelah USDT masuk.
    function activate(uint256 id, Order calldata order) external nonReentrant {
        Batch storage b = _batches[id];
        uint256 count = order.commitments.length;
        if (salesPaused) revert SalesArePaused();
        if (b.state != State.Selling) revert WrongState();
        if (block.timestamp >= b.saleEndsAt || block.timestamp > order.expiresAt) revert TooLate();
        if (count != 1 && count != 5 && count != 10) revert BadPack();
        if (b.premium > order.maxPremium) revert PremiumTooHigh();
        if (b.tickets + count > b.maxTickets) revert SoldOut();

        bytes32 salt = _salt(order);
        if (orderUsed[salt]) revert OrderAlreadyUsed();

        uint256 newReserved = reserved + MAX_PAYOUT * count;
        uint256 capital = usdt.balanceOf(address(this)) - owed;
        if (newReserved * 100 > capital * MAX_USE_PERCENT) revert NotEnoughReserve();

        uint256 paid = b.premium * count;
        reserved = newReserved;
        owed += paid;
        // forge-lint: disable-next-line(unsafe-typecast)
        b.tickets += uint32(count); // paling banyak 10
        orderUsed[salt] = true;
        for (uint256 i; i < count; ++i) {
            _commitments[id].push(order.commitments[i]);
        }

        _box(salt).sweep(usdt, address(this), paid);
        semaphore.addMembers(b.groupId, order.commitments);
        emit TicketsSold(id, count);
    }

    /// @notice Ambil isi kotak yang tidak jadi tiket. Berlaku kapan saja, termasuk saat penjualan berhenti.
    /// @param signature Tanda tangan `refundKey` atas `refundDigest`.
    function refundBox(Order calldata order, address to, bytes calldata signature) external nonReentrant {
        bytes32 salt = _salt(order);
        if (ECDSA.recover(refundDigest(salt, to), signature) != order.refundKey) revert BadSignature();
        address box = _boxAddress(salt);
        uint256 amount = usdt.balanceOf(box);
        if (amount == 0) revert NothingToPay();
        _box(salt).sweep(usdt, to, amount);
        emit BoxRefunded(box, to, amount);
    }

    function orderSalt(Order calldata order) external pure returns (bytes32) {
        return _salt(order);
    }

    function refundDigest(bytes32 salt, address to) public view returns (bytes32) {
        return keccak256(abi.encode("PAYUNG_REFUND", block.chainid, address(this), salt, to));
    }

    // ------------------------------------------------------- jalannya rombongan

    /// @notice Kunci harga awal. Siapa pun boleh memanggil dan hasilnya selalu sama.
    /// @dev Kalau harga bergerak lebih dari 10% selama penjualan, premi dikembalikan. Tanpa aturan ini
    /// orang bisa membeli dengan premi lama setelah gejolaknya telanjur naik.
    function start(uint256 id, bytes[][] calldata openUpdates, bytes[][] calldata startUpdates)
        external
        payable
        nonReentrant
    {
        Batch storage b = _batches[id];
        if (b.state != State.Selling) revert WrongState();
        if (block.timestamp < b.saleEndsAt) revert TooEarly();
        if (block.timestamp > b.saleEndsAt + START_GRACE) revert TooLate();

        // Sisa BNB dari panggilan pertama kembali ke sini untuk membiayai panggilan kedua.
        uint256 openPrice = priceSource.priceAt{value: msg.value}(openUpdates, b.openedAt, address(this));
        uint256 startPrice = priceSource.priceAt{value: address(this).balance}(startUpdates, b.saleEndsAt, msg.sender);

        uint256 move = startPrice > openPrice ? startPrice - openPrice : openPrice - startPrice;
        b.startPrice = startPrice;
        if (b.tickets == 0 || move * 100 > openPrice * MAX_SALE_MOVE_PERCENT) {
            _refundPremium(id, b, true);
            return;
        }

        b.state = State.Active;
        uint256 premiums = b.premium * b.tickets;
        uint256 fee = premiums * FEE_PERCENT / 100;
        owed = owed - premiums + fee;
        fees += fee;
        emit BatchStarted(id, startPrice);
    }

    /// @notice Hitung ganti rugi dari harga hari ke-7. Siapa pun boleh memanggil.
    function settle(uint256 id, bytes[][] calldata updates) external payable nonReentrant {
        Batch storage b = _batches[id];
        uint64 endsAt = b.saleEndsAt + TERM;
        if (b.state != State.Active) revert WrongState();
        if (block.timestamp < endsAt) revert TooEarly();
        if (block.timestamp > endsAt + SETTLE_GRACE) revert TooLate();

        uint256 endPrice = priceSource.priceAt{value: msg.value}(updates, endsAt, msg.sender);
        uint256 payout = payoutFor(b.startPrice, endPrice);
        b.endPrice = endPrice;
        _finish(b, State.Settled, payout);
        owed += payout * b.tickets;
        emit BatchSettled(id, endPrice, payout);
    }

    /// @notice Kembalikan premi kalau harga tidak juga masuk sampai batas waktunya.
    function refundStuckBatch(uint256 id) external nonReentrant {
        Batch storage b = _batches[id];
        if (b.state == State.Selling) {
            if (block.timestamp <= b.saleEndsAt + START_GRACE) revert TooEarly();
            _refundPremium(id, b, true);
        } else if (b.state == State.Active) {
            if (block.timestamp <= b.saleEndsAt + TERM + SETTLE_GRACE) revert TooEarly();
            _refundPremium(id, b, false);
        } else {
            revert WrongState();
        }
    }

    /// @notice Ganti rugi per tiket: turun 20% pertama ditanggung pemilik, sisanya dibayar sampai $30.
    function payoutFor(uint256 startPrice, uint256 endPrice) public pure returns (uint256) {
        uint256 value = COVER * endPrice / startPrice;
        uint256 floor = COVER * FLOOR_PERCENT / 100;
        if (value >= floor) return 0;
        uint256 loss = floor - value;
        return loss > MAX_PAYOUT ? MAX_PAYOUT : loss;
    }

    // ------------------------------------------------------------- ambil uang

    /// @notice Ambil uang satu tiket tanpa menunjuk tiket yang mana.
    /// @param to Penerima. Sudah terikat di bukti, jadi tidak bisa diganti pengirim transaksi.
    /// @param relayer Penerima ongkos, atau alamat nol kalau dikirim sendiri.
    /// @dev Memakai `verifyProof` dan catatan sendiri. `validateProof` milik Semaphore terbuka untuk
    /// umum, sehingga orang lain bisa menghanguskan bukti itu lebih dulu dan menggagalkan klaim.
    function claim(uint256 id, address to, address relayer, uint256 fee, ISemaphore.SemaphoreProof calldata proof)
        external
        nonReentrant
    {
        Batch storage b = _batches[id];
        if (b.state != State.Settled && b.state != State.Refunded) revert WrongState();
        if (block.timestamp > b.claimEndsAt) revert TooLate();
        uint256 amount = b.payout;
        if (amount == 0 || fee > amount) revert NothingToPay();
        if (proof.scope != claimScope(id) || proof.message != claimMessage(to, relayer, fee)) {
            revert WrongProofTarget();
        }
        if (ticketUsed[id][proof.nullifier]) revert TicketAlreadyUsed();
        if (!semaphore.verifyProof(b.groupId, proof)) revert InvalidProof();

        ticketUsed[id][proof.nullifier] = true;
        b.claimed += 1;
        owed -= amount;
        usdt.safeTransfer(to, amount - fee);
        if (fee > 0) usdt.safeTransfer(relayer, fee);
        emit TicketClaimed(id, proof.nullifier, to, amount);
    }

    /// @notice Lepas uang tiket yang tidak diambil dalam 30 hari.
    function expire(uint256 id) external nonReentrant {
        Batch storage b = _batches[id];
        if (b.state != State.Settled && b.state != State.Refunded) revert WrongState();
        if (block.timestamp <= b.claimEndsAt) revert TooEarly();
        uint256 unclaimed = b.tickets - b.claimed;
        if (unclaimed == 0) revert NothingToPay();
        b.claimed = b.tickets;
        owed -= b.payout * unclaimed;
        emit BatchExpired(id, unclaimed);
    }

    function claimScope(uint256 id) public view returns (uint256) {
        return uint256(keccak256(abi.encode("PAYUNG_CLAIM", block.chainid, address(this), id))) >> 8;
    }

    function claimMessage(address to, address relayer, uint256 fee) public pure returns (uint256) {
        return uint256(keccak256(abi.encode(to, relayer, fee))) >> 8;
    }

    function getBatch(uint256 id) external view returns (Batch memory) {
        return _batches[id];
    }

    /// @notice Semua kode publik di satu rombongan, untuk membuat bukti tanpa bergantung pada pencari log.
    function getCommitments(uint256 id) external view returns (uint256[] memory) {
        return _commitments[id];
    }

    // ----------------------------------------------------------------- dalam

    /// @param premiumStillOwed Benar kalau premi belum pernah menjadi milik penyedia dana. Kalau sudah,
    /// uangnya diambil dari cadangan, yang selalu lebih besar dari premi.
    function _refundPremium(uint256 id, Batch storage b, bool premiumStillOwed) private {
        _finish(b, State.Refunded, b.premium);
        if (!premiumStillOwed) owed += b.premium * b.tickets;
        emit BatchRefunded(id);
    }

    function _finish(Batch storage b, State state, uint256 payout) private {
        b.state = state;
        b.payout = payout;
        b.claimEndsAt = uint64(block.timestamp) + CLAIM_WINDOW;
        reserved -= MAX_PAYOUT * b.tickets;
    }

    function _salt(Order calldata order) private pure returns (bytes32) {
        return keccak256(abi.encode(order));
    }

    function _boxAddress(bytes32 salt) private view returns (address) {
        return address(
            uint160(
                uint256(
                    keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, keccak256(type(PayBox).creationCode)))
                )
            )
        );
    }

    function _box(bytes32 salt) private returns (PayBox) {
        address box = _boxAddress(salt);
        return box.code.length == 0 ? new PayBox{salt: salt}() : PayBox(box);
    }

    /// @dev Hanya menerima sisa biaya dari sumber harga.
    receive() external payable {
        if (msg.sender != address(priceSource)) revert Locked();
    }
}
