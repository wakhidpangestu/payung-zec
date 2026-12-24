// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

import {IPriceSource} from "./IPriceSource.sol";

/// @notice HARGA TIRUAN, khusus testnet. Pyth di BSC testnet menolak data harga yang baru.
contract TestnetPriceSource is IPriceSource {
    address public immutable setter;
    mapping(uint64 => uint256) public prices;

    constructor(address setter_) {
        require(block.chainid != 56 && block.chainid != 1, "testnet only");
        setter = setter_;
    }

    function set(uint64 from, uint256 price) external {
        require(msg.sender == setter, "not setter");
        prices[from] = price;
    }

    function priceAt(bytes[][] calldata, uint64 from, address refundTo) external payable returns (uint256 price) {
        price = prices[from];
        require(price > 0, "price not set");
        if (msg.value > 0) {
            (bool sent,) = refundTo.call{value: msg.value}("");
            require(sent, "refund failed");
        }
    }
}
