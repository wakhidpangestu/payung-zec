// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice Kotak bayar untuk satu pesanan. Alamatnya bisa dihitung sebelum kontraknya dipasang, jadi
/// layanan tukar cukup mengirim USDT ke sana. Hanya PayungPool yang bisa mengeluarkan isinya.
contract PayBox {
    using SafeERC20 for IERC20;

    address private immutable pool = msg.sender;

    error NotPool();

    function sweep(IERC20 token, address to, uint256 amount) external {
        if (msg.sender != pool) revert NotPool();
        token.safeTransfer(to, amount);
    }
}
