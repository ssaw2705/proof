# DBF trên phí đã ghi: kiểm bằng bản sao của ClaimQueueCommit.tla

09 mục 1.3 định nghĩa hàng chờ `Q_t` trên `ch` đã ghi. Engine v3 tính cả giữ chỗ của kênh khác trong DBF; engine v4 chỉ tính phí đã ghi và kiểm lại lúc ghi. `CQC.tla` là bản sao của `models/ClaimQueueCommit.tla` với DBF đọc `ch` của kênh khác thay cho mức đã nhận ở cổng `chA`; phần còn lại giữ nguyên, kể cả bộ đếm (N) vẫn đếm giữ chỗ. `models/` không đổi.

| Cấu hình | Tham số | Kỳ vọng | Kết quả | Trạng thái |
| --- | --- | --- | --- | --- |
| full | 2 kênh, B = 1, L = 1, Δ = 1 | giữ | giữ | 141 321 |
| full-B2 | 2 kênh, B = 2, 3 phí | giữ | giữ | 2 015 141 |
| full-L2 | L = 2 | giữ | giữ | 315 848 |
| full-L2-B2 | L = 2, B = 2 | giữ | giữ | 346 225 |
| full-d2 | Δ = 2 | giữ | giữ | 410 470 |
| full-3ch | 3 kênh | giữ | giữ | 16 127 832 |
| noBind | bỏ kiểm lúc ghi | vi phạm | J1D vi phạm | 1 008 |
| noDelta | khe bằng L, worker phản ứng sau 1 tick | vi phạm | P2 vi phạm | 64 618 |

Bất biến kiểm: P2, Covered, Counter, J1D, J2D. Chạy lại: `python -X utf8 run.py` (cần `tools/jdk` và `tools/tla`; kết quả ghi vào thư mục tạm). Log TLC của từng cấu hình nằm cạnh file này.
