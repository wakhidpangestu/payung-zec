// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base} from "./Base.t.sol";
import {ISemaphore} from "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import {PayungPool} from "../src/PayungPool.sol";
import {TestUSDT} from "../src/TestnetDesk.sol";
import {ZecProofDesk} from "../src/ZecProofDesk.sol";
import {ZcashHeaderChain} from "../src/zcash/ZcashHeaderChain.sol";
import {ZcashTx} from "../src/zcash/ZcashTx.sol";

/// Rantai tiruan: tes yang menentukan blok mana yang dikenal. Rantai aslinya diuji di test/zcash.
contract FakeChain {
    mapping(bytes32 => uint256) public confirmations;

    function hashHeader(bytes calldata header) public pure returns (bytes32) {
        return sha256(abi.encodePacked(sha256(header)));
    }

    function set(bytes calldata header, uint256 n) external {
        confirmations[hashHeader(header)] = n;
    }
}

contract TxidOf {
    function txid(ZcashTx.Proof calldata p) external view returns (bytes32) {
        return ZcashTx.txid(p);
    }
}

contract ZecProofDeskTest is Base {
    bytes constant ZEC_KEY = hex"0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
    bytes32 constant NO_INPUTS = 0xa04b16834dc939ccf632d15dddaa6bcaed253d12068dca169fbd28bc403cf3ba;
    FakeChain zcash;
    TxidOf ids;
    ZecProofDesk desk;
    TestUSDT money;

    function setUp() public override {
        super.setUp();
        money = new TestUSDT();
        zcash = new FakeChain();
        ids = new TxidOf();
        desk = new ZecProofDesk(money, semaphore, ZcashHeaderChain(address(zcash)), ZEC_KEY);
        pool = desk.pool();
    }

    function _le64(uint64 v) internal pure returns (bytes memory b) {
        b = new bytes(8);
        for (uint256 i; i < 8; ++i) b[i] = bytes1(uint8(v >> (8 * i)));
    }

    function _output(bytes20 to, uint64 zats) internal pure returns (bytes memory) {
        return abi.encodePacked(_le64(zats), hex"17a914", to, hex"87");
    }

    /// Transaksi v5 di posisi kedua blok berisi dua transaksi. Nomornya dihitung dengan aturan Zcash yang asli.
    function _proofOf(bytes memory outputs, bytes32 inputs) internal view returns (ZcashTx.Proof memory p) {
        p.txHeader = hex"050000800a27a726b4d0d6c20000000000000000";
        p.prevoutsDigest = inputs;
        p.sequenceDigest = keccak256("urutan");
        p.outputs = outputs;
        p.rest = abi.encodePacked(keccak256("sapling"), keccak256("orchard"));
        p.txIndex = 1;
        p.merklePath = new bytes32[](1);
        p.merklePath[0] = keccak256("transaksi pertama");
        bytes32 root = sha256(abi.encodePacked(sha256(abi.encodePacked(p.merklePath[0], ids.txid(p)))));
        p.blockHeader = abi.encodePacked(hex"04000000", bytes32("induk"), root, new bytes(1419));
        assertEq(p.blockHeader.length, 1487);
    }

    function _paid(PayungPool.Order memory o, uint64 zats) internal returns (ZcashTx.Proof memory p) {
        p = _proofOf(_output(desk.depositHash(o), zats), NO_INPUTS);
        zcash.set(p.blockHeader, 6);
    }

    function test_PriceRoundsUp() public view {
        assertEq(desk.zecPrice(1), 300_701);
        assertEq(desk.zecPrice(5), 1_503_502);
        assertEq(desk.zecPrice(10), 3_007_003);
    }

    function test_ProvenPaymentBecomesTicketAndPaysOut() public {
        uint256[] memory c = _realTickets("zec", 1);
        PayungPool.Order memory o = _order(c);
        uint64 zats = desk.zecPrice(1);
        ZcashTx.Proof memory p = _paid(o, zats);
        bytes32 shown = _flip(ids.txid(p));
        vm.expectEmit(address(desk));
        emit ZecProofDesk.PaidWithZecProof(1, pool.orderSalt(o), shown, zats, true);
        vm.prank(anyone);
        uint256 id = desk.buyWithZecProof(o, p);
        assertEq(pool.getBatch(id).tickets, 1);

        vm.warp(block.timestamp + 3 minutes);
        desk.finish(id, 430e8);
        address to = makeAddr("alamat baru");
        ISemaphore.SemaphoreProof memory claim = _proof("zec", 0, id, to, address(0), 0, c);
        pool.claim(id, to, address(0), 0, claim);
        assertEq(money.balanceOf(to), pool.payoutFor(728.3e8, 430e8));
    }

    function test_OnePaymentMakesOneTicketOnly() public {
        PayungPool.Order memory o = _order(_fake(1, 5));
        ZcashTx.Proof memory p = _paid(o, desk.zecPrice(5));
        desk.buyWithZecProof(o, p);
        vm.expectRevert(PayungPool.OrderAlreadyUsed.selector);
        desk.buyWithZecProof(o, p);
        vm.expectRevert(ZecProofDesk.NotEnoughZec.selector); // alamat pesanan lain berbeda
        desk.buyWithZecProof(_order(_fake(2, 5)), p);
    }

    function test_BlockMustBeKnownAndDeepEnough() public {
        PayungPool.Order memory o = _order(_fake(1, 1));
        ZcashTx.Proof memory p = _proofOf(_output(desk.depositHash(o), desk.zecPrice(1)), NO_INPUTS);
        for (uint256 n; n < 6; ++n) {
            zcash.set(p.blockHeader, n);
            vm.expectRevert(abi.encodeWithSelector(ZecProofDesk.NotConfirmed.selector, n));
            desk.buyWithZecProof(o, p);
        }
        zcash.set(p.blockHeader, 6);
        assertEq(desk.buyWithZecProof(o, p), 1);
    }

    function test_UnderpaymentIsRefused() public {
        PayungPool.Order memory o = _order(_fake(1, 5));
        ZcashTx.Proof memory p = _paid(o, desk.zecPrice(5) - 1);
        vm.expectRevert(ZecProofDesk.NotEnoughZec.selector);
        desk.buyWithZecProof(o, p);
    }

    function test_AnyChangedPartOfTheTransactionIsRefused() public {
        PayungPool.Order memory o = _order(_fake(1, 1));
        uint64 zats = desk.zecPrice(1);
        // Pembayaran asli ke orang lain, lalu keluarannya diganti jadi alamat pesanan ini.
        ZcashTx.Proof memory p = _paid(o, zats);
        ZcashTx.Proof memory other = _proofOf(_output(bytes20(address(this)), zats), NO_INPUTS);
        zcash.set(other.blockHeader, 6);
        other.outputs = p.outputs;
        _refused(o, other);

        p = _paid(o, zats);
        p.prevoutsDigest = keccak256("lain");
        _refused(o, p);
        p = _paid(o, zats);
        p.rest[0] ^= 0x01;
        _refused(o, p);
        p = _paid(o, zats);
        p.txIndex = 0;
        _refused(o, p);
        p = _paid(o, zats);
        p.merklePath[0] = keccak256("lain");
        _refused(o, p);
        p = _paid(o, zats);
        p.txHeader[19] ^= 0x01;
        _refused(o, p);
    }

    function _refused(PayungPool.Order memory o, ZcashTx.Proof memory p) internal {
        vm.expectRevert(ZecProofDesk.NotInBlock.selector);
        desk.buyWithZecProof(o, p);
    }

    /// Kalau akar Merkle di kepala blok diganti, hash bloknya ikut berubah dan rantai tidak mengenalnya.
    function test_ChangedBlockHeaderIsUnknown() public {
        PayungPool.Order memory o = _order(_fake(1, 1));
        ZcashTx.Proof memory p = _paid(o, desk.zecPrice(1));
        p.blockHeader[40] ^= 0x01;
        vm.expectRevert(abi.encodeWithSelector(ZecProofDesk.NotConfirmed.selector, 0));
        desk.buyWithZecProof(o, p);
    }

    function test_PublicSourceIsReported() public {
        PayungPool.Order memory o = _order(_fake(1, 1));
        ZcashTx.Proof memory p = _proofOf(_output(desk.depositHash(o), desk.zecPrice(1)), keccak256("dana publik"));
        zcash.set(p.blockHeader, 9);
        (, uint256 zats, bool shielded) = desk.checkPayment(o, p);
        assertEq(zats, desk.zecPrice(1));
        assertFalse(shielded);
        desk.buyWithZecProof(o, p);
    }

    function test_FullBatchOnlyDelaysAProvenPayment() public {
        for (uint256 i; i < 3; ++i) desk.buy(_order(_fake(100 + i, 10)));
        desk.buy(_order(_fake(200, 1)));
        desk.buy(_order(_fake(201, 1)));
        PayungPool.Order memory o = _order(_fake(1, 1));
        ZcashTx.Proof memory p = _paid(o, desk.zecPrice(1));
        vm.expectRevert(PayungPool.SoldOut.selector);
        desk.buyWithZecProof(o, p);
        vm.warp(block.timestamp + 61);
        assertEq(desk.buyWithZecProof(o, p), 2);
    }

    function test_DepositAddressCommitsToTheOrder() public view {
        PayungPool.Order memory o = _order(_fake(1, 1));
        bytes memory script = abi.encodePacked(hex"20", pool.orderSalt(o), hex"7521", ZEC_KEY, hex"ac");
        assertEq(desk.depositHash(o), ripemd160(abi.encodePacked(sha256(script))));
    }

    function test_OddKeyWorksToo() public {
        bytes memory odd = ZEC_KEY;
        odd[0] = 0x03;
        ZecProofDesk other = new ZecProofDesk(money, semaphore, ZcashHeaderChain(address(zcash)), odd);
        PayungPool.Order memory o = _order(_fake(1, 1));
        bytes memory script = abi.encodePacked(hex"20", other.pool().orderSalt(o), hex"7521", odd, hex"ac");
        assertEq(other.depositHash(o), ripemd160(abi.encodePacked(sha256(script))));
    }

    function test_BadSetupIsRefused() public {
        ZcashHeaderChain good = ZcashHeaderChain(address(zcash));
        vm.expectRevert(ZecProofDesk.BadKey.selector);
        new ZecProofDesk(money, semaphore, good, hex"02");
        bytes memory wrong = ZEC_KEY;
        wrong[0] = 0x04;
        vm.expectRevert(ZecProofDesk.BadKey.selector);
        new ZecProofDesk(money, semaphore, good, wrong);
        vm.expectRevert(ZecProofDesk.BadHeaderChain.selector);
        new ZecProofDesk(money, semaphore, ZcashHeaderChain(address(1)), ZEC_KEY);
    }

    function _flip(bytes32 b) internal pure returns (bytes32 r) {
        for (uint256 i; i < 32; ++i) r |= bytes32(b[i]) >> (8 * (31 - i));
    }
}
