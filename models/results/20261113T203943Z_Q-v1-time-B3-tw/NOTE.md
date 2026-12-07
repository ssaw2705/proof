# Ghi chú phân loại (thêm ngày 14/11/2026)

`summary.json` của lượt này ghi `outcome = budget`. Nhãn đó **sai**:

- `tlc.log` dòng 21 ghi `Error: Invariant P2 is violated.` ngay sau dòng tiến độ cuối lúc 03:41:47 (giờ máy), tức TLC tìm thấy vi phạm trong khoảng 2–3 phút kể từ lúc bắt đầu 03:39:43.
- Sau đó TLC dựng lại trace và kết thúc lúc 07:00:37 ("Finished in 03h 20min"). Ngân sách khai báo là 30 phút; `subprocess.run(timeout=…)` của runner cũ không dừng được tiến trình java trên Windows, nên tiến trình chạy tới hết. Ngân sách thời gian vì vậy **bị vượt** (3 giờ 20 phút), dù vi phạm được tìm trong ngân sách.
- Runner cũ gán `budget` khi hết giờ mà không xét log. Runner đã sửa ngày 14/11/2026: dừng cả cây tiến trình (`taskkill /T`) và ưu tiên vi phạm có trong log.

Phân loại đúng: **violate (P2)**, trace 32 trạng thái, 5715570 trạng thái phân biệt khi kết thúc. `trace.txt` được sinh từ `tlc.log` bằng `compact_trace` của `models/run.py` ngày 14/11/2026. Không sửa `summary.json`, `tlc.log` hay `SHA256SUMS` gốc; `trace.txt` và file này không có trong `SHA256SUMS`.
