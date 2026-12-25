// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ISemaphore} from "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import {PayungPool} from "./PayungPool.sol";
import {TestnetDesk, TestUSDT} from "./TestnetDesk.sol";
import {ZcashHeaderChain} from "./zcash/ZcashHeaderChain.sol";
import {ZcashTx} from "./zcash/ZcashTx.sol";

/// @title Meja uji yang membuktikan sendiri pembayaran Zcash
/// @notice KHUSUS TESTNET. Sama seperti ZecDesk, setiap pesanan punya alamat setor Zcash sendiri. Bedanya,
/// tidak ada pengawas: tiket hanya jadi kalau transaksi Zcash-nya terbukti ada di rantai blok yang diperiksa
/// kontrak ZcashHeaderChain. Siapa pun boleh mengirim buktinya, dan tidak ada kunci yang bisa memalsukannya.
/// @dev Yang masih dipercaya: titik awal ZcashHeaderChain, dan penambang Zcash tidak memperpanjang rantai yang
/// berisi transaksi tidak sah. ZEC yang disetor tetap dipegang pemilik `zecKey`.
contract ZecProofDesk is TestnetDesk {
    /// @notice Pembayaran harus sedalam ini di rantai Zcash, termasuk bloknya sendiri.
    uint256 public constant CONFIRMATIONS = 6;

    ZcashHeaderChain public immutable zcash;
    /// @notice Bagian X dan tanda genap/ganjil kunci Zcash pemegang dana di alamat setor.
    bytes32 public immutable zecKeyX;
    bytes1 public immutable zecKeyPrefix;

    /// @param shielded benar kalau transaksinya tidak memakai dana dari alamat publik.
    event PaidWithZecProof(
        uint256 indexed id, bytes32 indexed order, bytes32 indexed zcashTx, uint256 zats, bool shielded
    );

    error BadKey();
    error BadHeaderChain();
    error NotEnoughZec();
    error NotConfirmed(uint256 confirmations);
    error NotInBlock();

    constructor(TestUSDT usdt_, ISemaphore semaphore_, ZcashHeaderChain zcash_, bytes memory zecKey)
        TestnetDesk(usdt_, semaphore_)
    {
        if (zecKey.length != 33 || (zecKey[0] != 0x02 && zecKey[0] != 0x03)) revert BadKey();
        if (address(zcash_).code.length == 0) revert BadHeaderChain();
        zcash = zcash_;
        zecKeyPrefix = zecKey[0];
        bytes32 x;
        assembly ("memory-safe") {
            x := mload(add(zecKey, 33))
        }
        zecKeyX = x;
    }

    /// @notice Harga satu pesanan dalam zatoshi (1 ZEC = 100 juta), dibulatkan ke atas. Sama dengan ZecDesk.
    function zecPrice(uint256 tickets) public pure returns (uint64) {
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64((PREMIUM * tickets * 1e16 / START_PRICE + 1e18 - 1) / 1e18);
    }

    /// @notice Hash skrip P2SH alamat setor pesanan ini. Skripnya: <order> OP_DROP <kunci> OP_CHECKSIG.
    function depositHash(PayungPool.Order calldata order) public view returns (bytes20) {
        return ripemd160(
            abi.encodePacked(
                sha256(abi.encodePacked(hex"20", pool.orderSalt(order), hex"7521", zecKeyPrefix, zecKeyX, hex"ac"))
            )
        );
    }

    /// @notice Periksa bukti tanpa membeli. Ditolak dengan alasan yang sama seperti `buyWithZecProof`.
    /// @return zcashTx Nomor transaksi dalam urutan yang dipakai penjelajah blok.
    /// @return zats Jumlah yang dibayar transaksi itu ke alamat setor pesanan ini.
    /// @return shielded Benar kalau dananya keluar dari saldo privat.
    function checkPayment(PayungPool.Order calldata order, ZcashTx.Proof calldata proof)
        public
        view
        returns (bytes32 zcashTx, uint256 zats, bool shielded)
    {
        // Hash ini mencakup seluruh kepala blok, jadi kalau dikenal rantai, isinya asli.
        uint256 deep = zcash.confirmations(zcash.hashHeader(proof.blockHeader));
        if (deep < CONFIRMATIONS) revert NotConfirmed(deep);
        bytes32 id = ZcashTx.txid(proof);
        if (ZcashTx.merkleRoot(id, proof.txIndex, proof.merklePath) != bytes32(proof.blockHeader[36:68])) {
            revert NotInBlock();
        }
        zats = ZcashTx.valueToP2SH(proof.outputs, depositHash(order));
        if (zats < zecPrice(order.commitments.length)) revert NotEnoughZec();
        zcashTx = _reverse(id);
        shielded = ZcashTx.fromShieldedPool(proof);
    }

    /// @notice Jadikan pembayaran ZEC yang terbukti sebagai tiket. Siapa pun boleh mengirimnya.
    function buyWithZecProof(PayungPool.Order calldata order, ZcashTx.Proof calldata proof)
        external
        returns (uint256 id)
    {
        (bytes32 zcashTx, uint256 zats, bool shielded) = checkPayment(order, proof);
        id = _buy(order); // pesanan yang sama ditolak pool, jadi satu pembayaran cuma jadi satu kali tiket
        emit PaidWithZecProof(id, pool.orderSalt(order), zcashTx, zats, shielded);
    }

    function _reverse(bytes32 b) private pure returns (bytes32 r) {
        for (uint256 i; i < 32; ++i) {
            r = (r << 8) | (b & bytes32(uint256(0xff)));
            b >>= 8;
        }
    }
}
