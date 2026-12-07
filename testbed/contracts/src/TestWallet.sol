// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";

/// @title Ví thử cho lớp X (docs/reports/protocol_v2_3.md, lớp X)
/// @notice Ví ERC-1271 của một owner EOA; `mode` quyết định khi nào chữ ký đúng của owner được chấp nhận.
///         Chỉ dùng trên Anvil. Lỗi do ví này gây ra được ghi là lỗi tổng hợp.
/// @dev ORIGIN_ZERO: facilitator SDK mô phỏng claim bằng eth_call không truyền `from`, nên tx.origin = 0 trong mô
///      phỏng và bằng ví relay khi thực thi. GASPRICE_ZERO: để đo giá gas mà node đặt cho eth_call không có trường phí.
///      NUMBER_EVEN, NUMBER_ODD: hợp lệ ở khối có số chẵn (lẻ). eth_call ở "latest" chạy với block.number của khối mới nhất
///      n, giao dịch sớm nhất vào khối n + 1, nên mô phỏng nào cho kết quả hợp lệ thì thực thi ở khối kế không hợp lệ,
///      kể cả khi mô phỏng có đủ from và gasPrice (GT-11(a), Đ9 b).
///      Chữ ký sai định dạng trả giá trị không hợp lệ thay vì revert (dùng tryRecover).
contract TestWallet is IERC1271 {
    enum Mode {
        ALWAYS,
        NEVER,
        ORIGIN_ZERO,
        GASPRICE_ZERO,
        NUMBER_EVEN,
        NUMBER_ODD
    }

    bytes4 internal constant MAGIC = 0x1626ba7e;
    bytes4 internal constant INVALID = 0xffffffff;

    address public immutable owner;
    Mode public mode;

    event ModeSet(Mode mode);

    error NotOwner();
    error BadMode();

    constructor(address owner_) {
        owner = owner_;
    }

    function setMode(uint8 m) external {
        if (msg.sender != owner) revert NotOwner();
        if (m > uint8(Mode.NUMBER_ODD)) revert BadMode();
        mode = Mode(m);
        emit ModeSet(Mode(m));
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(hash, signature);
        if (err != ECDSA.RecoverError.NoError || signer != owner) return INVALID;
        Mode m = mode;
        if (m == Mode.ALWAYS) return MAGIC;
        if (m == Mode.ORIGIN_ZERO && tx.origin == address(0)) return MAGIC;
        if (m == Mode.GASPRICE_ZERO && tx.gasprice == 0) return MAGIC;
        if (m == Mode.NUMBER_EVEN && block.number % 2 == 0) return MAGIC;
        if (m == Mode.NUMBER_ODD && block.number % 2 == 1) return MAGIC;
        return INVALID;
    }
}
