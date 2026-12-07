# TLC: cổng chỉ ràng buộc (N), `Δ` theo từng kênh, `τ` và `D` khác nhau

Phục vụ [09](../../../docs/research/09_proofs.md) Bổ đề 5-Δ (bản 01/12/2026), 5′, Hệ quả 5.4 và mục 7.4. `CQ5.tla` là biến thể của [models/ClaimQueueCommit.tla](../../../models/ClaimQueueCommit.tla); `models/` không đổi. Khác bốn điểm:

1. **Cổng chỉ ràng buộc (N).** (K), (T) chỉ kiểm lúc ghi; request đang chạy bị hủy lúc nào cũng được.
2. **DBF chỉ đếm phí đã ghi** của kênh khác (`Q_t`, 09 mục 1.3); giữ chỗ chỉ tính vào (N).
3. **`Δ` theo từng kênh:** worker rảnh để một kênh gấp chờ tối đa `Δ` tick, tính từ lúc muộn hơn giữa "kênh thành gấp" và "worker rảnh".
4. **`τ` và `D` khác nhau giữa các kênh** (ghi "kênh 1/các kênh khác").

Bất biến kiểm ở lượt `ts-*` (request hai bước): P2, Covered, Counter, (J1-Δ), (J2-Δ), WaitOK. Lượt `ind-*` kiểm (J1-Δ), (J2-Δ) là quy nạp với request một bước: mọi trạng thái thỏa bất biến là trạng thái đầu. Kênh lớp F, `m = 1`. Kỳ vọng ghi trong `run.py` trước khi chạy; `neg-tau2`, `neg-tau2-D6`, `ind-d0-tau2`, `ind-d0-tau2-D6` được thêm sau khi thấy `neg-tau`.

