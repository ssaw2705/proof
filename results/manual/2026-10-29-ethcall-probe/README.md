# Đo ngữ cảnh của `eth_call` trên Anvil cho ví thử lớp X, 29/10/2026

Phép đo này là bước "đo trước" của `docs/research/08_implementation_plan.md` dòng ví test, và của `docs/reports/2026-10-29_plan_to_draft.md` mục 3: Anvil đặt `tx.origin` và `tx.gasprice` là bao nhiêu khi `eth_call` thiếu trường `from` hoặc trường phí. Không có thanh toán, không có claim.

## Thiết lập

- Anvil cục bộ của giai đoạn i (fixture Base Sepolia, Anvil 1.5.1, hardfork prague). Basefee lúc đo là 7 wei; `eth_gasPrice` trả 1000000007.
- `TestWallet` (`testbed/contracts/src/TestWallet.sol`), owner #5, deploy ở `0xd8210211fA85c636C4e74226e9Cf5b11A5c88599` (tx `0x2505734d1ab82139d7aec60c683e611cb70a55179f9e1ea4d241572e09cc72a1`).
- Chữ ký: owner ký thẳng digest `keccak256("probe")` (`cast wallet sign --no-hash`).
- Với mỗi `mode`, gọi `eth_call` tới `isValidSignature(digest, sig)` ở khối `latest` bằng `cast rpc eth_call`, với năm dạng tham số.

## Kết quả

`0x1626ba7e` là chữ ký hợp lệ, `0xffffffff` là không hợp lệ.

| `mode` | (1) không `from`, không phí | (2) `from` = #0, không phí | (3) `from` = #0, `gasPrice` 1 gwei | (4) `from` = #0, phí EIP-1559 | (5) không `from`, `gasPrice` 1 gwei |
| --- | --- | --- | --- | --- | --- |
| ALWAYS | hợp lệ | hợp lệ | hợp lệ | hợp lệ | hợp lệ |
| ORIGIN_ZERO | hợp lệ | **không** | **không** | **không** | hợp lệ |
| GASPRICE_ZERO | hợp lệ | hợp lệ | **không** | **không** | **không** |
| NEVER | không | không | không | không | không |

Đọc kết quả:
- Khi `eth_call` thiếu `from`, Anvil đặt `tx.origin = 0`.
- Khi `eth_call` thiếu cả `gasPrice` lẫn `maxFeePerGas`, Anvil đặt `tx.gasprice = 0`.
- Khi thực thi thật, `tx.origin` là người gửi (khác 0) và `tx.gasprice` ≥ basefee (7 wei > 0), nên cả ORIGIN_ZERO lẫn GASPRICE_ZERO đều trả không hợp lệ. Kết luận này suy ra từ ngữ nghĩa EVM, **chưa đo** bằng một giao dịch claim thật.

## Facilitator mô phỏng với `from` nào

Kế hoạch (mục 3) chọn ORIGIN_ZERO cho ca X_ctx tĩnh, với lý do facilitator SDK mô phỏng claim bằng `readContract(claimWithSignature)` mà không truyền `account`, nên `from = 0x0`. Ở mức SDK thì đúng là SDK không truyền `account`. Nhưng signer của facilitator được dựng như ví dụ chính thức (`examples/typescript/facilitator/batch-settlement/index.ts`, x402 e95b0666). Ở đó `readContract` đi qua `createWalletClient({ account: evmAccount, … }).extend(publicActions)`, và action `call` của viem 2.57.2 lấy `client.account` làm `from` mặc định (`viem/_esm/actions/public/call.js`, dòng 49).

Đã chạy để kiểm: bắt tham số `eth_call` mà `readContract` của một wallet client có `account` gửi đi, kết quả là `{"from":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","to":…,"data":…}`. Lời gọi có `from` = ví relay và không có trường phí, tức dạng (2) ở bảng trên.

Hệ quả cho việc 2, rút từ phép đo, **chưa chạy với facilitator**:
- Với facilitator dựng như ví dụ, ORIGIN_ZERO cho cùng kết quả ở mô phỏng và ở thực thi (đều không hợp lệ). Ca X_ctx tĩnh dùng chế độ này sẽ không tách được mô phỏng khỏi thực thi.
- GASPRICE_ZERO hợp lệ ở dạng (2), tức lúc mô phỏng, và không hợp lệ khi thực thi. Đây là chế độ tách được hai lúc này trên Anvil với facilitator dựng như ví dụ.
- Kết quả phụ thuộc cách dựng signer và RPC. Một facilitator dựng `readContract` từ public client không có `account` sẽ gửi dạng (1), và khi đó cả hai chế độ đều tách được.

## Lệnh

```bash
D=$(cast keccak "probe"); S=$(cast wallet sign --no-hash $D --private-key <khóa #5>)
DATA=$(cast calldata "isValidSignature(bytes32,bytes)" $D $S)
cast rpc --rpc-url http://127.0.0.1:8545 eth_call '{"to":"<ví>","data":"'$DATA'"}' latest
cast rpc --rpc-url http://127.0.0.1:8545 eth_call '{"from":"0xf39F…2266","to":"<ví>","data":"'$DATA'","gasPrice":"0x3b9aca07"}' latest
```

Lệnh deploy trong kế hoạch đặt `--constructor-args` trước `--private-key`. Với forge 1.5.1, `--constructor-args` nhận mọi tham số phía sau nó, nên lệnh báo `Error accessing local wallet`. Phải đặt `--constructor-args` ở cuối lệnh.
