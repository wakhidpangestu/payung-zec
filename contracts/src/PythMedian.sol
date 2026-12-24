// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

import {IPyth} from "@pythnetwork/pyth-sdk-solidity/IPyth.sol";
import {PythStructs} from "@pythnetwork/pyth-sdk-solidity/PythStructs.sol";
import {IPriceSource} from "./IPriceSource.sol";

/// @notice Nilai tengah dari lima harga Pyth, berjarak 12 menit.
/// @dev Setiap catatan adalah harga pertama pada atau setelah waktunya, jadi pengirim tidak bisa
/// memilih harga yang menguntungkan. Kelimanya wajib ada, karena kalau boleh kurang, pengirim bisa
/// membuang catatan yang tidak ia suka.
contract PythMedian is IPriceSource {
    uint256 public constant SAMPLES = 5;
    uint64 public constant SPACING = 12 minutes;
    uint64 public constant TOLERANCE = 10 minutes;

    IPyth public immutable pyth;
    bytes32 public immutable feedId;

    error WrongSampleCount();
    error BadPrice();
    error FeeTooLow();
    error RefundFailed();

    constructor(IPyth pyth_, bytes32 feedId_) {
        pyth = pyth_;
        feedId = feedId_;
    }

    function priceAt(bytes[][] calldata updates, uint64 from, address refundTo) external payable returns (uint256) {
        if (updates.length != SAMPLES) revert WrongSampleCount();
        bytes32[] memory ids = new bytes32[](1);
        ids[0] = feedId;

        uint256 left = msg.value;
        uint256[SAMPLES] memory prices;
        for (uint256 i; i < SAMPLES; ++i) {
            uint256 fee = pyth.getUpdateFee(updates[i]);
            if (fee > left) revert FeeTooLow();
            left -= fee;
            uint64 at = from + uint64(i) * SPACING;
            PythStructs.PriceFeed[] memory feeds =
                pyth.parsePriceFeedUpdatesUnique{value: fee}(updates[i], ids, at, at + TOLERANCE);
            uint256 price = _to8Decimals(feeds[0].price);

            // Sisipkan sesuai urutan, supaya nilai tengahnya tinggal diambil.
            uint256 j = i;
            for (; j > 0 && prices[j - 1] > price; --j) {
                prices[j] = prices[j - 1];
            }
            prices[j] = price;
        }

        if (left > 0) {
            (bool sent,) = refundTo.call{value: left}("");
            if (!sent) revert RefundFailed();
        }
        return prices[SAMPLES / 2];
    }

    function _to8Decimals(PythStructs.Price memory p) private pure returns (uint256 price) {
        if (p.price <= 0 || p.expo > 0 || p.expo < -18) revert BadPrice();
        price = uint256(uint64(p.price)) * 1e8 / 10 ** uint32(-p.expo);
        if (price == 0) revert BadPrice();
    }
}
