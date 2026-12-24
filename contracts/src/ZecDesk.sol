// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ISemaphore} from "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import {PayungPool} from "./PayungPool.sol";
import {TestnetDesk, TestUSDT} from "./TestnetDesk.sol";

/// @title Meja uji yang menerima ZEC dari Zcash Testnet
/// @notice KHUSUS TESTNET. Setiap pesanan punya alamat setor Zcash sendiri, dihitung dari isi pesanan itu.
/// Siapa pun bisa menghitung ulang alamatnya, lalu mencocokkan transaksi Zcash dengan tiketnya.
/// @dev Kontrak ini tidak bisa membaca Zcash. Ia percaya pada satu pengawas yang menandatangani bahwa
/// pembayaran sudah masuk. Pengawas yang curang bisa mengarang pembayaran, tetapi tidak bisa mengambil
/// tiket atau uang orang lain.
contract ZecDesk is TestnetDesk {
    address public immutable watcher;
    /// @notice Bagian X dan tanda genap/ganjil kunci Zcash milik pengawas, pemegang dana di alamat setor.
    bytes32 public immutable zecKeyX;
    bytes1 public immutable zecKeyPrefix;

    event PaidWithZec(uint256 indexed id, bytes32 indexed order, bytes32 indexed zcashTx, uint64 zats);

    error BadKey();
    error NotEnoughZec();
    error NotFromWatcher();

    constructor(TestUSDT usdt_, ISemaphore semaphore_, address watcher_, bytes memory zecKey)
        TestnetDesk(usdt_, semaphore_)
    {
        if (watcher_ == address(0) || zecKey.length != 33 || (zecKey[0] != 0x02 && zecKey[0] != 0x03)) revert BadKey();
        watcher = watcher_;
        zecKeyPrefix = zecKey[0];
        bytes32 x;
        assembly ("memory-safe") {
            x := mload(add(zecKey, 33))
        }
        zecKeyX = x;
    }

    /// @notice Harga satu pesanan dalam zatoshi (1 ZEC = 100 juta), dibulatkan ke atas.
    function zecPrice(uint256 tickets) public pure returns (uint64) {
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64((PREMIUM * tickets * 1e16 / START_PRICE + 1e18 - 1) / 1e18);
    }

    /// @notice Hash skrip P2SH alamat setor pesanan ini. Skripnya: <order> OP_DROP <kunci> OP_CHECKSIG.
    function depositHash(PayungPool.Order calldata order) public view returns (bytes20) {
        return ripemd160(
            abi.encodePacked(
                sha256(
                    abi.encodePacked(hex"20", pool.orderSalt(order), hex"7521", zecKeyPrefix, zecKeyX, hex"ac")
                )
            )
        );
    }

    function paymentDigest(bytes32 salt, bytes32 zcashTx, uint64 zats) public view returns (bytes32) {
        return keccak256(abi.encode("PAYUNG_ZEC_PAID", block.chainid, address(this), salt, zcashTx, zats));
    }

    /// @notice Jadikan pembayaran ZEC sebagai tiket. Siapa pun boleh mengirimnya.
    /// @param zcashTx Nomor transaksi Zcash yang membayar alamat setor pesanan ini.
    function buyWithZec(PayungPool.Order calldata order, bytes32 zcashTx, uint64 zats, bytes calldata signature)
        external
        returns (uint256 id)
    {
        if (zats < zecPrice(order.commitments.length)) revert NotEnoughZec();
        bytes32 salt = pool.orderSalt(order);
        if (ECDSA.recover(paymentDigest(salt, zcashTx, zats), signature) != watcher) revert NotFromWatcher();
        id = _buy(order); // pesanan yang sama ditolak pool, jadi satu pembayaran cuma jadi satu kali tiket
        emit PaidWithZec(id, salt, zcashTx, zats);
    }
}
