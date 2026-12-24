// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

/// @notice Harga ZEC/USD dengan 8 desimal, dihitung dari catatan harga mulai waktu `from`.
interface IPriceSource {
    /// @param updates Data harga bertanda tangan, satu isi per catatan.
    /// @param from Waktu catatan pertama. Hasilnya harus sama siapa pun pengirimnya.
    /// @param refundTo Penerima sisa BNB yang tidak terpakai untuk biaya.
    function priceAt(bytes[][] calldata updates, uint64 from, address refundTo) external payable returns (uint256 price);
}
