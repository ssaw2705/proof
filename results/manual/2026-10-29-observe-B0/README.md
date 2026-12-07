# Hook quan sát và mất kho B0, 29/10/2026

Lần chạy này kiểm hook quan sát của merchant (`TRUTH_LOG`, `testbed/merchant/index.ts`), cách dựng sổ sự thật (`testbed/harness/ledger.ts`) và oracle (`LEDGER_FROM=observe`). Không có harness; các bước làm bằng tay. Đây là chạy thử công cụ, không phải ca kiểm tra (gần với TC-09, f2 trên B0).

## Các bước

1. Merchant B0 ở cổng 4312, nối qua proxy 4300 tới facilitator 4301. Client là tài khoản sinh từ seed `obs` chỉ số 0.
2. Client gửi 2 request: deposit rồi voucher, cả hai được 200, `chargedCumulativeAmount` lần lượt 1000 và 2000.
3. Dừng merchant rồi khởi động lại. Với B0, kho nằm trong bộ nhớ nên mất; `/_status` trả `channels: []`.
4. Client gửi tiếp 2 request với cùng kênh. Cả hai mang `voucher`, được 200, và `chargedCumulativeAmount` lần lượt là **1000** và **2000**.
5. `POST 4312/_admin/claim`: claim 1 voucher (tx `0xa26b1101…93e5`), rồi settle (tx `0x02e80b9a…1a99`).
6. Chạy oracle trên khối 47598615–47598664 với `LEDGER_FROM=observe`.

## Quan sát

`truth-observe.jsonl` có 8 dòng, mỗi request hai dòng:
- Lần ghi giữ chỗ: lần đầu tạo bản ghi `null → 0`, các lần sau giữ nguyên `charged`, ví dụ `1000 → 1000`.
- Lần commit: `charged` tăng thêm 1000.

Sau khi khởi động lại, bản ghi được tạo lại với `null → 0` chứ không phải với 2000.

Như vậy, khi B0 mất kho, SDK tạo lại bản ghi từ trạng thái trên chuỗi (`totalClaimed = 0`, vì chưa claim gì). Client cũng tính lại từ đó, nên ký voucher mới cho đoạn `(0, 2000]` lần thứ hai. Hai request đầu đã được phục vụ, nhưng merchant không còn chứng cứ để thu phần đó. Đây là đúng tình huống epoch của 03 mục 3.2.1 (ví dụ NX-03).

## Kết quả oracle (`oracle.json`, `obligations.jsonl`)

| Epoch | Đoạn | Nhãn |
| --- | --- | --- |
| 1 | (0, 1000], (1000, 2000] | `F`, nguyên nhân `recreated` (đóng epoch lúc bản ghi được tạo lại) |
| 2 | (0, 1000], (1000, 2000] | `C`, claim `0xa26b1101…93e5` |

- Tổng: `C = 2000`, `F = 2000`, trên 4000 nghĩa vụ.
- Kiểm phía nghĩa vụ đạt. Kiểm phía dòng tiền đạt: delta `(0, 2000]` được phân bổ hết cho epoch 2, không đơn vị nào bị phân bổ hai lần.

Chuỗi quan sát này được chép vào `testbed/test/ledger.test.ts` để làm test hồi quy.
