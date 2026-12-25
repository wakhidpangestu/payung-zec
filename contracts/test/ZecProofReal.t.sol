// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base} from "./Base.t.sol";
import {PayungPool} from "../src/PayungPool.sol";
import {TestUSDT} from "../src/TestnetDesk.sol";
import {ZecProofDesk} from "../src/ZecProofDesk.sol";
import {ZcashHeaderChain} from "../src/zcash/ZcashHeaderChain.sol";
import {ZcashTx} from "../src/zcash/ZcashTx.sol";

/// Satu pembayaran asli dari saldo privat di Zcash Testnet, dengan blok aslinya. Datanya disimpan zcash/run.mjs.
contract ZecProofRealTest is Base {
    string j;
    ZcashHeaderChain chain;
    ZecProofDesk desk;
    PayungPool.Order order;
    bytes headers;

    function setUp() public override {
        super.setUp();
        j = vm.readFile("test/zcash/fixtures/real_payment.json");
        uint256[] memory tb = vm.parseJsonUintArray(j, ".checkpoint.timeBits");
        uint64[] memory timeBits = new uint64[](tb.length);
        for (uint256 i; i < tb.length; i++) timeBits[i] = uint64(tb[i]);
        chain = new ZcashHeaderChain(
            ZcashHeaderChain.Params(
                vm.parseJsonUint(j, ".checkpoint.params.powLimit"),
                uint32(vm.parseJsonUint(j, ".checkpoint.params.window")),
                uint32(vm.parseJsonUint(j, ".checkpoint.params.spacing")),
                uint32(vm.parseJsonUint(j, ".checkpoint.params.minDifficultyGap"))
            ),
            uint32(vm.parseJsonUint(j, ".checkpoint.height")),
            vm.parseJsonBytes32Array(j, ".checkpoint.hashes"),
            timeBits
        );
        desk = new ZecProofDesk(new TestUSDT(), semaphore, chain, vm.parseJsonBytes(j, ".zecKey"));
        order.commitments.push(vm.parseJsonUint(j, ".commitment"));
        order.maxPremium = 2.19e18;
        order.expiresAt = 4_102_444_800;
        order.refundKey = 0x000000000000000000000000000000000000dEaD;
        headers = vm.parseJsonBytes(j, ".headers");
        vm.warp(vm.parseJsonUint(j, ".tipTime"));
    }

    function _proof() internal view returns (ZcashTx.Proof memory p) {
        p.blockHeader = vm.parseJsonBytes(j, ".proof.blockHeader");
        p.txIndex = vm.parseJsonUint(j, ".proof.txIndex");
        p.merklePath = vm.parseJsonBytes32Array(j, ".proof.merklePath");
        p.txHeader = vm.parseJsonBytes(j, ".proof.txHeader");
        p.prevoutsDigest = vm.parseJsonBytes32(j, ".proof.prevoutsDigest");
        p.sequenceDigest = vm.parseJsonBytes32(j, ".proof.sequenceDigest");
        p.outputs = vm.parseJsonBytes(j, ".proof.outputs");
        p.rest = vm.parseJsonBytes(j, ".proof.rest");
    }

    function test_RealShieldedPaymentBecomesTicket() public {
        ZcashTx.Proof memory p = _proof();
        vm.expectRevert(abi.encodeWithSelector(ZecProofDesk.NotConfirmed.selector, 0)); // bloknya belum dikenal
        desk.buyWithZecProof(order, p);

        assertEq(chain.submit(headers), headers.length / 1487);
        (bytes32 zcashTx, uint256 zats, bool shielded) = desk.checkPayment(order, p);
        assertEq(zcashTx, vm.parseJsonBytes32(j, ".txid"));
        assertEq(zats, desk.zecPrice(1));
        assertTrue(shielded);
        assertEq(desk.pool().getBatch(desk.buyWithZecProof(order, p)).tickets, 1);
        vm.expectRevert(PayungPool.OrderAlreadyUsed.selector);
        desk.buyWithZecProof(order, p);
    }

    function test_OneBlockTooFewIsRefused() public {
        bytes memory less = headers;
        assembly ("memory-safe") {
            mstore(less, sub(mload(less), 1487))
        }
        chain.submit(less);
        vm.expectRevert(abi.encodeWithSelector(ZecProofDesk.NotConfirmed.selector, 5));
        desk.buyWithZecProof(order, _proof());
    }

    function test_RealPaymentWithChangedAmountIsRefused() public {
        chain.submit(headers);
        ZcashTx.Proof memory p = _proof();
        p.outputs[0] = bytes1(uint8(p.outputs[0]) ^ 1);
        vm.expectRevert(ZecProofDesk.NotInBlock.selector);
        desk.buyWithZecProof(order, p);
    }
}