| Lượt | Tham số | Kỳ vọng | Kết quả | Trạng thái phân biệt |
| --- | --- | --- | --- | --- |
| ts-d1 | 2 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 1, `L′` 2, `D` 7, `τ` 0, handler ≤ 2 | giữ | giữ | 292881 |
| ts-d0-L2 | 2 kênh, ký quỹ 2, `B` 1, `L` 2, `Δ` 0, `L′` 2, `D` 8, `τ` 0, handler ≤ 2 | giữ | giữ | 415201 |
| ts-d1-L2 | 2 kênh, ký quỹ 2, `B` 1, `L` 2, `Δ` 1, `L′` 3, `D` 10, `τ` 0, handler ≤ 2 | giữ | giữ | 667143 |
| ts-d2 | 2 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 2, `L′` 3, `D` 10, `τ` 0, handler ≤ 3 | giữ | giữ | 859238 |
| ts-d1-B2 | 2 kênh, ký quỹ 3, `B` 2, `L` 1, `Δ` 1, `L′` 2, `D` 7, `τ` 0, handler ≤ 2 | giữ | giữ | 4133424 |
| ts-d1-tau | 2 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 1, `L′` 2, `D` 8, `τ` 1/0, handler ≤ 2 | giữ | giữ | 373741 |
| ts-d1-D | 2 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 1, `L′` 2, `D` 8/7, `τ` 0, handler ≤ 2 | giữ | giữ | 332019 |
| ts-d1-tau-D | 2 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 1, `L′` 2, `D` 10/9, `τ` 2/0, handler ≤ 2 | giữ | giữ | 514671 |
| ts-d1-3ch | 3 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 1, `L′` 2, `D` 7, `τ` 0, handler ≤ 1 | giữ | giữ | 34659676 |
| ts-d1-3ch-N | 3 kênh, ký quỹ 1, `B` 1, `L` 1, `Δ` 1, `L′` 2, `D` 7, `τ` 0, handler ≤ 1 | giữ | giữ | 165171 |
| ind-d1 | 2 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 1, `L′` 2, `D` 6, `τ` 0 | giữ | giữ | 28980 |
| ind-d2 | 2 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 2, `L′` 3, `D` 7, `τ` 0 | giữ | giữ | 40872 |
| ind-d1-L2 | 2 kênh, ký quỹ 2, `B` 1, `L` 2, `Δ` 1, `L′` 3, `D` 7, `τ` 0 | giữ | giữ | 42744 |
| ind-d1-tau | 2 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 1, `L′` 2, `D` 7, `τ` 1/0 | giữ | giữ | 37284 |
| ind-d1-D | 2 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 1, `L′` 2, `D` 7/6, `τ` 0 | giữ | giữ | 33086 |
| ind-d1-tau-D | 2 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 1, `L′` 2, `D` 9/8, `τ` 0/2 | giữ | giữ | 51742 |
| ind-d0-tau2 | 2 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 0, `L′` 1, `D` 6, `τ` 0/2 | giữ | giữ | 42562 |
| ind-d0-tau2-D6 | 3 kênh, ký quỹ 1, `B` 1, `L` 1, `Δ` 0, `L′` 1, `D` 6, `τ` 0/3 | giữ | giữ | 27436 |
| ind-d1-3ch | 3 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 1, `L′` 2, `D` 5, `τ` 0 | giữ | giữ | 1864340 |
| ind-d1-B2-3ch | 3 kênh, ký quỹ 2, `B` 2, `L` 1, `Δ` 1, `L′` 2, `D` 5, `τ` 0 | giữ | giữ | 3973022 |
| neg-L | 2 kênh, ký quỹ 3, `B` 1, `L` 1, `Δ` 1, `L′` 1, `D` 4, `τ` 0, handler ≤ 1 | vi phạm | vi phạm (J1D) | 50681 |
| neg-ind-L | 2 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 1, `L′` 1, `D` 6, `τ` 0 | vi phạm | vi phạm (IndInv) | 50420 |
| neg-noBind | 1 kênh, ký quỹ 3, `B` 1, `L` 2, `Δ` 0, `L′` 2, `D` 8, `τ` 0, handler ≤ 0, không kiểm lúc ghi | vi phạm | vi phạm (J1D) | 899 |
| neg-noN | 3 kênh, ký quỹ 1, `B` 1, `L` 2, `Δ` 0, `L′` 2, `D` 5, `τ` 0, handler ≤ 0, không có (N) | vi phạm | vi phạm (J1D) | 2601 |
| neg-tau | 2 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 1, `L′` 2, `D` 7, `τ` 0/2, (N) dùng `τ` = 0 | vi phạm | giữ **khác kỳ vọng** | 58961 |
| neg-tau2 | 2 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 0, `L′` 1, `D` 4, `τ` 0/2, (N) dùng `τ` = 0 | vi phạm | vi phạm (IndInv) | 21172 |
| neg-tau2-D6 | 3 kênh, ký quỹ 1, `B` 1, `L` 1, `Δ` 0, `L′` 1, `D` 6, `τ` 0/3, (N) dùng `τ` = 0 | vi phạm | giữ **khác kỳ vọng** | 45828 |
| wit-exposed | 2 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 1, `L′` 2, `D` 7, `τ` 0, handler ≤ 2 | vi phạm | vi phạm (NoExposedPaid) | 247 |
| wit-refused | 2 kênh, ký quỹ 2, `B` 1, `L` 1, `Δ` 1, `L′` 2, `D` 7, `τ` 0, handler ≤ 2 | vi phạm | vi phạm (NoRefused) | 1494 |

- **Giữ** ở cả 10 lượt hai bước (lớn nhất 34 659 676 trạng thái, 3 kênh) và cả 10 lượt quy nạp.
- **Đối chứng âm vi phạm:** dùng `L` thay `L + Δ` (`neg-L`, `neg-ind-L`), bỏ kiểm lúc ghi (`neg-noBind`), bỏ (N) ở cổng (`neg-noN`), bỏ `τ` khỏi (N) (`neg-tau2`). Hai lượt `wit-*` cho biết mô hình thật sự tới được hàng lộ đang bay và lần ghi bị từ chối.
- **Hai lượt khác kỳ vọng**, đều là đối chứng âm không đủ sát: `neg-tau` (với `L = 1`, `Δ = 1` lúc lệnh rút được thấy giao dịch đang bay chỉ còn 0 tick, nên phần `τ` thiếu bị che); `neg-tau2-D6` (ký quỹ 1 nên kênh đang bay không thể có hàng chờ, hàng đợi không dài tới cận). `neg-tau2` là bộ tham số sát cận và vi phạm.

Kết quả giữ chỉ nói về các cấu hình đã chạy. Chạy lại: `python -X utf8 run.py` (cần `tools/jdk`, `tools/tla`; dưới 20 phút, tối đa 3 GB RAM). Log và cấu hình từng lượt nằm cạnh file này.
