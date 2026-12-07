// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {TestWallet} from "../src/TestWallet.sol";

/// Kiểm đơn vị của TestWallet (docs/reports/protocol_v2_3.md, lớp X): với mỗi `mode`,
/// isValidSignature trả đúng dưới vm.prank (tx.origin) và vm.txGasPrice.
contract TestWalletTest is Test {
    bytes4 internal constant MAGIC = 0x1626ba7e;
    bytes4 internal constant INVALID = 0xffffffff;

    uint256 internal ownerKey = 0xA11CE;
    uint256 internal otherKey = 0xB0B;
    address internal owner;
    address internal relay = address(0xFAC);
    TestWallet internal wallet;
    bytes32 internal digest = keccak256("voucher");

    function setUp() public {
        owner = vm.addr(ownerKey);
        wallet = new TestWallet(owner);
    }

    function _sig(uint256 key) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _setMode(TestWallet.Mode m) internal {
        vm.prank(owner);
        wallet.setMode(uint8(m));
    }

    function test_DefaultModeIsAlways() public view {
        assertEq(uint8(wallet.mode()), uint8(TestWallet.Mode.ALWAYS));
        assertEq(wallet.isValidSignature(digest, _sig(ownerKey)), MAGIC);
    }

    function test_RejectsOtherSigner() public view {
        assertEq(wallet.isValidSignature(digest, _sig(otherKey)), INVALID);
    }

    function test_MalformedSignatureDoesNotRevert() public view {
        assertEq(wallet.isValidSignature(digest, hex"1234"), INVALID);
    }

    function test_Never() public {
        _setMode(TestWallet.Mode.NEVER);
        assertEq(wallet.isValidSignature(digest, _sig(ownerKey)), INVALID);
    }

    function test_OriginZero() public {
        _setMode(TestWallet.Mode.ORIGIN_ZERO);
        bytes memory sig = _sig(ownerKey);
        // Mô phỏng: eth_call không có `from` nên tx.origin = 0.
        vm.prank(address(0), address(0));
        assertEq(wallet.isValidSignature(digest, sig), MAGIC);
        // Thực thi: tx.origin là ví relay.
        vm.prank(relay, relay);
        assertEq(wallet.isValidSignature(digest, sig), INVALID);
        // Chữ ký của người khác vẫn bị từ chối khi tx.origin = 0.
        vm.prank(address(0), address(0));
        assertEq(wallet.isValidSignature(digest, _sig(otherKey)), INVALID);
    }

    function test_GasPriceZero() public {
        _setMode(TestWallet.Mode.GASPRICE_ZERO);
        bytes memory sig = _sig(ownerKey);
        vm.txGasPrice(0);
        assertEq(wallet.isValidSignature(digest, sig), MAGIC);
        vm.txGasPrice(1 gwei);
        assertEq(wallet.isValidSignature(digest, sig), INVALID);
    }

    function test_NumberParity() public {
        bytes memory sig = _sig(ownerKey);
        vm.txGasPrice(1 gwei);
        for (uint256 n = 100; n < 104; n++) {
            vm.roll(n);
            _setMode(TestWallet.Mode.NUMBER_EVEN);
            assertEq(wallet.isValidSignature(digest, sig), n % 2 == 0 ? MAGIC : INVALID);
            _setMode(TestWallet.Mode.NUMBER_ODD);
            assertEq(wallet.isValidSignature(digest, sig), n % 2 == 1 ? MAGIC : INVALID);
        }
    }

    function test_AlwaysIgnoresOriginAndGasPrice() public {
        bytes memory sig = _sig(ownerKey);
        vm.txGasPrice(1 gwei);
        vm.prank(relay, relay);
        assertEq(wallet.isValidSignature(digest, sig), MAGIC);
    }

    function test_SetModeOnlyOwner() public {
        vm.prank(relay);
        vm.expectRevert(TestWallet.NotOwner.selector);
        wallet.setMode(uint8(TestWallet.Mode.NEVER));
    }

    function test_SetModeRejectsUnknownMode() public {
        vm.prank(owner);
        vm.expectRevert(TestWallet.BadMode.selector);
        wallet.setMode(6);
    }

    function test_SetModeEmits() public {
        vm.expectEmit(address(wallet));
        emit TestWallet.ModeSet(TestWallet.Mode.ORIGIN_ZERO);
        _setMode(TestWallet.Mode.ORIGIN_ZERO);
    }
}
