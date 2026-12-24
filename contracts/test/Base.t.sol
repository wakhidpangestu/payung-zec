// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Semaphore} from "@semaphore-protocol/contracts/Semaphore.sol";
import {ISemaphore} from "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import {ISemaphoreVerifier} from "@semaphore-protocol/contracts/interfaces/ISemaphoreVerifier.sol";
import {SemaphoreVerifier} from "@semaphore-protocol/contracts/base/SemaphoreVerifier.sol";
import {PayungPool} from "../src/PayungPool.sol";
import {TestnetPriceSource} from "../src/TestnetPriceSource.sol";

contract MockUSDT is ERC20("Mock USDT", "USDT") {
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

abstract contract Base is Test {
    uint256 constant PREMIUM = 2.19e18;
    uint256 constant P0 = 730e8;

    MockUSDT usdt;
    Semaphore semaphore;
    TestnetPriceSource prices;
    PayungPool pool;

    address owner = makeAddr("owner");
    address anyone = makeAddr("anyone");
    uint256 refundPk = 0xBEEF;
    bytes[][] none;

    function setUp() public virtual {
        vm.warp(1_798_000_000);
        usdt = new MockUSDT();
        semaphore = new Semaphore(ISemaphoreVerifier(address(new SemaphoreVerifier())));
        prices = new TestnetPriceSource(address(this));
        pool = new PayungPool(usdt, semaphore, prices, owner, PayungPool.Schedule(1 hours, 7 days));
        usdt.mint(address(pool), 2000e18);
    }

    function _open() internal returns (uint256 id) {
        vm.prank(owner);
        id = pool.openBatch(PREMIUM, 1 days, 100);
    }

    function _order(uint256[] memory commitments) internal view returns (PayungPool.Order memory) {
        return PayungPool.Order(commitments, 3e18, uint64(block.timestamp + 2 days), vm.addr(refundPk));
    }

    function _fake(uint256 seed, uint256 n) internal pure returns (uint256[] memory c) {
        c = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            c[i] = uint256(keccak256(abi.encode(seed, i))) >> 8;
        }
    }

    function _pay(PayungPool.Order memory o) internal {
        usdt.mint(pool.boxAddress(o), PREMIUM * o.commitments.length);
    }

    function _buy(uint256 id, uint256[] memory c) internal {
        PayungPool.Order memory o = _order(c);
        _pay(o);
        vm.prank(anyone);
        pool.activate(id, o);
    }

    function _start(uint256 id, uint256 openPrice, uint256 startPrice) internal {
        PayungPool.Batch memory b = pool.getBatch(id);
        vm.warp(b.saleEndsAt + 1 hours);
        prices.set(b.openedAt, openPrice);
        prices.set(b.saleEndsAt, startPrice);
        vm.prank(anyone);
        pool.start(id, none, none);
    }

    function _settle(uint256 id, uint256 endPrice) internal {
        uint64 endsAt = pool.getBatch(id).saleEndsAt + 7 days;
        vm.warp(endsAt + 1 hours);
        prices.set(endsAt, endPrice);
        vm.prank(anyone);
        pool.settle(id, none);
    }

    function _signRefund(PayungPool.Order memory o, address to) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(refundPk, pool.refundDigest(pool.orderSalt(o), to));
        return abi.encodePacked(r, s, v);
    }

    // --- bukti Semaphore asli lewat Node ---

    function _realTickets(string memory seed, uint256 n) internal returns (uint256[] memory) {
        string[] memory cmd = new string[](5);
        (cmd[0], cmd[1], cmd[2], cmd[3], cmd[4]) = ("node", "script-ffi/prove.cjs", "commitments", seed, vm.toString(n));
        return abi.decode(vm.ffi(cmd), (uint256[]));
    }

    function _proof(
        string memory seed,
        uint256 index,
        uint256 id,
        address to,
        address relayer,
        uint256 fee,
        uint256[] memory members
    ) internal returns (ISemaphore.SemaphoreProof memory) {
        string memory list = vm.toString(members[0]);
        for (uint256 i = 1; i < members.length; ++i) {
            list = string.concat(list, ",", vm.toString(members[i]));
        }
        string[] memory cmd = new string[](8);
        (cmd[0], cmd[1], cmd[2], cmd[3]) = ("node", "script-ffi/prove.cjs", "proof", seed);
        (cmd[4], cmd[5]) = (vm.toString(index), vm.toString(pool.claimMessage(to, relayer, fee)));
        (cmd[6], cmd[7]) = (vm.toString(pool.claimScope(id)), list);
        return abi.decode(vm.ffi(cmd), (ISemaphore.SemaphoreProof));
    }
}
