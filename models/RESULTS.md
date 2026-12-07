# Kết quả WP2: kiểm bộ rule bằng mô hình hữu hạn

> **Trạng thái (theo các lượt tới ngày 14/11/2026): đã chạy kiểm ở kích thước nhỏ (mục 3, 7), ở một số kích thước lớn hơn (mục 8) và các lượt có mục tiêu ở mục 9; chưa chứng minh.**
>
> "Giữ" (`hold`) nghĩa là TLC duyệt hết không gian trạng thái của cấu hình đó mà không thấy bất biến nào bị vi phạm. Kết quả không suy ra cho kích thước lớn hơn, cũng không suy ra cho hiện thực.
>
> Tài liệu liên quan: chứng minh viết tay ở [09](../docs/research/09_proofs.md); phát hiện và changelog bộ rule v1 → v2 ở [07, mục 11](../docs/research/07_review_log.md#11-kết-quả-wp2-và-đề-xuất-sửa-bộ-rule-28102026); cách chạy và trừu tượng hóa ở [README.md](README.md).
>
> Bảng ở mục 3 sinh bằng `python models/run.py summary`, bảng ở mục 7.2 bằng `python models/run_queue.py summary`. Hai lệnh lấy lượt mới nhất của mỗi tên. Chạy lại bây giờ, chúng in lượt chạy lại ở mục 9 (G4-SR16-on trên `414a428c`, Q-IND-3x2 trên `51450c23`) thay cho lượt ở mục 3 và 7.2, và thêm ở cuối bảng các lượt ở mục 8 và 9.

## 1. Môi trường

| Mục | Giá trị |
| --- | --- |
| Mô hình | `models/BatchSettlement.tla`, sha256 `795491b67dfdd049c47d57593f699bd7e8d1ef1ff4a745615d66415fc6727431` cho mọi lượt ở mục 3 |
| TLC | 2.19 of 08 August 2024 (rev 5a47802), `tla2tools.jar` v1.7.4, sha256 `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88` |
| JVM | Temurin 21.0.12.1, `-XX:+UseParallelGC -Xmx4g`, 8 worker |
| Máy | Máy Windows 11 của nhóm. Chiến dịch trên bản mô hình ở mục 3 chạy ngày 28/10/2026, từ 15:15 tới 16:14 giờ Việt Nam |
| Chạy lại | `python models/run.py run <tên lượt>` từ thư mục gốc; mỗi lần chạy tạo thư mục mới, không ghi đè |

## 2. Nhóm cấu hình

Cấu hình gốc (`BASE` trong `run.py`):

| Tham số | Giá trị |
| --- | --- |
| Kênh, ký quỹ mỗi kênh | 2 kênh, ký quỹ 2 |
| Thời gian | `D = 4`, `L_max = 1`, `τ_obs = 0`, `m = 1`, chân trời 8 tick |
| Worker | `B = 1` hàng mỗi giao dịch |
| Request và lệnh rút | tối đa 2 request mỗi kênh, 1 lệnh rút mỗi kênh |
| Lớp X | `cap = 1`, `Γ_X = 1`, `k_q = 1`, `XReserve = 0` |
| Bộ đếm | `ρ = 2` |

Mỗi nhóm đổi một số tham số và bật một tập hành vi.

Cột cuối của bảng dưới tính từ B-SR4(b), rule chỉ cho một kênh chuyển sang `U_fin > 0` khi `ρ·(n + 1) ≤ N_max`, với `N_max = B·⌊(D − τ_obs − m − L − XReserve·L)/L⌋`. Khi số kênh tối đa có `U_fin > 0` không nhỏ hơn số kênh, bộ đếm không bao giờ chặn.

| Nhóm | Mô tả | Khác cấu hình gốc | Hành vi bật | `N_max`, `ρ` → số kênh tối đa có `U_fin > 0` |
| --- | --- | --- | --- | --- |
| R | Rút tiền, thời gian, năng lực claim | 3 kênh, chân trời 9, 2 lệnh rút mỗi kênh | WITHDRAW | 2, 2 → 1 |
| R1 | Chỉ chế độ lượng, bộ đếm `ρ = 1` | 3 kênh, `D = 5`, `ρ = 1`, chân trời 9 | WITHDRAW | 3, 1 → 3 |
| R6 | Chế độ thời gian, năng lực rộng hơn | 3 kênh, `D = 6`, chân trời 10 | WITHDRAW | 4, 2 → 2 |
| RSA | Kênh 1 được phục vụ lại nhiều lần, chế độ lượng | 3 kênh; kênh 1 ký quỹ 5, tối đa 4 request; kênh khác ký quỹ 1, 1 request; `D = 5`, `ρ = 1`, chân trời 7 | WITHDRAW | 3, 1 → 3 |
| RST | Kênh 1 được phục vụ lại nhiều lần, chế độ thời gian | 3 kênh; kênh 1 ký quỹ 6, tối đa 6 request; kênh khác ký quỹ 1, 1 request; `D = 8`, chân trời 9 | WITHDRAW | 6, 2 → 3 |
| S | Lỗi kho và server | chân trời 6 | DEPOSIT_PENDING, CRASH, ROLLBACK, REFUND, CONCURRENT, WITHDRAW | 2, 2 → 1 |
| X | Kênh 1 lớp X_ctx, kênh 2 lớp F | `D = 6`, `B = 2`, `XReserve = 1` | WITHDRAW | 6, 2 → 2 |
| XC | Kênh 1, 2 lớp X_ctx; kênh 3 lớp F | 3 kênh, `D = 6`, `B = 2`, `XReserve = 2` | WITHDRAW, CONCURRENT | 4, 2 → 2 |
| XT | Kênh 1 lớp X_tx, kênh 2 lớp F | `D = 6`, `B = 2`, `XReserve = 1` | WITHDRAW, REVOKE | 6, 2 → 2 |
| G4 | Worker ngừng từ `t = 2` tới `t = 5` | chân trời 9 | WITHDRAW, ENVFAIL | 2, 2 → 1 |
| TAU | Server thấy lệnh rút trễ một tick | 3 kênh, `D = 5`, `τ_obs = 1`, chân trời 9 | WITHDRAW | 2, 2 → 1 |
| TAUS | Như TAU, cộng phục vụ lại nhiều lần và năng lực sát | 3 kênh; kênh 1 ký quỹ 5, tối đa 4 request; kênh khác ký quỹ 1, 1 request; `D = 5`, `τ_obs = 1`, `ρ = 1`, chân trời 8 | WITHDRAW | 2, 1 → 2 |

Mô hình chỉ đi tới chân trời đã cho, nên chỉ lệnh rút có hạn `d` nằm trong chân trời mới được kiểm trọn P2. Với mỗi nhóm, chân trời được chọn để lệnh rút sớm nhất có hạn trước chân trời ít nhất một tick.

Bất biến kiểm của nhóm R, R1, R6, RSA, RST, S, G4, TAU, TAUS là `P3_Collect`, `P2_Deadline`, `NoStuck`. Nhóm X, XC, XT kiểm thêm `P4_XExposure` và `FailBound`. Một số lượt thay tập bất biến (ghi trong `summary.json`), ví dụ lượt nhân chứng.

## 3. Bảng kết quả

Bảng cố định theo bản mô hình `795491b6`: mỗi tên lượt lấy lượt mới nhất trên bản đó không bị đánh dấu `ABORTED.txt`. Lượt G4-SR16-on chạy lại trên `414a428c` ghi ở mục 9.
- Cột "Va chạm FP" là ước lượng lạc quan của TLC về xác suất hai trạng thái khác nhau trùng fingerprint. Ước lượng này chỉ có ở lượt giữ.
- Cột "Mô hình" là 8 ký tự đầu của sha256 mô hình.

| Lượt | Nhóm | Mục đích | Ánh xạ | Kỳ vọng | Kết quả | Bất biến vi phạm | Trạng thái phân biệt | Độ sâu | Độ dài trace | Thời gian | Va chạm FP | Mô hình | Thư mục |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R-DU | R | Đủ: mọi rule bật | GT-12 a; Đ6, ĐK-L | hold | **hold** | — | 11776414 | 31 | — | 02min 05s | 1.1E-5 | `795491b6` | `20261028T082938Z_R-DU` |
| R-P5 | R | Không rỗng: có phí được claim (nhân chứng) | P5 | violate | **violate** | W_P5_NoPaid | 1582 | 9 | 5 | 00s | — | `795491b6` | `20261028T081804Z_R-P5` |
| R-off-SR3 | R | Tắt B-SR3 (chế độ lượng) | B-SR3; T1 | ? | **hold** | — | 9921239 | 31 | — | 01min 40s | 7.3E-6 | `795491b6` | `20261028T083144Z_R-off-SR3` |
| R-off-SR4a | R | Tắt chế độ thời gian | B-SR4(a); T1 | ? | **hold** | — | 10542702 | 31 | — | 01min 12s | 8.2E-6 | `795491b6` | `20261028T083326Z_R-off-SR4a` |
| R-off-SR3-SR4a | R | Tắt cả hai chế độ của vế T | T1 | violate | **violate** | P2_Deadline | 11642 | 10 | 7 | 01s | — | `795491b6` | `20261028T081805Z_R-off-SR3-SR4a` |
| R-off-SR4b | R | Tắt bộ đếm năng lực | B-SR4(b); ĐK-L; TC-15 | violate | **violate** | P2_Deadline | 8225447 | 20 | 18 | 01min 26s | — | `795491b6` | `20261028T082104Z_R-off-SR4b` |
| R-off-SR16 | R | Tắt đích bền | B-SR16; Đ9 (a) | ? | **hold** | — | 11776414 | 31 | — | 01min 13s | 1.1E-5 | `795491b6` | `20261028T083439Z_R-off-SR16` |
| R-off-EDF | R | Thứ tự theo id thay vì hạn sớm nhất | I1 (EDF) | ? | **hold** | — | 11776414 | 31 | — | 01min 05s | 1.1E-5 | `795491b6` | `20261028T083553Z_R-off-EDF` |
| R-off-SR10 | R | Pipeline kiểu SDK cho lớp F | B-SR10; Đ2 | ? | **hold** | — | 11776414 | 31 | — | 01min 20s | 1.1E-5 | `795491b6` | `20261028T083659Z_R-off-SR10` |
| R-DU-rho1 | R | Đủ khi bộ đếm dùng rho = 1 (chế độ thời gian kiểu demand bound) | ĐK-L v2: rho = 1 | ? | **hold** | — | 16913368 | 31 | — | 02min 20s | 2.7E-5 | `795491b6` | `20261028T083821Z_R-DU-rho1` |
| R1-DU | R1 | Đủ ở chế độ lượng | GT-12 a; Đ6, ĐK-L với rho = 1 | hold | **hold** | — | 10594201 | 28 | — | 01min 45s | 8.0E-6 | `795491b6` | `20261028T082232Z_R1-DU` |
| R1-off-EDF | R1 | Thứ tự theo id | I1 (EDF) | violate | **violate** | P2_Deadline | 8712127 | 23 | 21 | 01min 14s | — | `795491b6` | `20261028T082418Z_R1-off-EDF` |
| R1-off-SR4b | R1 | Tắt bộ đếm năng lực | B-SR4(b); TC-15 | ? | **hold** | — | 10594201 | 28 | — | 01min 32s | 8.0E-6 | `795491b6` | `20261028T082534Z_R1-off-SR4b` |
| R6-DU | R6 | Đủ ở chế độ thời gian, hai kênh cùng chờ | GT-12 a; Đ6, ĐK-L | hold | **hold** | — | 20861688 | 29 | — | 02min 53s | 3.4E-5 | `795491b6` | `20261028T084041Z_R6-DU` |
| R6-off-EDF | R6 | Thứ tự theo id | I1 (EDF) | ? | **violate** | P2_Deadline | 4937691 | 18 | 16 | 36s | — | `795491b6` | `20261028T084335Z_R6-off-EDF` |
| R6-off-SR4b | R6 | Tắt bộ đếm năng lực khi N_max ≥ số kênh | B-SR4(b); TC-15; 09 Hệ quả 5.1 | hold | **hold** | — | 22924792 | 29 | — | 03min 41s | 4.5E-5 | `795491b6` | `20261028T084413Z_R6-off-SR4b` |
| RSA-v1 | RSA | Bộ rule v1, chế độ lượng | ĐK-L; I1 | violate | **violate** | P2_Deadline | 2679636 | 24 | 22 | 25s | — | `795491b6` | `20261028T081936Z_RSA-v1` |
| RSA-DU | RSA | Bộ rule v2 (EDFu), chế độ lượng | ĐK-L v2; I1 v2 | hold | **hold** | — | 2949483 | 27 | — | 31s | 5.4E-7 | `795491b6` | `20261028T082002Z_RSA-DU` |
| RSA-off-EDFu | RSA | Bỏ EDFu | I1 v2 | violate | **violate** | P2_Deadline | 2709602 | 23 | 22 | 29s | — | `795491b6` | `20261028T082034Z_RSA-off-EDFu` |
| RST-v1 | RST | Bộ rule v1, chế độ thời gian | ĐK-L; B-SR4(a) | violate | **violate** | P2_Deadline | 11079989 | 20 | 19 | 01min 38s | — | `795491b6` | `20261028T084755Z_RST-v1` |
| RST-DU | RST | Bộ rule v2 (SR4dbf) | ĐK-L v2; B-SR4(a) v2 | hold | **hold** | — | 26144635 | 30 | — | 04min 17s | 5.3E-5 | `795491b6` | `20261028T085336Z_RST-DU` |
| RST-DU-rho1 | RST | Bộ rule v2, rho = 1 | ĐK-L v2: rho = 1 | ? | **hold** | — | 26144635 | 30 | — | 04min 25s | 5.3E-5 | `795491b6` | `20261028T085755Z_RST-DU-rho1` |
| RST-off-SR4dbf-v1time | RST | Chế độ thời gian kiểm từng kênh (bản v1) trong bộ v2 | B-SR4(a) | violate | **violate** | P2_Deadline | 23869815 | 27 | 25 | 04min 01s | — | `795491b6` | `20261028T084934Z_RST-off-SR4dbf-v1time` |
| S-DU | S | Đủ: mọi rule bật | GT-12 a; Đ6 (E, I2) | hold | **hold** | — | 109705967 | 36 | — | 12min 12s | .0016 | `795491b6` | `20261028T090221Z_S-DU` |
| S-off-SR5 | S | Dùng số dư gồm khoản nạp chưa xác nhận | B-SR5; T8 | violate | **violate** | P3_Collect | 20255 | 10 | 6 | 01s | — | `795491b6` | `20261028T081924Z_S-off-SR5` |
| S-off-SR6 | S | Phát hành trước khi ghi bền | B-SR6; T4 | violate | **violate** | P3_Collect | 1765 | 7 | 5 | 00s | — | `795491b6` | `20261028T081927Z_S-off-SR6` |
| S-off-SR8 | S | Không tuần tự theo kênh | B-SR8; T3, T7 | violate | **violate** | P3_Collect | 6647 | 8 | 7 | 01s | — | `795491b6` | `20261028T081928Z_S-off-SR8` |
| S-off-SR12 | S | Khôi phục không nâng baseline lên tc | B-SR12; T4 | violate | **violate** | NoStuck | 48181 | 10 | 8 | 02s | — | `795491b6` | `20261028T081930Z_S-off-SR12` |
| S-SR12r | S | B-SR12 chỉ đồng bộ lúc khôi phục (cách đọc hẹp của 02) | B-SR12; claim đang bay khi khôi phục | violate | **violate** | NoStuck | 47189 | 10 | 9 | 02s | — | `795491b6` | `20261028T081933Z_S-SR12r` |
| X-DU-E3 | X | Đủ cho lớp X, cô lập E3 | GT-12 a; Đ8 (a); Đ9′ (b) | hold | **hold** | — | 63679 | 20 | — | 02s | 2.0E-10 | `795491b6` | `20261028T081814Z_X-DU-E3` |
| X-DU-E2 | X | Đủ cho lớp X, cô lập E2 | Đ9′ (c) | hold | **hold** | — | 60296 | 20 | — | 02s | 1.8E-10 | `795491b6` | `20261028T081817Z_X-DU-E2` |
| X-Cap | X | Hạn mức đạt được (nhân chứng) | Đ8 (b) | violate | **violate** | W_XCapNotReached | 17 | 9 | 2 | 00s | — | `795491b6` | `20261028T081820Z_X-Cap` |
| X-off-SR2 | X | Không hạn mức lớp X | B-SR2; T2b | violate | **violate** | P4_XExposure | 139 | 6 | 3 | 00s | — | `795491b6` | `20261028T081821Z_X-off-SR2` |
| X-off-SR10 | X | Bỏ mô phỏng từng hàng, giữ quy lỗi sau gửi | B-SR10 (E1); Đ9 (b) | ? | **hold** | — | 63679 | 20 | — | 02s | 2.0E-10 | `795491b6` | `20261028T081823Z_X-off-SR10` |
| X-no-isolation | X | Pipeline kiểu SDK, không cô lập | B-SR10; Đ2; T9 | violate | **violate** | FailBound | 4652 | 11 | 8 | 01s | — | `795491b6` | `20261028T081825Z_X-no-isolation` |
| X-off-SR17 | X | Chỉ E1 (mô phỏng từng hàng) | B-SR17; Đ9′ (a); T9 | violate | **violate** | FailBound | 3503 | 9 | 9 | 01s | — | `795491b6` | `20261028T081827Z_X-off-SR17` |
| X-off-SR17-P2 | X | Chỉ E1, có XLOW: kênh lớp F có trễ hạn không | Đ9′ (a); GT-11 | hold | **hold** | — | 198899 | 33 | — | 08s | 1.6E-9 | `795491b6` | `20261028T082332Z_X-off-SR17-P2` |
| X-no-isolation-P2 | X | Không cô lập, có XLOW: kênh lớp F có trễ hạn không | Đ2; T9; GT-1 | hold | **hold** | — | 198899 | 33 | — | 08s | 1.6E-9 | `795491b6` | `20261028T082342Z_X-no-isolation-P2` |
| X-off-SR17-P2-noXLOW | X | Chỉ E1, không XLOW: kênh lớp F trễ hạn | Đ9′ (a); GT-11 | violate | **violate** | P2_Deadline | 74561 | 16 | 16 | 04s | — | `795491b6` | `20261028T082351Z_X-off-SR17-P2-noXLOW` |
| X-no-isolation-P2-noXLOW | X | Không cô lập, không XLOW: kênh lớp F trễ hạn (Đ2) | Đ2; T9; GT-1 | violate | **violate** | P2_Deadline | 74194 | 16 | 15 | 04s | — | `795491b6` | `20261028T082357Z_X-no-isolation-P2-noXLOW` |
| X-DU-E2-r0 | X | E2 không trừ khe cho lớp X (XReserve = 0) | 09 Hệ quả 5.2 (E2: r = 0) | hold | **hold** | — | 60296 | 20 | — | 02s | 1.8E-10 | `795491b6` | `20261028T081836Z_X-DU-E2-r0` |
| X-DU-E3-r0 | X | E3 với XLOW, không trừ khe cho lớp X (XReserve = 0) | 09 Hệ quả 5.2 (E3 với XLOW: r = 0) | hold | **hold** | — | 63679 | 20 | — | 02s | 2.0E-10 | `795491b6` | `20261028T081748Z_X-DU-E3-r0` |
| XC-DU-E3 | XC | Đủ với hai kênh lớp X và request đồng thời, cô lập E3 | Đ8 (a), (d); Đ9′ (b) với n_A = 2; 09 Hệ quả 5.2; TC-20 một phần | hold | **hold** | — | 3272184 | 25 | — | 37s | 7.5E-7 | `795491b6` | `20261028T081536Z_XC-DU-E3` |
| XC-DU-E2 | XC | Như trên, cô lập E2 | Đ9′ (c); 09 Hệ quả 5.2 | hold | **hold** | — | 3092238 | 25 | — | 37s | 6.8E-7 | `795491b6` | `20261028T081844Z_XC-DU-E2` |
| XC-off-SR2 | XC | Không hạn mức lớp X | B-SR2; Đ8 (d) | violate | **violate** | P4_XExposure | 143 | 6 | 3 | 00s | — | `795491b6` | `20261028T081923Z_XC-off-SR2` |
| XC-DU-E3-noXLOW | XC | E3 cho hàng lớp X đi chung lô với hàng gấp của kênh PA ≠ 0 (phản ví dụ PH-08) | 09 Hệ quả 5.2; 07 mục 11 PH-08 | violate | **violate** | P2_Deadline | 2808029 | 22 | 19 | 27s | — | `795491b6` | `20261028T081615Z_XC-DU-E3-noXLOW` |
| XC-DU-E3-DBFR | XC | Cách thứ hai cho PH-08: phép kiểm DBF trừ thêm XReserve khe | 09 Hệ quả 5.2 (E3, cách b) | hold | **hold** | — | 2397032 | 25 | — | 27s | 3.8E-7 | `795491b6` | `20261028T081643Z_XC-DU-E3-DBFR` |
| XC-DU-E3-r0 | XC | E3 với XLOW, không trừ khe cho lớp X (XReserve = 0) | 09 Hệ quả 5.2 (E3 với XLOW: r = 0) | hold | **hold** | — | 3272184 | 25 | — | 36s | 7.5E-7 | `795491b6` | `20261028T081711Z_XC-DU-E3-r0` |
| XT-DU-E3 | XT | Đủ cho lớp X_tx, cô lập E3 | GT-12 a; Đ8; Đ9 (b) | hold | **hold** | — | 257819 | 24 | — | 03s | 4.3E-9 | `795491b6` | `20261028T081839Z_XT-DU-E3` |
| XT-off-SR2 | XT | Không hạn mức lớp X | B-SR2; T2b | violate | **violate** | P4_XExposure | 141 | 7 | 4 | 00s | — | `795491b6` | `20261028T081843Z_XT-off-SR2` |
| G4-DU | G4 | Vi phạm G4 làm mất tiền dù mọi rule bật | G4; T6; GT-10 | violate | **violate** | P2_Deadline | 2492 | 12 | 9 | 01s | — | `795491b6` | `20261028T081808Z_G4-DU` |
| G4-SR16-on | G4 | Claim muộn không revert nhờ đích bền | B-SR16; Đ9 (a) | hold | **hold** | — | 83693 | 22 | — | 02s | 3.4E-10 | `795491b6` | `20261028T081809Z_G4-SR16-on` |
| G4-SR16-off | G4 | Claim muộn revert khi đích = ch | B-SR16; Đ9 (a); T1 bước 8 | violate | **violate** | NoRevert | 12591 | 15 | 13 | 01s | — | `795491b6` | `20261028T081812Z_G4-SR16-off` |
| TAU-DU | TAU | Đủ khi tau_obs = 1 | ĐK-L (iii) | ? | **hold** | — | 8390943 | 28 | — | 01min 26s | 4.4E-6 | `795491b6` | `20261028T082707Z_TAU-DU` |
| TAUS-DU | TAUS | Đủ khi tau_obs = 1 và một kênh được phục vụ lại nhiều lần | ĐK-L v2, mở rộng tau_obs > 0 (09 mục 4) | ? | **hold** | — | 5944850 | 28 | — | 01min 02s | 2.7E-6 | `795491b6` | `20261028T082835Z_TAUS-DU` |

## 4. Đọc kết quả

### 4.1 Mọi rule bật

Mọi lượt bật đủ bộ rule v2 đều giữ ở mọi nhóm (bảng mục 3). Lượt lớn nhất là S-DU: 109 705 967 trạng thái phân biệt, độ sâu 36, khoảng 12 phút.

Trong 30 lượt giữ, ước lượng xác suất TLC bỏ sót trạng thái do trùng fingerprint lớn nhất là 1,6·10⁻³, ở S-DU. Các lượt khác nhỏ hơn nhiều (cột "Va chạm FP").

**Đối chiếu với lần chạy trên bản `aee3d122`.**
- Mọi lượt giữ ở các nhóm chỉ có kênh `PA ≠ 0` có số trạng thái trùng khít giữa hai bản, từ R-DU tới S-DU. Điều này xác nhận công tắc `XLOW` không đổi hành vi ở các nhóm đó.
- Các lượt vi phạm vẫn vi phạm cùng bất biến, nhưng số trạng thái đã duyệt khác nhau. TLC dừng ngay khi gặp vi phạm, mà thứ tự duyệt của nhiều luồng không cố định.
- Ở nhóm lớp X, số trạng thái đổi đúng như dự kiến, vì `XLOW` đổi khóa ưu tiên và cách lập lô của hàng lớp X (mục 4.7).

S-DU có đúng số trạng thái của lượt `20261028T064349Z_S-DU`, lượt chạy bộ rule v1 trên bản mô hình `0a8a0247`. Lý do: ở nhóm S, bộ đếm chỉ cho một kênh có phí chưa trả tại một lúc, nên hai phần sửa (khóa ưu tiên, phép kiểm DBF) không đổi hành vi.

Các lượt giữ khác, theo số trạng thái phân biệt:

| Lượt | Trạng thái phân biệt |
| --- | --- |
| RST-DU, RST-DU-rho1 | 26 144 635 |
| R6-DU | 20 861 688 |
| R-DU-rho1 | 16 913 368 |
| R-DU | 11 776 414 |
| R1-DU | 10 594 201 |
| TAU-DU | 8 390 943 |
| TAUS-DU | 5 944 850 |
| RSA-DU | 2 949 483 |
| Lượt lớp X | 60 296 tới 3 272 184 (mục 4.7) |

Bộ rule v1 thì không giữ: RSA-v1 và RST-v1 vi phạm P2 (mục 4.2).

### 4.2 Phản ví dụ cho bộ rule v1 (PH-01)

**(a) EDF thường, kênh được phục vụ lại bằng phí an toàn (RSA-v1).** Bộ rule v1 ở chế độ lượng. Ba kênh; kênh 1 ký quỹ 5, kênh 2 ký quỹ 1.

1. Lúc `t = 1`, kênh 1 nhận phí ở vị trí 1 (gửi claim ngay) và vị trí 2, rồi rút `w = 1`. Kênh 2 nhận phí ở vị trí 1 rồi rút `w = 1`. Hai kênh cùng hạn `d = 6`, nên `d − m = 5`.
2. Với kênh 1, `bal − w = 4`, nên mọi phí của nó an toàn. Với kênh 2, `bal − w = 0`, nên phí của nó là phí lộ.
3. EDF thường cho hai kênh cùng khóa hạn 6; hòa thì kênh 1 đi trước vì id nhỏ hơn.
4. Ở tick 2 và 3, kênh 1 nhận thêm một phí an toàn theo chế độ lượng (vị trí 3, rồi 4). Ở tick 2, 3, 4, worker lại gửi hàng của kênh 1.
5. Hàng của kênh 2 không được gửi trước `t = 5`. Tại `t = 6`, phí lộ của kênh 2 vẫn mở: P2 bị vi phạm.

RST-v1 (bộ rule đầy đủ của 02, có cả chế độ thời gian) cho phản ví dụ cùng dạng. RSA-off-EDFu cho thấy bỏ khóa chỉ cho phí lộ thì vi phạm quay lại, dù đã có phép kiểm DBF.

**(b) Chế độ thời gian kiểm từng kênh (RST-off-SR4dbf-v1time).** Khóa ưu tiên đã sửa, nhưng phép kiểm thời gian vẫn là phép kiểm từng kênh của 02. Ba kênh, `D = 8`.

1. Lúc `t = 1`, cả ba kênh rút, cùng hạn `d = 9`, nên `d − m = 8`. Kênh 1 rút toàn bộ ký quỹ, nên mọi phí sau đó của nó là phí lộ.
2. Lúc `t = 5`, kênh 2 và kênh 3 mỗi kênh nhận một phí lộ, qua phép kiểm thời gian. Kênh 1 nhận liền hai phí lộ (vị trí 2, 3). Mỗi lần nhận đều qua phép kiểm của chính kênh đó.
3. Kênh 1 có id nhỏ nhất nên hai hàng của nó vào khối ở `t = 6` và `t = 7`. Hàng của kênh 2 vào khối ở `t = 8`.
4. Hàng của kênh 3 lẽ ra phải vào khối không muộn hơn `t = 8`. Tại `t = 9`, phí của kênh 3 vẫn mở: P2 bị vi phạm.

Phép kiểm DBF của bản v2 chặn lần nhận thứ hai của kênh 1, vì nó kiểm cả hạn của kênh 2 và kênh 3 đứng sau (09 mục 4).

### 4.3 Tắt từng rule

Kết luận theo từng rule ở [07, mục 11.3](../docs/research/07_review_log.md#113-từng-rule-có-cần-không-kết-quả-các-lượt-tắt-rule).

**Một lượt khác kỳ vọng ghi trước khi chạy: R6-off-SR4b giữ, không vi phạm.** Lần chạy đầu là `20261028T080743Z_R6-off-SR4b`, trên bản `aee3d122`.
- Ở nhóm R6, `N_max = 1·⌊(6 − 1 − 1)/1⌋ = 4`, không nhỏ hơn 3 kênh. Vì vậy dù tắt bộ đếm, lúc lệnh rút được thấy, hàng cuối vẫn vào khối không muộn hơn `t_w + 1 + 3 = t_w + 4 ≤ d − m`.
- Kỳ vọng "vi phạm" được ghi theo lập luận `ρ = 2` của bản v1. Với bộ rule v2, `ρ = 1` là đủ (09 Hệ quả 5.1), nên kết quả khớp lý thuyết đã sửa.
- Kỳ vọng ghi trong `summary.json` của lần chạy đó giữ nguyên, không sửa. Trước khi chạy lại trên bản mô hình ở mục 3, kỳ vọng trong `run.py` được đổi thành "giữ" và ghi lý do.

**Hai lượt khác kỳ vọng sau khi thêm `XLOW`: X-off-SR17-P2 và X-no-isolation-P2 giữ.** Lần chạy đầu trên bản ở mục 3 là `20261028T081829Z` và `20261028T081833Z`.
- Kỳ vọng "vi phạm" được ghi từ trước khi `XLOW` vào `MAIN`.
- Với `XLOW`, hàng gấp của kênh `PA ≠ 0` không bao giờ đi chung lô với hàng lớp X. Vì thế dù không cô lập, lô thất bại chỉ giữ lại hàng chưa gấp, và phí trong đó vẫn được ký quỹ phủ. Đây là phát hiện PH-09 ở 07 mục 11; chứng minh của 09 Hệ quả 5.2 (b) không dùng cách ly.
- Kỳ vọng trong `run.py` được đổi thành "giữ" trước khi chạy lại. Câu hỏi gốc giữ ở hai lượt mới có hậu tố `-noXLOW`; cả hai vi phạm P2.

Mọi lượt khác có kỳ vọng `violate` đều cho phản ví dụ. Các phản ví dụ đều ngắn, từ 3 tới 25 trạng thái (cột "Độ dài trace" ở mục 3); trace nhân chứng của X-Cap có 2 trạng thái. TLC duyệt theo chiều rộng nên phản ví dụ thường gần ngắn nhất; với nhiều worker thì không bảo đảm ngắn nhất.

### 4.4 Lượt giữ với số trạng thái trùng lượt đủ

Các lượt sau giữ với **đúng** số trạng thái phân biệt của lượt mọi rule bật cùng nhóm:

| Lượt | Trùng với | Vì sao rule không đổi hành vi ở cấu hình này |
| --- | --- | --- |
| R-off-SR16 | R-DU | Chỉ có lớp F và G4 đúng: hàng chứa phí lộ luôn được gửi trước `d − m − L`, nên hạ đích không bao giờ đổi gì (09, ghi chú sau Bổ đề 4) |
| R-off-EDF | R-DU | Ở nhóm R, bộ đếm chỉ cho một kênh có `U_fin > 0` tại một lúc, nên worker không bao giờ phải chọn giữa hai kênh |
| R-off-SR10 | R-DU | Chỉ có lớp F: không hàng nào trượt khi mô phỏng |
| R1-off-SR4b | R1-DU | `N_max = 3` bằng số kênh: bộ đếm không bao giờ chặn |
| RST-DU-rho1 | RST-DU | Bộ đếm không chặn ở cả `ρ = 1` lẫn `ρ = 2` |
| X-off-SR10 | X-DU-E3 | E3 (B-SR17) một mình đã cô lập hàng lớp X_ctx |

Không lượt nào trong số này là bằng chứng rule dư thừa. Các nhóm khác cho thấy rule có tác dụng: R1-off-EDF, G4-SR16-off, X-no-isolation, R-off-SR4b.

### 4.5 Bộ đếm với `ρ = 1`

Hệ quả 5.1 ở 09 nói bộ đếm chỉ cần `ρ = 1` khi đã có phép kiểm DBF và khóa chỉ cho phí lộ. Hai lượt hỗ trợ điều này:
- R-DU-rho1 giữ với nhiều trạng thái hơn R-DU (16 913 368 so với 11 776 414), vì `ρ = 1` cho hai kênh cùng có `U_fin > 0`;
- TAUS-DU giữ khi bộ đếm chặn (2 trong 3 kênh).

RST-DU-rho1 không cho thông tin, vì bộ đếm không chặn (mục 4.4).

### 4.6 Lệnh rút được thấy trễ (`τ_obs = 1`)

TAU-DU và TAUS-DU giữ. Cả hai dùng cùng một độ trễ quan sát cho mọi kênh. Độ trễ khác nhau giữa các kênh (PH-06, rút lại ở PH-10) không có trong mô hình chính; mô hình rút gọn kiểm nó ở mục 7 (Q-TAUH-dl, Q-TAUH-obs, Q-IND-TAUH-dl, Q-IND-TAUH-obs). TAU-DU dùng `ρ = 2`, nên chỉ một kênh có `U_fin > 0` tại một lúc; vì vậy TAUS-DU là lượt có giá trị hơn.

### 4.7 Lớp X

**Mọi rule bật** (E3 với `XLOW`, hoặc E2). Các lượt dưới đây giữ P4 (hạn mức từng kênh và tổng), FailBound (số giao dịch thất bại `≤ k_q·n_A`) và P2, P3 cho kênh `PA ≠ 0`:

| Cấu hình | Lượt và số trạng thái phân biệt |
| --- | --- |
| Một kênh X_ctx | X-DU-E3 (63 679), X-DU-E2 (60 296) |
| Một kênh X_tx | XT-DU-E3 (257 819) |
| Hai kênh X_ctx, request đồng thời | XC-DU-E3 (3 272 184), XC-DU-E2 (3 092 238) |

X-Cap cho thấy hạn mức đạt được (Đ8 b).

**Phản ví dụ PH-08** (`20261028T081111Z_XC-DU-E3`, bản `aee3d122`, khi E3 chưa có `XLOW`):
1. Kênh 3 (lớp F) rút lúc `t = 2`, nên `d = 8` và `d − m = 7`.
2. Lúc `t = 5`, kênh 3 nhận một phí an toàn, rồi một phí lộ theo chế độ thời gian. Phép kiểm DBF qua vì `5 + 1 + 1 = 7 < 8`. Kênh 1 (lớp X_ctx) nhận một phí.
3. Hàng chứa phí an toàn của kênh 3 vào khối lúc 6. Lúc 6, worker gộp hàng lớp X của kênh 1 với hàng gấp của kênh 3 vào cùng lô (E3, `B = 2`).
4. Lô thất bại lúc 7, đúng `d − m`, vì chữ ký của kênh 1 sai khi thực thi. Kênh 1 bị cách ly, nhưng hàng gấp của kênh 3 không kịp gửi lại. P2 vi phạm lúc 8.

Trên bản ở mục 3, XC-DU-E3-noXLOW cho cùng loại vi phạm. Cả hai trace có worker gửi lô giữa `Begin` và `Commit`; bằng chứng không dùng khe đó là XL2-noXLOW (mục 10.3).

**Hai cách sửa.**
- `XLOW`: XC-DU-E3 giữ.
- `DBFR`: XC-DU-E3-DBFR giữ, với ít trạng thái hơn (2 397 032), vì phép kiểm chặt hơn và từ chối nhiều hơn.

**Không trừ khe cho lớp X.** X-DU-E3-r0, XC-DU-E3-r0 và X-DU-E2-r0 giữ, với đúng số trạng thái của lượt có trừ khe. Ở các cấu hình này, khi có `XLOW` hoặc E2, `XReserve` không đổi hành vi. Điều đó khớp với `r = 0` ở 09 Hệ quả 5.2 (a), (b).

**Cô lập.**
- Tắt B-SR2: P4 vi phạm (X-off-SR2, XT-off-SR2, XC-off-SR2).
- Tắt cả E1 và E3: FailBound vi phạm (X-no-isolation).
- Chỉ còn E1: FailBound vi phạm (X-off-SR17), vì hàng X_ctx qua mô phỏng (Đ9 b).
- Tắt E1 nhưng giữ E3: giữ, với đúng số trạng thái của X-DU-E3 (X-off-SR10).
- Có `XLOW` thì P2 của kênh `PA ≠ 0` vẫn giữ khi tắt cô lập (X-no-isolation-P2, X-off-SR17-P2). Không có `XLOW` thì P2 vi phạm (hai lượt `-noXLOW`). Đây là PH-09: cô lập còn cần để số giao dịch thất bại có cận, không còn cần cho hạn.

### 4.8 Giả định G4

- G4-DU vi phạm P2: worker ngừng từ `t = 2` tới `t = 5`, nên phí lộ không kịp claim dù mọi rule bật. G4 là giả thiết không bỏ được.
- Với cùng lịch ngừng:
  - G4-SR16-on giữ bất biến NoRevert: hàng muộn được hạ đích nên không revert;
  - G4-SR16-off vi phạm NoRevert.

### 4.9 Thời gian chạy

R-off-SR3 mất 10 phút 39 giây với cùng số trạng thái (9 921 239) mà lượt trước trên máy này duyệt trong khoảng một phút. Đây là do tải của máy lúc chạy, không phải do mô hình. Thời gian ở bảng chỉ để tham khảo.

## 5. Ánh xạ lượt bắt buộc của kế hoạch triển khai sang lượt thật

| Lượt ở 08 | Lượt thật | Ghi chú |
| --- | --- | --- |
| K-ĐỦ | Mọi lượt `*-DU*` | Không dùng một cấu hình gộp mọi hành vi. Các nhóm tách theo hành vi để không gian trạng thái vừa ngân sách |
| K-P5 | R-P5 | Nhân chứng: có phí được claim |
| K-TẮT-r | Các lượt `*-off-*` | Bảng ở 07 mục 11.3 |
| K-T1 | R-off-SR3-SR4a | Tắt cả hai chế độ của vế T |
| K-T2 | X-no-isolation (FailBound), X-no-isolation-P2-noXLOW (P2) | Hàng hỏng là hàng lớp X_ctx. Trong mô hình, hàng lớp F không hỏng được (09 Bổ đề 4). Khi có `XLOW`, P2 giữ dù không cô lập (X-no-isolation-P2, PH-09) |
| K-T2b | X-off-SR2, XT-off-SR2, XC-off-SR2 | — |
| K-ĐKL | R-off-SR4b | Ba kênh cùng rút, mỗi lần nhận qua vế T, `N_max = 2 < 3` kênh. R6-off-SR4b giữ vì `N_max = 4 ≥ 3` (mục 4.3) |
| K-Đ8 | X-DU-E3, XC-DU-E3 (P4), X-Cap | XC có request đồng thời trên hai kênh lớp X. Hai replica chưa mô hình. Bước nhận trong mô hình kiểm và giữ chỗ nguyên tử, nên mô hình kiểm rule như đã phát biểu, không kiểm trường hợp thiếu tính nguyên tử |
| K-Đ9a | G4-SR16-off | Hàng vào khối sau `finalizeWithdraw` chỉ xảy ra khi G4 sai |
| K-E3 | X-DU-E3 (`n_A = 1`), XC-DU-E3 (`n_A = 2`) | Bất biến FailBound với `α = 1`; chỉ chạy `k_q = 1` |
| (thêm) | XC-DU-E3-noXLOW, XC-DU-E3-DBFR, X-DU-E3-r0, XC-DU-E3-r0, X-DU-E2-r0 | Kiểm PH-08 và ba cách cô lập ở 09 Hệ quả 5.2 |

## 6. Các lần sửa mô hình

Lượt chạy trên các bản cũ vẫn giữ trong `results/`, làm bằng chứng. Bản sao mô hình chỉ được lưu vào thư mục kết quả từ 06:49Z. Vì vậy thay đổi của hai bản đầu chỉ ghi ở mức đã biết.

| Bản (sha256) | Lượt đầu (UTC, 28/10) | Thay đổi so với bản trước | Lý do | Lượt làm bằng chứng |
| --- | --- | --- | --- | --- |
| `92eadfd3` | 05:50 | Bản đầu, chạy nhóm R | — | — |
| `db20d6ce` | 06:03 | Phần cần cho nhóm R1 và G4 | Mở rộng chiến dịch | — |
| `fc89245b` | 06:07 | P2 đổi từ "đã an toàn tại `d − m`" thành "đã an toàn sau `d − m`" | Bất biến cũ mã hóa đúng chữ "trước `d − m`" của 02. Lượt này cho thấy năng lực `N_max` chỉ bảo đảm "không muộn hơn `d − m`" (PH-02). Đ6 chỉ cần phí được trả trước `d` | `20261028T060352Z_R1-DU` |
| `df873b6d` | 06:17 | B-SR16 hạ đích khi `now + L > d − m`, thay vì `≥` | Mã hóa sai so với 03 mục 7.4 (PH-05) | `20261028T061527Z_R1-DU` |
| `65dba466` | 06:25 | B-SR12 đồng bộ `max(ch, tc)` ở mỗi lần nhận; thêm `SR12r` (cách đọc hẹp) | PH-03 | `20261028T062325Z_S-DU` |
| `e1ec3060` | 06:28 | Thêm biến `resync`: sau khôi phục, chờ claim đang bay chốt rồi mới phục vụ | PH-03 | `20261028T062557Z_S-DU` |
| `0a8a0247` | 06:29 | Refund chờ đồng bộ xong; B-SR17 chỉ tính lỗi chữ ký | PH-04 | `20261028T062819Z_S-DU` |
| `b4477342` | 06:49 | Ký quỹ và số request riêng cho kênh 1; `SR4dbf`, `EDFu`; nhóm RSA, RST | Kiểm PH-01 | — |
| `aee3d122` | 07:07 | `DbfOK` dùng khóa mới của kênh được nhận, thay vì khóa hiện tại | Sửa khi rà mã, trước lượt đầu có `SR4dbf` ở nhóm RST | — |
| `795491b6` | 08:15 | Thêm công tắc `XLOW` (đưa vào `MAIN`) và `DBFR`; cả hai tắt ở mọi cấu hình cũ | Phát hiện PH-08: với E3, lô chung chứa hàng lớp X và hàng gấp thất bại sát hạn | `20261028T081111Z_XC-DU-E3` |

Toàn bộ chiến dịch đã chạy hai lần: trên `aee3d122` (lượt từ 07:07Z tới 08:12Z) và trên `795491b6` (từ 08:15Z tới 09:14Z, bảng ở mục 3). Với các nhóm chỉ có kênh `PA ≠ 0`, `XLOW` không đổi hành vi, nên số trạng thái của các lượt giữ phải trùng nhau. Đối chiếu ở mục 4.1 cho thấy đúng như vậy.

Với E2, mô hình gửi lô lớp F trước giao dịch riêng của lớp X. Thứ tự này theo giả mã CM-E2 ở 03 mục 7.4 và được chọn khi chạy thử, trước lượt X đầu tiên; lượt chạy thử đó không được lưu.

Năm thư mục có `ABORTED.txt` là lượt bị dừng tay, không có kết luận và không dùng làm bằng chứng:
- `062951Z_S-DU`, `064308Z_S-off-SR8`, `064308Z_S-off-SR12`, `064308Z_S-SR12r` bị dừng bằng lệnh kết thúc tiến trình;
- `065428Z_RST-off-SR4dbf-v1time` bị cắt do hết thời gian chờ.

## 7. Mô hình rút gọn ClaimQueue: kiểm quy nạp, họ phản ví dụ, độ trễ quan sát

Mô hình [ClaimQueue.tla](ClaimQueue.tla) chỉ gồm hàng đợi claim của kênh `PA ≠ 0` (09 mục 1): phí, lệnh rút, một worker không nhàn rỗi, lô nguyên tử luôn thực thi được (X0), G4 làm cận hạ cánh. Thời gian giữ ở dạng tương đối. Runner `python models/run_queue.py`; tên lượt bắt đầu bằng `Q-`; bản mô hình sha256 `a5d1506640cb5979a7838385a5be5655299a83a1429650b114cf59f69d8213dd`.

### 7.1 Ba kiểu lượt

- **`ind`, kiểm quy nạp.** `IndInit` là bất biến `IndInv = TypeOK ∧ Consistent ∧ Counter ∧ J1 ∧ J2` của chứng minh Bổ đề 5, viết với miền hữu hạn cho từng biến để TLC liệt kê được. TLC lấy mọi trạng thái thỏa `IndInit` làm trạng thái đầu và kiểm `IndInv` cùng P2 trên mọi bước kế tiếp. "Trạng thái phân biệt" của lượt này là số trạng thái thỏa bất biến; "giữ" nghĩa là bất biến quy nạp và P2 đúng trên mọi trạng thái đó. Vì trạng thái đầu thật (`Init`) thỏa `IndInv`, mọi trạng thái tới được đều thỏa P2.
- **`reach`, bộ rule v2.** Kiểm P2, J1, J2, bộ đếm và kiểu trên mọi trạng thái tới được từ `Init`.
- **`reach`, bộ rule v1.** Chỉ kiểm P2 và kiểu, để vi phạm nêu đúng thuộc tính.

Ba thư mục đầu tiên (`20261028T0954*`) và hai thư mục `20261028T095452Z_Q-v1-amt`, `20261028T095455Z_Q-v1-time` có `ABORTED.txt`: lỗi cú pháp lúc đầu, rồi dừng tay để sửa định nghĩa phép kiểm từng kênh (`PerOK`). Không dùng làm bằng chứng.

### 7.2 Bảng kết quả

Bảng cố định theo bản `a5d15066`. Lượt Q-IND-3x2 chạy lại trên `51450c23` ghi ở mục 9.

| Lượt | Kiểu | Mục đích | Ánh xạ | Kỳ vọng | Kết quả | Bất biến vi phạm | Trạng thái phân biệt | Độ dài trace | Thời gian | Va chạm FP | Mô hình | Thư mục |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Q-DU | reach | Mô hình rút gọn, bộ rule v2: P2 và bất biến J1, J2 trên mọi trạng thái tới được | 09 Bổ đề 5 | hold | **hold** | — | 68506980 | — | 08min 39s | 9.2E-4 | `a5d15066` | `20261028T103309Z_Q-DU` |
| Q-DU-B2 | reach | Như Q-DU với B = 2 | 09 Bổ đề 5 | hold | **hold** | — | 104813965 | — | 16min 28s | .0024 | `a5d15066` | `20261028T104150Z_Q-DU-B2` |
| Q-IND-3x2 | ind | J1, J2 (cùng bộ đếm và kiểu) là bất biến quy nạp: 3 kênh, ký quỹ 2, D = 4 | 09 Bổ đề 5, chứng minh bước 3 | hold | **hold** | — | 2217780 | — | 01min 19s | 9.3E-7 | `a5d15066` | `20261028T101954Z_Q-IND-3x2` |
| Q-IND-2x3 | ind | Quy nạp: 2 kênh, ký quỹ 3, D = 5 | 09 Bổ đề 5 | hold | **hold** | — | 353214 | — | 09s | 2.4E-8 | `a5d15066` | `20261028T102114Z_Q-IND-2x3` |
| Q-IND-B2 | ind | Quy nạp với B = 2: 3 kênh, ký quỹ 2, D = 4 | 09 Bổ đề 5 | hold | **hold** | — | 2716112 | — | 01min 50s | 1.5E-6 | `a5d15066` | `20261028T102124Z_Q-IND-B2` |
| Q-IND-L2 | ind | Quy nạp với L_max = 2: 2 kênh, ký quỹ 2, D = 7 | 09 Bổ đề 5 | hold | **hold** | — | 64593 | — | 02s | 6.2E-10 | `a5d15066` | `20261028T102315Z_Q-IND-L2` |
| Q-v1-amt | reach | Bộ rule 02, chế độ lượng với EDF thường: kênh id nhỏ được phục vụ lại chen trước | 09 Bổ đề 6 (a); PH-01 a | violate | **violate** | P2 | 2237329 | 21 | 06s | — | `a5d15066` | `20261028T101007Z_Q-v1-amt` |
| Q-v1-time | reach | Phép kiểm thời gian từng kênh của 02 (đã có EDFu): kênh cuối trễ hạn | 09 Bổ đề 6 (b); PH-01 b | violate | **violate** | P2 | 8329930 | 16 | 32s | — | `a5d15066` | `20261028T101015Z_Q-v1-time` |
| Q-v1-time-D6 | reach | Như Q-v1-time với D = 6, ký quỹ 4 (họ phản ví dụ theo D) | 09 Bổ đề 6 (b) | violate | **violate** | P2 | 89769814 | 17 | 09min 04s | — | `a5d15066` | `20261028T101048Z_Q-v1-time-D6` |
| Q-TAUH-dl | reach | Độ trễ quan sát khác nhau (kênh 1 trễ 2 tick), khóa theo hạn | 09 Bổ đề 5′; PH-06 | ? | **hold** | — | 3647308 | — | 22s | 1.8E-6 | `a5d15066` | `20261028T103222Z_Q-TAUH-dl` |
| Q-TAUH-obs | reach | Độ trễ khác nhau, khóa theo thứ tự thấy lệnh rút | 09 Bổ đề 5′ (b) | hold | **hold** | — | 3635740 | — | 22s | 1.8E-6 | `a5d15066` | `20261028T103245Z_Q-TAUH-obs` |
| Q-IND-TAUH-dl | ind | Quy nạp với độ trễ khác nhau, khóa theo hạn | 09 Bổ đề 5′ | ? | **hold** | — | 6017620 | — | 03min 25s | 6.7E-6 | `a5d15066` | `20261028T102529Z_Q-IND-TAUH-dl` |
| Q-IND-TAUH-obs | ind | Quy nạp với độ trễ khác nhau, khóa theo thứ tự thấy | 09 Bổ đề 5′ (b) | hold | **hold** | — | 6004740 | — | 03min 25s | 6.6E-6 | `a5d15066` | `20261028T102855Z_Q-IND-TAUH-obs` |
| Q-IND-TAU-hom | ind | Quy nạp với độ trễ như nhau (1 tick), khóa theo hạn | 09 Bổ đề 5′ (a) | hold | **hold** | — | 3810830 | — | 02min 10s | 2.7E-6 | `a5d15066` | `20261028T102318Z_Q-IND-TAU-hom` |
| Q-IND-noCNT | ind | Đối chứng âm: bỏ bộ đếm B-SR4(b) thì bất biến không còn quy nạp | 09 Bổ đề 5, bước thiết lập (i) | violate | **violate** | IndInv | 2217788 | 2 | 01min 10s | — | `a5d15066` | `20261028T105824Z_Q-IND-noCNT` |
| Q-IND-noEDFU | ind | Đối chứng âm: EDF thường thay cho ưu tiên chỉ phí lộ | 09 Bổ đề 5, bước 4 | ? | **violate** | IndInv | 2205795 | 2 | 01min 13s | — | `a5d15066` | `20261028T105936Z_Q-IND-noEDFU` |

### 7.3 Đọc kết quả

**Bất biến của chứng minh là quy nạp.** Bảy lượt `ind` đều giữ:

| Lượt | Cấu hình | Trạng thái thỏa bất biến |
| --- | --- | --- |
| Q-IND-3x2 | 3 kênh, ký quỹ 2, `D = 4` | 2 217 780 |
| Q-IND-2x3 | 2 kênh, ký quỹ 3, `D = 5` | 353 214 |
| Q-IND-B2 | 3 kênh, ký quỹ 2, `D = 4`, `B = 2` | 2 716 112 |
| Q-IND-L2 | 2 kênh, ký quỹ 2, `D = 7`, `L_max = 2` | 64 593 |
| Q-IND-TAU-hom | 3 kênh, ký quỹ 2, `D = 5`, độ trễ quan sát `(1, 1, 1)` | 3 810 830 |
| Q-IND-TAUH-dl | 3 kênh, ký quỹ 2, `D = 6`, độ trễ `(2, 0, 0)`, khóa theo hạn | 6 017 620 |
| Q-IND-TAUH-obs | như trên, khóa theo thứ tự thấy lệnh rút | 6 004 740 |

Nghĩa là: ở mỗi cấu hình, mọi trạng thái thỏa `IndInv` chỉ có bước kế tiếp thỏa `IndInv`, và P2 đúng trên mọi trạng thái đó. Cùng với `Init ⊨ IndInv`, đây là chứng minh bằng máy cho Bổ đề 5 và 5′ **ở các cấu hình đó**, dùng đúng bất biến của chứng minh tay. Không suy ra cho kích thước khác; chứng minh tay ở 09 vẫn là phần phủ mọi tham số. Hai lượt độ trễ khác nhau cho thấy khóa theo hạn và khóa theo thứ tự thấy đều đủ (07 mục 11, PH-10).

**Đối chứng âm.** Hai lượt `ind` bỏ một rule mà chứng minh dựa vào, để chắc phép kiểm quy nạp không rỗng. Cả hai đều vi phạm `IndInv` sau một bước:
- **Q-IND-noCNT** (bỏ bộ đếm B-SR4(b)): từ một trạng thái thỏa bất biến với hai kênh đang có hàng bay, nhận một phí cho kênh thứ ba làm số kênh có phí chưa claim thành 3, vượt `N_max = 2`.
- **Q-IND-noEDFU** (EDF thường thay cho ưu tiên chỉ phí lộ): kênh 2 có phí lộ, còn 2 tick tới hạn; kênh 3 có lệnh rút với hạn còn 1 tick. Kênh 3 nhận một phí an toàn; EDF thường xếp nó trước kênh 2 vì hạn sớm hơn, nên kênh 2 không còn đủ thời gian (J1 hỏng). Đây là cơ chế của PH-01 (a) ở dạng một bước.

**Bộ rule v2 trên mọi trạng thái tới được.** Q-DU (3 kênh, ký quỹ 3, `D = 5`) giữ P2, J1, J2 và bộ đếm trên 68 506 980 trạng thái, độ sâu 37. Q-TAUH-dl và Q-TAUH-obs giữ với độ trễ khác nhau (3,6 triệu trạng thái mỗi lượt). Q-DU-B2 (`B = 2`) giữ trên 104 813 965 trạng thái, độ sâu 33, khoảng 16 phút.

**Họ phản ví dụ của bộ rule v1** (09 Bổ đề 6).
- Q-v1-amt vi phạm P2 ở độ sâu 21, đúng họ (a): kênh 1 nhận một phí an toàn ngay sau mỗi lần gửi và được phục vụ mọi tick; kênh 2 rút toàn bộ ký quỹ nên phí của nó là phí lộ, và không bao giờ được gửi.
- Q-v1-time và Q-v1-time-D6 vi phạm P2 ở `D = 5` và `D = 6`, đúng họ (b). Lượt `D = 6` duyệt 89 769 814 trạng thái trước khi gặp phản ví dụ ở độ sâu 20.

## 8. Kích thước lớn hơn

Mục này đưa số cụ thể cho câu "kiểm ở kích thước nhỏ" (kế hoạch ngày 29/10, việc 5). Các lượt **không** thay chứng minh ở 09. Kết quả giữ chỉ nói về đúng cấu hình đã chạy.

- **Rule.** Bộ rule v2 bật đủ, kỳ vọng `hold`. Tập bất biến như mục 2: `P3_Collect`, `P2_Deadline`, `NoStuck`; lượt lớp X kiểm thêm `P4_XExposure` và `FailBound`. Lượt `Q-IND-*` là kiểu `ind` của mục 7.1.
- **Ngân sách.** Mỗi lượt được 30 phút thời gian thực và heap 4 GB (`-Xmx4g`), chạy 8 worker. Hết 30 phút thì runner dừng TLC (`TLC_TIMEOUT_MIN=30`) và ghi kết quả "vượt ngân sách". Không lượt nào hết bộ nhớ: mọi lượt vượt ngân sách đều do hết thời gian.
- **Môi trường.** Cùng máy và cùng bản công cụ như mục 1. Băm mô hình là `795491b6` (`BatchSettlement.tla`, như mục 3) và `a5d15066` (`ClaimQueue.tla`, như mục 7). Đợt đầu chạy ngày 29/10/2026, từ 18:29 tới 22:14 giờ Việt Nam.
- **"Vượt ngân sách"** nghĩa là TLC chưa duyệt hết không gian trạng thái. Số trạng thái và độ sâu ghi trong bảng là số ở dòng tiến độ cuối trước khi TLC bị dừng. Lượt vượt ngân sách không cho kết luận giữ hay vi phạm. Log không có dòng vi phạm nào trước lúc dừng, nhưng điều đó chỉ nói về phần đã duyệt.

### 8.1 Mô hình chính

Cột "Tham số" ghi phần khác cấu hình gốc ở mục 2. Cột "`N_max`, `ρ` → số kênh" được tính như cột cuối của bảng nhóm ở mục 2.

| Lượt | Tham số | `N_max`, `ρ` → số kênh | Kết quả | Trạng thái phân biệt | Độ sâu | Thời gian | Va chạm FP | Mô hình | Thư mục |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| SZ-R-4ch | 4 kênh, `D = 5`, chân trời 10 | 3, 2 → 1 | **vượt ngân sách** | 156842543 | 22 | > 30 min | — | `795491b6` | `20261029T130711Z_SZ-R-4ch` |
| SZ-R-5ch | 5 kênh, `D = 6`, chân trời 11 | 4, 2 → 2 | **vượt ngân sách** | 143573356 | 16 | > 30 min | — | `795491b6` | `20261029T133712Z_SZ-R-5ch` |
| SZ-B3 | 3 kênh, `B = 3`, `D = 6`, chân trời 10 | 12, 2 → 3 | **hold** | 32629238 | 28 | 04min 46s | 8.7E-5 | `795491b6` | `20261029T140714Z_SZ-B3` |
| SZ-L2 | 3 kênh, `L_max = 2`, `D = 7`, chân trời 11 | 2, 2 → 1 | **hold** | 20352276 | 30 | 02min 34s | 2.4E-5 | `795491b6` | `20261029T141201Z_SZ-L2` |
| SZ-RSA-4ch | Như nhóm RSA với 4 kênh: kênh 1 ký quỹ 5, tối đa 4 request; kênh khác ký quỹ 1, 1 request; `D = 6`, `ρ = 1`, chân trời 9. Bộ rule của RSA-DU (tắt SR4dbf, chỉ chế độ lượng) | 4, 1 → 4 | **hold** | 172903368 | 34 | 29min 24s | .0024 | `795491b6` | `20261029T141436Z_SZ-RSA-4ch` |
| SZ-X-2x2 | 4 kênh: kênh 1, 2 lớp X_ctx, kênh 3, 4 lớp F; `B = 2`, `D = 6`, chân trời 9, `XReserve = 2`, `cap = 1`, `Γ_X = 2`; cô lập E3 với XLOW | 4, 2 → 2 | **vượt ngân sách** | 145720472 | 19 | > 30 min | — | `795491b6` | `20261029T144401Z_SZ-X-2x2` |

### 8.2 Mô hình rút gọn: kiểm quy nạp

Mỗi lượt `ind` kiểm mọi trạng thái thỏa `IndInit` và một bước kế tiếp, nên độ sâu luôn là 1 và bảng không có cột độ sâu. Tham số không ghi trong bảng lấy giá trị mặc định của `run_queue.py`, như các lượt ở mục 7: `L_max = 1`, `m = 1`, `B = 1`, độ trễ quan sát 0, khóa theo hạn.

| Lượt | Tham số | Kết quả | Trạng thái thỏa `IndInv` | Thời gian | Va chạm FP | Mô hình | Thư mục |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Q-IND-4x2 | 4 kênh, ký quỹ 2, `D = 5` | **vượt ngân sách** | Chưa liệt kê xong trạng thái đầu. Dòng cuối của log: `Computed 33554432 initial states...` | > 30 min | — | `a5d15066` | `20261029T112928Z_Q-IND-4x2` |
| Q-IND-5x2 | 5 kênh, ký quỹ 2, `D = 6` | **vượt ngân sách** | Như trên, `Computed 33554432 initial states...` | > 30 min | — | `a5d15066` | `20261029T115929Z_Q-IND-5x2` |
| Q-IND-B3 | 3 kênh, ký quỹ 2, `D = 5`, `B = 3` | **hold** | 4775589 | 02min 11s | 4.7E-6 | `a5d15066` | `20261029T122930Z_Q-IND-B3` |
| Q-IND-L2-3ch | 3 kênh, ký quỹ 2, `D = 8`, `L_max = 2` | **hold** | 14846954 | 05min 28s | 4.0E-5 | `a5d15066` | `20261029T123141Z_Q-IND-L2-3ch` |
| Q-IND-TAUH-4ch | 4 kênh, ký quỹ 2, `D = 6`, độ trễ quan sát `(2, 1, 0, 0)`, khóa theo hạn | **vượt ngân sách** | Như trên, `Computed 33554432 initial states...` | > 30 min | — | `a5d15066` | `20261029T123710Z_Q-IND-TAUH-4ch` |

Với ba lượt vượt ngân sách, TLC bị dừng khi còn đang liệt kê tập trạng thái thỏa `IndInit`, nên chưa kiểm một bước kế tiếp nào. Dòng "Computed … initial states" chỉ được in mỗi khi số đếm gấp đôi, nên `33554432` là dòng cuối được in, không phải số đếm lúc dừng. Số đếm lúc dừng nằm trong khoảng `[33554432, 67108864)`.

### 8.3 Lượt giảm một bậc

Theo kế hoạch, mỗi lượt vượt ngân sách được chạy lại với một tham số giảm một bậc, và ghi thành lượt khác.

- Ở mô hình chính, chân trời giảm một tick. Lệnh rút sớm nhất vẫn có hạn trước chân trời, như quy ước ở mục 2.
- Mô hình rút gọn không có chân trời (thời gian ở dạng tương đối) và không có cận số request, nên giảm `D` một bậc. Với `Q-IND-TAUH-4ch-D5`, `D = 5` là cận dưới mà `ClaimQueue.tla` cho phép: `D ≥ τ_max + m + 2·L_max`.

| Lượt | Giảm từ | Tham số | Kết quả | Trạng thái phân biệt | Độ sâu | Thời gian | Va chạm FP | Mô hình | Thư mục |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| SZ-R-4ch-H9 | SZ-R-4ch | 4 kênh, `D = 5`, chân trời 9 | **vượt ngân sách** | 152895609 | 21 | > 30 min | — | `795491b6` | `20261029T151547Z_SZ-R-4ch-H9` |
| SZ-R-5ch-H10 | SZ-R-5ch | 5 kênh, `D = 6`, chân trời 10 | **vượt ngân sách** | 139724642 | 16 | > 30 min | — | `795491b6` | `20261029T154548Z_SZ-R-5ch-H10` |
| SZ-X-2x2-H8 | SZ-X-2x2 | Như SZ-X-2x2, chân trời 8 | **vượt ngân sách** | 141382301 | 22 | > 30 min | — | `795491b6` | `20261029T161549Z_SZ-X-2x2-H8` |
| Q-IND-4x2-D4 | Q-IND-4x2 | 4 kênh, ký quỹ 2, `D = 4` | **vượt ngân sách** | Chưa liệt kê xong trạng thái đầu; dòng cuối `Computed 16777216 initial states...` | — | > 30 min | — | `a5d15066` | `20261029T164550Z_Q-IND-4x2-D4` |
| Q-IND-5x2-D5 | Q-IND-5x2 | 5 kênh, ký quỹ 2, `D = 5` | **vượt ngân sách** | Chưa liệt kê xong trạng thái đầu; dòng cuối `Computed 16777216 initial states...` | — | > 30 min | — | `a5d15066` | `20261029T171551Z_Q-IND-5x2-D5` |
| Q-IND-TAUH-4ch-D5 | Q-IND-TAUH-4ch | 4 kênh, ký quỹ 2, `D = 5`, độ trễ `(2, 1, 0, 0)` | **vượt ngân sách** | Chưa liệt kê xong trạng thái đầu; dòng cuối `Computed 16777216 initial states...` | — | > 30 min | — | `a5d15066` | `20261029T174552Z_Q-IND-TAUH-4ch-D5` |

Đợt giảm một bậc chạy từ 22:15 ngày 29/10 tới 01:15 ngày 30/10/2026, giờ Việt Nam. Cả sáu lượt đều vượt ngân sách. Với ba lượt `Q-IND`, `16777216` là dòng cuối được in, nên số trạng thái đầu đã sinh lúc dừng nằm trong khoảng `[16777216, 33554432)`. Theo kế hoạch, mỗi lượt chỉ giảm một bậc; mục này không giảm thêm.

### 8.4 Đọc kết quả

**Không lượt nào vi phạm**, nên không có phát hiện mới. Lượt nào chạy xong cũng cho kết quả giữ.

**Mô hình chính.** Trước mục này, cấu hình lớn nhất có tối đa 3 kênh, `B ≤ 2`, `L_max = 1`, và lượt lớn nhất là S-DU với 109 705 967 trạng thái. Mục này thêm ba kết quả giữ:
- `B = 3` (SZ-B3);
- `L_max = 2` trong mô hình chính (SZ-L2);
- 4 kênh ở chế độ lượng (SZ-RSA-4ch: 172 903 368 trạng thái, độ sâu 34).

Ở SZ-B3 và SZ-RSA-4ch, số kênh tối đa có `U_fin > 0` không nhỏ hơn số kênh, nên bộ đếm B-SR4(b) không bao giờ chặn, giống R1-DU và R6-off-SR4b. Hai lượt này kiểm thứ tự gửi và phép kiểm thời gian hoặc lượng. Chúng không kiểm vai trò của bộ đếm. Ở SZ-L2 thì bộ đếm chặn từ kênh thứ hai.

Ba lượt vượt ngân sách là chế độ thời gian với 4 và 5 kênh cùng rút (SZ-R-4ch, SZ-R-5ch) và lớp X với 4 kênh (SZ-X-2x2). Khi bị dừng, hàng đợi của TLC còn 46–88 triệu trạng thái. Giảm chân trời một tick (mục 8.3) vẫn vượt ngân sách ở cả ba cấu hình, nên ở ngân sách 30 phút, mô hình chính chỉ có kết quả giữ cho 4 kênh ở chế độ lượng (SZ-RSA-4ch).

**Mô hình rút gọn.** Bất biến của chứng minh vẫn là quy nạp khi `B = 3` (Q-IND-B3) và khi `L_max = 2` với 3 kênh (Q-IND-L2-3ch). Trước đó, `L_max = 2` mới chỉ chạy với 2 kênh. Với 4 và 5 kênh, sau 30 phút TLC vẫn chưa liệt kê xong tập trạng thái thỏa `IndInit`, kể cả khi giảm `D` một bậc (mục 8.3). Chỗ nghẽn là bước liệt kê trạng thái đầu, không phải bước kiểm. Kiểm quy nạp bằng máy vì vậy dừng ở 3 kênh.

**Thời gian và va chạm.** SZ-RSA-4ch xong sát ngân sách (29 phút 24 giây). Thời gian ở đây chỉ để tham khảo, như đã nói ở mục 4.9. Ước lượng va chạm fingerprint của lượt này là .0024, cùng bậc với S-DU (.0016) và Q-DU-B2 (.0024).

### 8.5 Tìm phản ví dụ họ (b) với `B = 2`

Hai lượt tìm kiếm cho 09 Bổ đề 6 (b) với `B = 2` (kế hoạch ngày 02/11, mục 8.3). Xây dựng (b) cần `B + 2` kênh, nên các lượt dùng 4 kênh. Bộ rule như Q-v1-time: phép kiểm thời gian từng kênh của 02 (`TimeMode = "per"`), khóa chỉ cho phí lộ, bộ đếm `ρ = 1`, B-SR16; bất biến `TypeOK`, `P2`. Kỳ vọng ghi `?` vì đây là lượt tìm kiếm.

- **Ngân sách và môi trường** như đầu mục 8: 30 phút, `-Xmx4g`, 8 worker, cùng bản công cụ. Mô hình `a5d15066` (`ClaimQueue.tla` không đổi). Chạy ngày 03/11/2026, từ 09:25 tới 10:27 giờ Việt Nam, trên commit `105da126` (cây làm việc chỉ sửa tài liệu và thêm hai dòng lượt vào `run_queue.py`).
- **Thư mục metadir.** Hai lượt chạy với `TLC_METADIR` trên ổ D:. Lần chạy đầu của Q-v1-time-B2 (`20261103T022413Z_Q-v1-time-B2`) dừng sau 3 giây vì ổ chứa metadir mặc định (`%TEMP%`) hết chỗ; thư mục đó có `ABORTED.txt` và không dùng làm bằng chứng.

| Lượt | Tham số | Kết quả | Trạng thái phân biệt | Độ sâu | Thời gian | Va chạm FP | Mô hình | Thư mục |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Q-v1-time-B2 | 4 kênh, ký quỹ 2, `D = 5`, `B = 2` | **vượt ngân sách** | 169976118 | 22 | > 30 min | — | `a5d15066` | `20261103T022540Z_Q-v1-time-B2` |
| Q-v1-time-B2-D6 | 4 kênh, ký quỹ 3, `D = 6`, `B = 2` | **vượt ngân sách** | 221547638 | 16 | > 30 min | — | `a5d15066` | `20261103T025637Z_Q-v1-time-B2-D6` |

Khi bị dừng, hàng đợi của TLC còn 38 857 962 trạng thái (Q-v1-time-B2) và 129 669 550 trạng thái (Q-v1-time-B2-D6). Log không có dòng vi phạm nào trước lúc dừng, nhưng điều đó chỉ nói về phần đã duyệt.

**Cách đọc.** Hai lượt vượt ngân sách không phản bác và không xác nhận họ (b) với `B = 2`. Họ (b) vẫn chỉ có trace máy ở `B = 1` (Q-v1-time, Q-v1-time-D6). Theo kế hoạch, bài thu hẹp họ (b) về `B = 1`.

## 9. Lượt có mục tiêu ngày 14/11/2026: họ (b) với mọi `B`, landing trễ, worker lười

Phục vụ [SC-02 và SC-04](../docs/reports/theory_evaluation_completion.md); các lượt `Lazy` phục vụ 09 Hệ quả 5.5. Mọi lượt chạy trên máy như mục 1, `TLC_METADIR` trên ổ D:, giờ ghi theo UTC (03:37–07:48 giờ Việt Nam ngày 14/11/2026).

**Ngân sách khai báo trước.** Mỗi lượt 30 phút thời gian thực; heap 2 GB và 6 worker cho mô hình rút gọn, heap 1,5 GB và 4 worker cho mô hình chính (RAM trống của máy khoảng 3 GB lúc chạy). Ngân sách bị vượt một lần (lượt `Q-v1-time-B3-tw`, ghi dưới bảng).

**Lượt theo kịch bản.** `models/run_queue.py` thêm tham số `Scenario`: một `CONSTRAINT` của TLC viết trong `MC.tla`; `ClaimQueue.tla` không đổi (`a5d15066`). Ràng buộc trạng thái chỉ cắt bớt hành vi mà TLC duyệt, nên mọi vi phạm tìm được là hành vi của `Spec` không ràng buộc; kết quả **giữ** dưới ràng buộc chỉ nói về kịch bản. Hai kịch bản (định nghĩa trong `SCENARIOS` của runner):
- `chaser`: kênh `1..B` là kênh chen, các kênh khác là nạn nhân; mọi lệnh rút lấy toàn bộ ký quỹ `Dep` và bắt đầu cùng một tick; không nhận phí trước lệnh rút; mỗi nạn nhân nhận tối đa một phí.
- `chaser-tw`: như `chaser`, thêm điều kiện mọi nạn nhân đã nhận phí trước tick đầu tiên sau lệnh rút (tức tại `t_w`). Điều này loại cơ chế nhận theo thứ tự ưu tiên ngược, nên vi phạm phải đến từ việc kênh chen được phục vụ lại.

**Tính năng `LATELAND`.** `BatchSettlement.tla` thêm hằng `LateLand` và tính năng `LATELAND`: một giao dịch đã gửi có thể vào khối trễ tới `LateLand` tick sau `L_max` (G4 bị phá theo kiểu landing trễ, khác `ENVFAIL` là worker ngừng gửi). Băm mô hình mới `414a428c`. Tắt tính năng thì hành vi không đổi: `G4-SR16-on` chạy lại trên `414a428c` cho đúng 83 693 trạng thái phân biệt như lượt `20261028T081809Z_G4-SR16-on` trên `795491b6`.

**Hằng `Lazy`.** `ClaimQueue.tla` thêm hằng `Lazy`: với `Lazy = TRUE`, thời gian được trôi khi mọi hàng ứng viên có khóa `∞`, tức worker chỉ không nhàn rỗi đối với hàng gấp (09 Hệ quả 5.5); với `FALSE` (mặc định của runner) như trước. Băm mô hình mới `51450c23`. Tắt hằng thì hành vi không đổi: `Q-IND-3x2` chạy lại trên `51450c23` cho đúng 2 217 780 trạng thái phân biệt và 9 923 674 trạng thái sinh ra như lượt `20261028T101954Z_Q-IND-3x2` trên `a5d15066`. Bảng thứ hai dưới đây ghi lượt chạy lại đó và năm lượt `Lazy = TRUE`.

| Lượt | Tham số | Mục đích | Kết quả | Bất biến vi phạm | Trạng thái phân biệt | Độ dài trace | Thời gian | Mô hình | Thư mục |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Q-v1-time-B1-scn | 3 kênh, ký quỹ 3, `D = 5`, `B = 1`, `per`, kịch bản `chaser` | 09 Bổ đề 6 (b) | **violate** | P2 | 1 320 | 16 | 00s | `a5d15066` | `20261113T203741Z_Q-v1-time-B1-scn` |
| Q-v1-time-B2-scn | 5 kênh, ký quỹ 3, `D = 5`, `B = 2`, `per`, `chaser` | 09 Bổ đề 6 (b1), `B = 2` | **violate** | P2 | 106 089 | 20 | 02s | `a5d15066` | `20261113T203748Z_Q-v1-time-B2-scn` |
| Q-v1-time-B3-scn | 7 kênh, ký quỹ 3, `D = 5`, `B = 3`, `per`, `chaser` | 09 Bổ đề 6 (b1), `B = 3` | **violate** | P2 | 9 167 361 | 24 | 03min 10s | `a5d15066` | `20261114T000037Z_Q-v1-time-B3-scn` |
| Q-dbf-B2-scn | như Q-v1-time-B2-scn với `dbf` | đối chứng: DBF chặn | **hold** (kịch bản) | — | 96 752 | — | 04s | `a5d15066` | `20261113T203750Z_Q-dbf-B2-scn` |
| Q-v1-time-B1-tw | 3 kênh, ký quỹ 3, `D = 5`, `B = 1`, `per`, `chaser-tw` | 09 Bổ đề 6 (b2), `B = 1` | **violate** | P2 | 760 | 22 | 00s | `a5d15066` | `20261113T203928Z_Q-v1-time-B1-tw` |
| Q-v1-time-B2-tw | 5 kênh, ký quỹ 3, `D = 5`, `B = 2`, `per`, `chaser-tw` | 09 Bổ đề 6 (b2), `B = 2` | **violate** | P2 | 60 972 | 28 | 01s | `a5d15066` | `20261113T203929Z_Q-v1-time-B2-tw` |
| Q-v1-time-B3-tw | 7 kênh, ký quỹ 3, `D = 5`, `B = 3`, `per`, `chaser-tw` | 09 Bổ đề 6 (b2), `B = 3` | **violate** (xem ghi chú) | P2 | 5 715 570 | 32 | vi phạm thấy sau < 3 min; tiến trình kết thúc sau 3h 20min | `a5d15066` | `20261113T203943Z_Q-v1-time-B3-tw` |
| Q-dbf-B2-tw | như Q-v1-time-B2-tw với `dbf` | đối chứng | **hold** (kịch bản) | — | 58 951 | — | 03s | `a5d15066` | `20261113T203931Z_Q-dbf-B2-tw` |
| G4L-DU | 2 kênh, `D = 4`, chân trời 9, `LateLand = 2`, mọi rule bật | SC-04: G4 bị phá do landing trễ | **violate** | P2_Deadline | 8 677 | 8 | 01s | `414a428c` | `20261113T204006Z_G4L-DU` |
| G4L-SR16-on | như G4L-DU, bất biến `NoRevert` | SC-04: đích bền khi landing trễ | **violate** | NoRevert | 26 149 | 10 | 01s | `414a428c` | `20261113T204008Z_G4L-SR16-on` |
| G4-SR16-on (chạy lại) | như mục 3 | kiểm hồi quy sau khi thêm `LATELAND` | **hold** | — | 83 693 | — | 02s | `414a428c` | `20261113T204010Z_G4-SR16-on` |

**Ghi chú về `Q-v1-time-B3-tw`.** `summary.json` của lượt này ghi `budget`, nhưng `tlc.log` ghi `Invariant P2 is violated` ngay sau dòng tiến độ cuối (khoảng 2–3 phút sau khi bắt đầu). TLC sau đó dựng lại trace và chỉ kết thúc sau 3 giờ 20 phút, vì runner cũ (`subprocess.run(timeout=…)`) không dừng được tiến trình java trên Windows. Phân loại đúng là **violate**; ngân sách thời gian bị vượt. `NOTE.md` và `trace.txt` của thư mục được thêm sau (không có trong `SHA256SUMS`). Runner đã sửa: dừng cả cây tiến trình bằng `taskkill /T` và ưu tiên vi phạm có trong log khi phân loại.

**Lượt trên `51450c23` (hằng `Lazy`).** Mô hình rút gọn, tham số không ghi trong bảng như mục 8.2. Với lượt `ind`, cột "Trạng thái phân biệt" là số trạng thái thỏa `IndInv` và độ sâu luôn là 1 (mục 7.1). Kỳ vọng ghi trước khi chạy là `hold`, riêng Q-IND-TAUH-dl-lazy ghi `?` như Q-IND-TAUH-dl.

| Lượt | Kiểu | Tham số | Kết quả | Bất biến kiểm | Trạng thái phân biệt | Độ sâu | Thời gian | Va chạm FP | Mô hình | Thư mục |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Q-IND-3x2 (chạy lại) | ind | 3 kênh, ký quỹ 2, `D = 4`, `Lazy = FALSE` (như mục 7) | **hold** | `IndInv`, P2 | 2 217 780 | 1 | 01min 09s | 9.3E-7 | `51450c23` | `20261114T001725Z_Q-IND-3x2` |
| Q-DU-lazy | reach | 3 kênh, ký quỹ 3, `D = 5`, `Lazy = TRUE` | **hold** | `TypeOK`, `Consistent`, `Counter`, J1, J2, P2 | 68 506 980 | 37 | 23min 32s | 9.3E-4 | `51450c23` | `20261114T001836Z_Q-DU-lazy` |
| Q-IND-3x2-lazy | ind | 3 kênh, ký quỹ 2, `D = 4`, `Lazy = TRUE` | **hold** | `IndInv`, P2 | 2 217 780 | 1 | 01min 11s | 9.3E-7 | `51450c23` | `20261114T004208Z_Q-IND-3x2-lazy` |
| Q-IND-2x3-lazy | ind | 2 kênh, ký quỹ 3, `D = 5`, `Lazy = TRUE` | **hold** | `IndInv`, P2 | 353 214 | 1 | 09s | 2.4E-8 | `51450c23` | `20261114T004320Z_Q-IND-2x3-lazy` |
| Q-IND-B2-lazy | ind | 3 kênh, ký quỹ 2, `D = 4`, `B = 2`, `Lazy = TRUE` | **hold** | `IndInv`, P2 | 2 716 112 | 1 | 01min 37s | 1.5E-6 | `51450c23` | `20261114T004330Z_Q-IND-B2-lazy` |
| Q-IND-TAUH-dl-lazy | ind | 3 kênh, ký quỹ 2, `D = 6`, độ trễ quan sát `(2, 0, 0)`, khóa theo hạn, `Lazy = TRUE` | **hold** | `IndInv`, P2 | 6 017 620 | 1 | 03min 01s | 6.8E-6 | `51450c23` | `20261114T004509Z_Q-IND-TAUH-dl-lazy` |

Sáu lượt chạy từ 00:17 tới 00:48 UTC, trong ngân sách 30 phút mỗi lượt (lượt dài nhất là Q-DU-lazy, 23 phút 32 giây).

**Đọc kết quả.**
- Họ (b) có trace máy cho `B = 1, 2, 3` theo cả hai xây dựng của 09 Bổ đề 6: (b1) nhận cùng tick theo thứ tự id giảm dần (`-scn`), và (b2) kênh chen được phục vụ lại sau mỗi lần gửi trong khi nạn nhân đã nhận phí tại `t_w` (`-tw`). Trace `B = 3` của (b2): các lần gửi mang `{1}`, `{1, 2, 3}`, `{1, 2, 3}`, rồi `{4, 5, 6}`; kênh 7 còn phí lộ khi `d − now = 0`.
- Trace cũ `Q-v1-time` và `Q-v1-time-D6` (mục 7) là xây dựng (b1): ba kênh nhận phí cùng tick `d − 3` theo thứ tự id giảm dần, không có phục vụ lại. Mô tả "chuỗi phục vụ lại" của các bản trước cho hai trace này là sai.
- Với cùng hai kịch bản, phép kiểm DBF giữ P2 (`Q-dbf-B2-scn`, `Q-dbf-B2-tw`); kết quả này chỉ nói về kịch bản.
- `G4L-SR16-on`: lệnh rút lúc 0 với `D = 4`, phí nhận lúc 1, hàng gửi lúc 1 với đích đầy đủ (`1 + L_max = 2 ≤ d − m = 3`), vào khối lúc 4 sau `finalizeWithdraw`, revert. Đích bền không phủ landing trễ của giao dịch đã gửi (09 Mệnh đề 4′).
- Worker lười (`Lazy = TRUE`): bất biến (J1), (J2) vẫn quy nạp ở bốn cấu hình (Q-IND-3x2-lazy, Q-IND-2x3-lazy, Q-IND-B2-lazy, Q-IND-TAUH-dl-lazy), và Q-DU-lazy giữ P2, J1, J2 trên mọi trạng thái tới được. Năm lượt này có đúng số trạng thái phân biệt và độ sâu của lượt cùng cấu hình với `Lazy = FALSE` ở mục 7 (Q-DU, Q-IND-3x2, Q-IND-2x3, Q-IND-B2, Q-IND-TAUH-dl); số trạng thái sinh ra thì lớn hơn ở cả năm cặp, ví dụ 319 975 948 so với 317 259 948 ở Q-DU. Kết quả chỉ nói về các cấu hình đó.

## 10. Lượt có mục tiêu ngày 30/11/2026: điểm nhận của request hai bước, worker phản ứng trễ

Phục vụ 09 mục 7.4 và Bổ đề 5-Δ (PH-16 ở [07 mục 11.2](../docs/research/07_review_log.md)). Rule không đổi: (T) của 09 mục 2 đòi phép kiểm và cập nhật hàng đợi là một bước nguyên tử, mà mô hình hai bước viết ngày 28/10 chỉ kiểm ở `Begin`. Mọi lượt chạy trên máy như mục 1, từ 05:38 tới 06:04 UTC, ngân sách 30 phút mỗi lượt, 6 worker và heap 2 GB (`S-DU`: heap 4 GB; `XL2-*`, `XLT-*`: 3 worker, heap 1 GB).

**Đổi gì trong mô hình.**
- `BatchSettlement.tla`, băm mới `f0ac0b69`: công tắc `BIND` và hành động `RefuseCommit`; vế (K), (T) của `Acc` tách thành `AccK`, `AccT` để dùng lại ở `Commit`. `MAIN` có `BIND`. Không có `CONCURRENT` thì hành vi không đổi: `G4-SR16-on` chạy lại cho đúng 83 693 trạng thái phân biệt như mục 3 và mục 9.
- `ClaimQueueCommit.tla`, băm `254a5039`: mô hình rút gọn mới với cận phản ứng `Δ` của worker và request hai bước ([README](README.md)). `ClaimQueue.tla` (`51450c23`) không đổi, nên mọi lượt `Q-*` giữ nguyên nghĩa.

**Kỳ vọng.** Kỳ vọng của các lượt `TS-*` và `QC-*` (trừ `QC-IND-*`) ghi sau khi chạy thử bản nháp của mô hình ngoài repository cùng ngày; kỳ vọng của `QC-IND-*` ghi trước mọi lượt. Nhóm `XL2-*`, `XLT-*` được thêm **sau khi thấy** `XC-DU-E3-noXLOW` giữ trái kỳ vọng.

### 10.1 Mô hình chính: request hai bước với `L_max = 2`

Các tham số không ghi theo nhóm `TS` của `run.py`. Mọi rule bật (`MAIN`); `-off-BIND` bỏ phép kiểm lúc ghi.

| Lượt | Tham số | Mục đích | Kỳ vọng | Kết quả | Vi phạm | Trạng thái phân biệt | Độ dài trace | Thời gian | Va chạm FP | Thư mục |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TS-DU | kênh 1, ký quỹ 3, `D` 8, `L_max` 2, `B` 1, chân trời 12, request/kênh 3 | Request hai bước, (K) và (T) ràng buộc lúc ghi | hold | **hold** | — | 12 496 | — | 01s | 5.6E-12 | `20261130T053811Z_TS-DU` |
| TS-DU-L3 | kênh 1, ký quỹ 3, `D` 11, `L_max` 3, `B` 1, chân trời 15, request/kênh 3 | Một kênh, L_max = 3 | hold | **hold** | — | 24 242 | — | 01s | 2.2E-11 | `20261130T054513Z_TS-DU-L3` |
| TS-DU-2ch | kênh 2, ký quỹ 2, `D` 8, `L_max` 2, `B` 2, chân trời 10, request/kênh 2 | Hai kênh, B = 2, rho = 1 | hold | **hold** | — | 643 527 | — | 05s | 2.3E-8 | `20261130T054457Z_TS-DU-2ch` |
| TS-DU-2ch-B1 | kênh 2, ký quỹ 2, `D` 8, `L_max` 2, `B` 1, chân trời 10, request/kênh 2 | Hai kênh, B = 1, rho = 1 | hold | **hold** | — | 567 832 | — | 05s | 1.7E-8 | `20261130T054507Z_TS-DU-2ch-B1` |
| TS-off-BIND | kênh 1, ký quỹ 3, `D` 8, `L_max` 2, `B` 1, chân trời 12, request/kênh 3 | Chỉ kiểm lúc Begin, không kiểm lại lúc ghi | violate | **violate** | P2_Deadline | 10 226 | 16 | 01s | — | `20261130T053809Z_TS-off-BIND` |
| TS-off-BIND-P3 | kênh 1, ký quỹ 3, `D` 8, `L_max` 2, `B` 1, chân trời 12, request/kênh 3 | Như trên, chỉ kiểm mất phí | violate | **violate** | P3_Collect | 11 469 | 17 | 00s | — | `20261130T053812Z_TS-off-BIND-P3` |
| TS-off-BIND-2ch | kênh 2, ký quỹ 2, `D` 8, `L_max` 2, `B` 2, chân trời 10, request/kênh 2 | Hai kênh, B = 2, không kiểm lại lúc ghi | violate | **violate** | P2_Deadline | 315 651 | 17 | 03s | — | `20261130T054503Z_TS-off-BIND-2ch` |
| TS-off-BIND-L1 | kênh 1, ký quỹ 3, `D` 6, `L_max` 1, `B` 1, chân trời 10, request/kênh 3 | Như TS-off-BIND với L_max = 1: khoảng dư một tick che lỗi | hold | **hold** | — | 6 718 | — | 00s | 1.5E-12 | `20261130T053814Z_TS-off-BIND-L1` |

- Bỏ phép kiểm lúc ghi thì P2 và P3 bị vi phạm dù mọi rule khác bật. Trace `TS-off-BIND`: phí 1 được ghi; request 2 qua cổng khi chưa có giao dịch bay; worker gửi phí 1; phí 2 được ghi; giao dịch vào khối ở tick mà `s + L_max > d − m`, nên đích của hàng thứ hai bị hạ.
- `TS-off-BIND-L1` giữ: với `L_max = 1`, dấu `<` của DBF để dư đúng một tick, bằng `L_max`. Mọi lượt có `CONCURRENT` trước ngày này dùng `L_max = 1`.

### 10.2 Chạy lại các nhóm có request hai bước

Nhóm S và XC là hai nhóm duy nhất có `CONCURRENT` ở mục 3. Cột "trước" là lượt mới nhất trước ngày này.

| Lượt | Kết quả trước | Trạng thái trước | Kết quả với `BIND` | Trạng thái | Thời gian | Thư mục |
| --- | --- | --- | --- | --- | --- | --- |
| S-DU | hold | 109 705 967 | **hold** | 109 987 414 | 19min 12s | `20261130T054756Z_S-DU` |
| S-off-SR5 | violate (P3_Collect) | 20 255 | **violate** (P3_Collect) | 15 963 | 01s | `20261130T054747Z_S-off-SR5` |
| S-off-SR6 | violate (P3_Collect) | 1 765 | **violate** (P3_Collect) | 1 434 | 00s | `20261130T054749Z_S-off-SR6` |
| S-off-SR8 | violate (P3_Collect) | 6 647 | **violate** (P3_Collect) | 5 125 | 00s | `20261130T054750Z_S-off-SR8` |
| S-off-SR12 | violate (NoStuck) | 48 181 | **violate** (NoStuck) | 44 803 | 01s | `20261130T054751Z_S-off-SR12` |
| S-SR12r | violate (NoStuck) | 47 189 | **violate** (NoStuck) | 57 245 | 01s | `20261130T054754Z_S-SR12r` |
| XC-DU-E3 | hold | 3 272 184 | **hold** | 3 593 220 | 32s | `20261130T054514Z_XC-DU-E3` |
| XC-DU-E2 | hold | 3 092 238 | **hold** | 3 439 184 | 30s | `20261130T054547Z_XC-DU-E2` |
| XC-off-SR2 | violate (P4_XExposure) | 143 | **violate** (P4_XExposure) | 80 | 00s | `20261130T054619Z_XC-off-SR2` |
| XC-DU-E3-noXLOW | violate (P2_Deadline) | 2 808 029 | **hold** | 3 738 948 | 32s | `20261130T054620Z_XC-DU-E3-noXLOW` |
| XC-DU-E3-DBFR | hold | 2 397 032 | **hold** | 2 752 946 | 23s | `20261130T054652Z_XC-DU-E3-DBFR` |
| XC-DU-E3-r0 | hold | 3 272 184 | **hold** | 3 593 220 | 30s | `20261130T054716Z_XC-DU-E3-r0` |
| G4-SR16-on | hold | 83 693 | **hold** | 83 693 | 01s | `20261130T053807Z_G4-SR16-on` |

- Mười một lượt của hai nhóm cho cùng kết luận và cùng bất biến vi phạm. Ở lượt giữ, số trạng thái đổi vì có thêm bước từ chối lúc ghi; ở lượt vi phạm, số trạng thái chỉ là chỗ TLC dừng. `S-DU`: 109 987 414 trạng thái, 19 phút 12 giây.
- **`XC-DU-E3-noXLOW` giữ trái kỳ vọng `violate`** (`summary.json` ghi `matches_expectation = false`). Trace cũ (`20261028T081615Z`) có worker gửi một lô giữa `Begin` và `Commit`; khi đã kiểm lúc ghi, và với `L_max = 1`, khoảng dư một tick đủ để gửi lại sau một lần thất bại. Lượt này không còn là bằng chứng của PH-08; kỳ vọng trong `run.py` đổi thành `hold` sau lượt, có ghi chú.

### 10.3 PH-08 với `L_max = 2`

| Lượt | Tham số | Mục đích | Kỳ vọng | Kết quả | Vi phạm | Trạng thái phân biệt | Độ dài trace | Thời gian | Va chạm FP | Thư mục |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| XL2-DU | kênh 2, ký quỹ 2, `D` 10, `L_max` 2, `B` 2, chân trời 13, request/kênh 2 | Đủ cho lớp X với L_max = 2, cô lập E3 | hold | **hold** | — | 293 284 | — | 06s | 4.4E-9 | `20261130T060318Z_XL2-DU` |
| XL2-noXLOW | kênh 2, ký quỹ 2, `D` 10, `L_max` 2, `B` 2, chân trời 13, request/kênh 2 | E3 không XLOW, nhận nguyên tử (PH-08) | violate | **violate** | P2_Deadline | 186 343 | 16 | 03s | — | `20261130T060325Z_XL2-noXLOW` |
| XL2-noXLOW-DBFR | kênh 2, ký quỹ 2, `D` 10, `L_max` 2, `B` 2, chân trời 13, request/kênh 2 | PH-08: phép kiểm DBF trừ thêm XReserve khe | hold | **hold** | — | 262 667 | — | 05s | 3.2E-9 | `20261130T060329Z_XL2-noXLOW-DBFR` |
| XLT-DU | kênh 2, ký quỹ 2, `D` 10, `L_max` 2, `B` 2, chân trời 13, request/kênh 2 | Như XL2-DU, request hai bước | hold | **hold** | — | 510 401 | — | 11s | 1.5E-8 | `20261130T060335Z_XLT-DU` |
| XLT-noXLOW | kênh 2, ký quỹ 2, `D` 10, `L_max` 2, `B` 2, chân trời 13, request/kênh 2 | Như XL2-noXLOW, request hai bước | violate | **violate** | P2_Deadline | 315 045 | 19 | 07s | — | `20261130T060347Z_XLT-noXLOW` |

- Không `XLOW`, hàng gấp của kênh lớp F đi chung lô với hàng lớp X_ctx, lô thất bại, và hàng gấp không còn thời gian gửi lại: vi phạm P2 cả khi nhận nguyên tử (`XL2-noXLOW`). Đây là lịch mà 09 Hệ quả 5.2 mô tả. Có `XLOW`, hoặc trừ khe trong DBF (`DBFR`), thì giữ.

### 10.4 Mô hình rút gọn: worker phản ứng trễ (request một bước)

`Δ` là số tick tối đa một hàng gấp chờ khi worker rảnh; hàng không gấp chờ tùy ý. Với lượt `ind`, "trạng thái phân biệt" là số trạng thái thỏa bất biến quy nạp.

| Lượt | Tham số | Mục đích | Kỳ vọng | Kết quả | Vi phạm | Trạng thái phân biệt | Độ dài trace | Thời gian | Va chạm FP | Thư mục |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| QC-AT-d0 | kênh 2, ký quỹ 2, `D` 5, `L_max` 1, `B` 1, `Δ` 0, `L` trong (T), (N) 1 | Đối chứng: một bước, worker gửi ngay, dùng L | hold | **hold** | — | 21 029 | — | 00s | 4.7E-11 | `20261130T053815Z_QC-AT-d0` |
| QC-AT-d1-L | kênh 2, ký quỹ 3, `D` 4, `L_max` 1, `B` 1, `Δ` 1, `L` trong (T), (N) 1 | Worker trễ tới 1 tick mà (T), (N) vẫn dùng L | violate | **violate** | P2 | 31 703 | 11 | 01s | — | `20261130T053817Z_QC-AT-d1-L` |
| QC-AT-d1 | kênh 2, ký quỹ 2, `D` 7, `L_max` 1, `B` 1, `Δ` 1, `L` trong (T), (N) 2 | Worker trễ tới 1 tick, (T), (N) dùng L + Δ | hold | **hold** | — | 40 221 | — | 01s | 1.7E-10 | `20261130T053818Z_QC-AT-d1` |
| QC-IND-d1 | kênh 2, ký quỹ 2, `D` 6, `L_max` 1, `B` 1, `Δ` 1, `L` trong (T), (N) 2 | Quy nạp (J1-Δ), (J2-Δ) với worker trễ bị chặn: 2 kênh | hold | **hold** | — | 35 560 | — | 01s | 1.8E-10 | `20261130T053821Z_QC-IND-d1` |
| QC-IND-d1-3ch | kênh 3, ký quỹ 2, `D` 5, `L_max` 1, `B` 1, `Δ` 1, `L` trong (T), (N) 2 | Như QC-IND-d1 với 3 kênh | hold | **hold** | — | 2 229 520 | — | 01min 05s | 8.7E-7 | `20261130T053837Z_QC-IND-d1-3ch` |
| QC-IND-d1-B2 | kênh 3, ký quỹ 2, `D` 5, `L_max` 1, `B` 2, `Δ` 1, `L` trong (T), (N) 2 | Như QC-IND-d1 với B = 2, 3 kênh | hold | **hold** | — | 4 200 004 | — | 02min 37s | 3.3E-6 | `20261130T053943Z_QC-IND-d1-B2` |
| QC-IND-d2 | kênh 2, ký quỹ 2, `D` 7, `L_max` 1, `B` 1, `Δ` 2, `L` trong (T), (N) 3 | Quy nạp với Δ = 2 | hold | **hold** | — | 57 096 | — | 02s | 4.8E-10 | `20261130T054221Z_QC-IND-d2` |
| QC-IND-d1-L2 | kênh 2, ký quỹ 2, `D` 7, `L_max` 2, `B` 1, `Δ` 1, `L` trong (T), (N) 3 | Quy nạp với L_max = 2, Δ = 1 | hold | **hold** | — | 50 856 | — | 01s | 3.7E-10 | `20261130T054224Z_QC-IND-d1-L2` |
| QC-IND-d1-L | kênh 2, ký quỹ 2, `D` 6, `L_max` 1, `B` 1, `Δ` 1, `L` trong (T), (N) 1 | Đối chứng âm: Δ = 1 mà (T), (N) dùng L | violate | **violate** | IndInv | 56 454 | 2 | 01s | — | `20261130T054226Z_QC-IND-d1-L` |

- Với `L + Δ` trong (T) và (N), (J1-Δ), (J2-Δ) là quy nạp ở năm cấu hình. Với `L` thì P2 bị vi phạm (`QC-AT-d1-L`) và bất biến không quy nạp (`QC-IND-d1-L`).
- Phạm vi của `QC-IND-*`: request một bước, `τ_obs = 0`, không có lớp X, `Δ` đếm chung cho mọi hàng gấp. 09 Bổ đề 5-Δ (bản 01/12/2026) đo theo từng kênh, tức giả thiết yếu hơn, và phủ cả `τ_obs`, `D_c` khác nhau: kiểm ở [results/manual/2026-12-01-delta-per-channel-tlc](../results/manual/2026-12-01-delta-per-channel-tlc/README.md) (biến thể ngoài `models/`). Phần lớp X dưới `L′` chưa có lượt TLC.

### 10.5 Mô hình rút gọn: request hai bước

| Lượt | Tham số | Mục đích | Kỳ vọng | Kết quả | Vi phạm | Trạng thái phân biệt | Độ dài trace | Thời gian | Va chạm FP | Thư mục |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| QC-TS-noBind | kênh 1, ký quỹ 3, `D` 8, `L_max` 2, `B` 1, `Δ` 0, `L` trong (T), (N) 2, handler ≤ 0, kiểm lúc ghi không | Nhận và ghi cùng tick, worker gửi ngay: chỉ khác ở chỗ worker gửi xen giữa | violate | **violate** | P2 | 1 537 | 16 | 00s | — | `20261130T053820Z_QC-TS-noBind` |
| QC-TS-noBind-2ch | kênh 2, ký quỹ 2, `D` 8, `L_max` 2, `B` 2, `Δ` 0, `L` trong (T), (N) 2, handler ≤ 0, kiểm lúc ghi không | Như trên với 2 kênh, B = 2 | violate | **violate** | P2 | 53 639 | 16 | 01s | — | `20261130T054228Z_QC-TS-noBind-2ch` |
| QC-TS-noBind-d1 | kênh 1, ký quỹ 3, `D` 10, `L_max` 3, `B` 1, `Δ` 1, `L` trong (T), (N) 4, handler ≤ 0, kiểm lúc ghi không | Chỉ thêm Δ vào (T), (N), không kiểm lại lúc ghi | violate | **violate** | P2 | 2 201 | 18 | 00s | — | `20261130T054230Z_QC-TS-noBind-d1` |
| QC-TS-hmax | kênh 1, ký quỹ 3, `D` 10, `L_max` 2, `B` 1, `Δ` 0, `L` trong (T), (N) 3, handler ≤ 1, kiểm lúc ghi không | Cộng cận thời gian handler vào (T), (N), không kiểm lại lúc ghi (giả mã cũ của 03) | violate | **violate** | P2 | 2 240 | 18 | 00s | — | `20261130T054231Z_QC-TS-hmax` |
| QC-TS-bind-d1-L | kênh 2, ký quỹ 3, `D` 4, `L_max` 1, `B` 1, `Δ` 1, `L` trong (T), (N) 1, handler ≤ 1, kiểm lúc ghi có | Kiểm lại lúc ghi, worker trễ tới 1 tick mà dùng L | violate | **violate** | P2 | 62 430 | 13 | 01s | — | `20261130T054236Z_QC-TS-bind-d1-L` |
| QC-TS-bind-d0 | kênh 2, ký quỹ 2, `D` 5, `L_max` 1, `B` 1, `Δ` 0, `L` trong (T), (N) 1, handler ≤ 2, kiểm lúc ghi có | Kiểm lại lúc ghi, worker gửi ngay, dùng L | hold | **hold** | — | 75 382 | — | 01s | 7.2E-10 | `20261130T054232Z_QC-TS-bind-d0` |
| QC-TS-bind-d0-L2 | kênh 2, ký quỹ 2, `D` 8, `L_max` 2, `B` 2, `Δ` 0, `L` trong (T), (N) 2, handler ≤ 0, kiểm lúc ghi có | Như trên với L_max = 2, B = 2 | hold | **hold** | — | 104 221 | — | 01s | 1.2E-9 | `20261130T054234Z_QC-TS-bind-d0-L2` |
| QC-TS-full | kênh 2, ký quỹ 2, `D` 7, `L_max` 1, `B` 1, `Δ` 1, `L` trong (T), (N) 2, handler ≤ 2, kiểm lúc ghi có | Kiểm lại lúc ghi và L + Δ | hold | **hold** | — | 133 998 | — | 02s | 2.3E-9 | `20261130T054238Z_QC-TS-full` |
| QC-TS-full-B2 | kênh 2, ký quỹ 3, `D` 7, `L_max` 1, `B` 2, `Δ` 1, `L` trong (T), (N) 2, handler ≤ 2, kiểm lúc ghi có | Như trên, B = 2, ký quỹ 3 | hold | **hold** | — | 2 015 141 | — | 13s | 6.8E-7 | `20261130T054240Z_QC-TS-full-B2` |
| QC-TS-full-L2 | kênh 2, ký quỹ 2, `D` 10, `L_max` 2, `B` 1, `Δ` 1, `L` trong (T), (N) 3, handler ≤ 2, kiểm lúc ghi có | Như QC-TS-full với L_max = 2 | hold | **hold** | — | 296 393 | — | 02s | 1.1E-8 | `20261130T054254Z_QC-TS-full-L2` |
| QC-TS-full-d2 | kênh 2, ký quỹ 2, `D` 10, `L_max` 1, `B` 1, `Δ` 2, `L` trong (T), (N) 3, handler ≤ 3, kiểm lúc ghi có | Như QC-TS-full với Δ = 2, handler tới 3 tick | hold | **hold** | — | 380 358 | — | 03s | 1.9E-8 | `20261130T054257Z_QC-TS-full-d2` |
| QC-TS-full-3ch | kênh 3, ký quỹ 2, `D` 7, `L_max` 1, `B` 1, `Δ` 1, `L` trong (T), (N) 2, handler ≤ 1, kiểm lúc ghi có | Như QC-TS-full với 3 kênh, handler tới 1 tick | hold | **hold** | — | 15 313 068 | — | 01min 55s | 3.5E-5 | `20261130T054301Z_QC-TS-full-3ch` |

- Không kiểm lúc ghi: vi phạm kể cả khi nhận và ghi cùng tick (`QC-TS-noBind*`), kể cả khi cộng `Δ` (`QC-TS-noBind-d1`) hoặc cận thời gian handler (`QC-TS-hmax`) vào `L`. Trace của `QC-TS-hmax` có cả handler một tick lẫn worker gửi xen ngay trước lúc ghi, nên nó không tách riêng phần handler.
- Kiểm lúc ghi mà dùng `L` khi worker trễ: vi phạm (`QC-TS-bind-d1-L`).
- Kiểm lúc ghi và `L + Δ`: P2, (J1-Δ), (J2-Δ) và `Covered` (mọi phí đã ghi còn nằm trong ký quỹ) giữ trên mọi trạng thái tới được, tới 3 kênh. Worker gửi ngay (`Δ = 0`) thì `L` là đủ (`QC-TS-bind-d0*`).
- **Phép kiểm ở các lượt hai bước chặt hơn phép kiểm của 09 mục 4** (lượt rà 4, PR4-05). `ClaimQueueCommit.tla` đếm cả giữ chỗ của kênh khác như hàng chờ (`chA`) và đòi (K), (T) ngay ở `Reserve`; `DbfOK` của `BatchSettlement.tla` (các lượt `TS-*`, `XLT-*`) đếm mọi kênh có `U > 0`, kể cả chỉ có request đang chạy, và không đòi `Pending`. Ở 09, DBF chỉ đếm phí đã ghi và cổng chỉ ràng buộc (N), (V). Vì vậy lượt vi phạm vẫn là bằng chứng, còn lượt giữ không kiểm trực tiếp phép kiểm của 09. Phép kiểm đó được phủ bởi lập luận quy về một bước ở 09 mục 7.4 (cùng `QC-IND-*`) và bởi lượt TLC với DBF chỉ thấy phí đã ghi ở [results/manual/2026-11-30-dbf-committed-view](../results/manual/2026-11-30-dbf-committed-view/README.md): sáu cấu hình giữ, hai đối chứng vi phạm; cổng ở đó vẫn đòi (K), (T). Cổng chỉ ràng buộc (N), hủy tùy lúc: [results/manual/2026-12-01-delta-per-channel-tlc](../results/manual/2026-12-01-delta-per-channel-tlc/README.md), mười lượt giữ, tới 3 kênh.

Kết quả giữ chỉ nói về các cấu hình đã chạy; các lượt này không thay chứng minh.


## 11. Review vòng 2 (06/12/2026): giá tổng quát và phép kiểm với λ̂

Mô hình `models/ClaimQueueV5.tla`, sha256 `bae083a5e74bfdd8a6fdf03491a5409f31ba663dc319d2b5a5a9432dc8052766`; bản sao của `ClaimQueueCommit.tla` thêm `Pmax`, `Lambda`, `LamCut` (xem [README.md](README.md)). Tham số khác cấu hình gốc của `run_queue.py` ghi trong `run_queue.py`. Kỳ vọng của các lượt `QV-*` ghi trước lần chạy đầu, trừ `QV-LAM-cut2*` (thêm sau khi thấy `QV-LAM-cut1*` giữ, xem dưới). Bảng sinh bằng `python models/run_queue.py summary`.

| Lượt | Chế độ | Mục đích | Ứng với | Kỳ vọng | Kết quả | Vi phạm | Trạng thái phân biệt | Độ dài trace | Thời gian | Va chạm FP | Thư mục |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| QV-SAME | reach | Đối chứng: Pmax = 1, không λ̂, phải trùng số trạng thái của QC-AT-d1 | bản sao ClaimQueueCommit | hold | **hold** | — | 40 221 | — | 01s | 1.7E-10 | `20261206T165033Z_QV-SAME` |
| QV-P2-AT-d1 | reach | Giá 1 hoặc 2, worker trễ tới 1 tick, L + Δ | Cor. prices | hold | **hold** | — | 400 935 | — | 02s | 2.3E-8 | `20261206T165035Z_QV-P2-AT-d1` |
| QV-P2-IND-d1 | ind | Quy nạp (J1-Δ), (J2-Δ) với giá 1 hoặc 2 | Cor. prices | hold | **hold** | — | 301 580 | — | 06s | 1.5E-8 | `20261206T165043Z_QV-P2-IND-d1` |
| QV-P2-IND-B2-3ch | ind | Như trên, 3 kênh, B = 2 | Cor. prices | hold | **hold** | — | 4 200 004 | — | 01min 45s | 3.3E-6 | `20261206T165133Z_QV-P2-IND-B2-3ch` |
| QV-P2-TS-full | reach | Hai bước, kiểm lại lúc ghi, L + Δ, giá 1 hoặc 2 | Cor. prices | hold | **hold** | — | 2 418 728 | — | 13s | 9.2E-7 | `20261206T165054Z_QV-P2-TS-full` |
| QV-P3-IND-L2 | ind | Quy nạp với giá 1 đến 3, L_max = 2 | Cor. prices | hold | **hold** | — | 442 320 | — | 08s | 3.2E-8 | `20261206T165114Z_QV-P3-IND-L2` |
| QV-LAM-AT-d1 | reach | Test với λ̂, worker trễ tới 1 tick | Cor. tight | hold | **hold** | — | 41 777 | — | 01s | 1.9E-10 | `20261206T165038Z_QV-LAM-AT-d1` |
| QV-LAM-IND-d1 | ind | Quy nạp (J1-Δ), (J2-Δ) với test λ̂ | Cor. tight | hold | **hold** | — | 35 560 | — | 01s | 1.8E-10 | `20261206T165050Z_QV-LAM-IND-d1` |
| QV-LAM-IND-L2 | ind | Như trên, L_max = 2 (λ̂ khác slot nhiều hơn) | Cor. tight | hold | **hold** | — | 50 856 | — | 01s | 3.7E-10 | `20261206T165108Z_QV-LAM-IND-L2` |
| QV-LAM-IND-B2-3ch | ind | Như QV-LAM-IND-d1, 3 kênh, B = 2 | Cor. tight | hold | **hold** | — | 4 200 004 | — | 01min 43s | 3.4E-6 | `20261206T165319Z_QV-LAM-IND-B2-3ch` |
| QV-LAM-TS-L2 | reach | Hai bước, kiểm lại lúc ghi với λ̂, L_max = 2 | Cor. tight | hold | **hold** | — | 320 486 | — | 02s | 1.3E-8 | `20261206T165111Z_QV-LAM-TS-L2` |
| QV-LAMP2-IND-L2 | ind | λ̂ và giá 1 hoặc 2 cùng lúc, L_max = 2 | Cor. tight, Cor. prices | hold | **hold** | — | 442 320 | — | 08s | 3.3E-8 | `20261206T165123Z_QV-LAMP2-IND-L2` |
| QV-LAM-cut1 | reach | Đối chứng âm: λ̂ trừ thêm 1 tick (chặt hơn chứng minh cho phép) | Cor. tight | violate | **hold** | — | 338 600 | — | 02s | 1.3E-8 | `20261206T165040Z_QV-LAM-cut1` |
| QV-LAM-cut1-IND | ind | Đối chứng âm, quy nạp: λ̂ trừ thêm 1 tick | Cor. tight | violate | **hold** | — | 50 856 | — | 01s | 3.7E-10 | `20261206T165052Z_QV-LAM-cut1-IND` |
| QV-LAM-cut2 | reach | Đối chứng âm: λ̂ trừ thêm 2 tick | Cor. tight | violate | **violate** | P2 | 48 447 | 13 | 01s | — | `20261206T165540Z_QV-LAM-cut2` |
| QV-LAM-cut2-IND | ind | Đối chứng âm, quy nạp: λ̂ trừ thêm 2 tick | Cor. tight | violate | **violate** | IndInv | 50 858 | 2 | 01s | — | `20261206T165542Z_QV-LAM-cut2-IND` |

- `QV-SAME` cho đúng 40 221 trạng thái phân biệt như `QC-AT-d1`: với `Pmax = 1`, `Lambda = FALSE` hai mô hình có cùng hành vi.
- Giá 1 tới 3 (`QV-P*`): P2, (J1-Δ), (J2-Δ) giữ trên mọi trạng thái tới được, và là quy nạp, kể cả 3 kênh với `B = 2` và request hai bước có kiểm lại lúc ghi.
- Phép kiểm với λ̂ (`QV-LAM*`): giữ ở các cấu hình tương ứng, kể cả khi đi cùng giá tổng quát.
- 14 trên 16 lượt khớp kỳ vọng. Hai đối chứng âm `QV-LAM-cut1*` (λ̂ trừ thêm 1 tick) giữ, trái kỳ vọng. Lý do: (T) dùng bất đẳng thức chặt `<`, nên còn dư một tick so với (J1); trừ 1 tick vẫn đúng. Kỳ vọng của `cut1` giữ nguyên như đã ghi. Trừ 2 tick (`QV-LAM-cut2*`) thì P2 bị vi phạm và bất biến không quy nạp, nên mô hình phân biệt được phép kiểm đúng với phép kiểm quá chặt.
- Phạm vi: như `QC-*` (request một bước trừ lượt `TS`, `τ_obs = 0`, không có lớp X). Kết quả giữ chỉ nói về các cấu hình đã chạy.


## 12. Review vòng 2 (07/12/2026): độ lệch đồng hồ của merchant (R5)

Mô hình `models/ClaimQueueEps.tla`, sha256 `8cd46cb3bf28df1e6d9e5514589349c9bec3ab66de2da02ce96d53d34a45d2e0`; bản sao của `ClaimQueueV5.tla` thêm `Eps`, `EpsChk`, `LimLate` (xem [README.md](README.md)). Kỳ vọng ghi trước lần chạy đầu, trừ `QE-E1-early-P2` (thêm sau khi thấy `QE-E1-early` vi phạm J1D, kỳ vọng `?` ghi trước khi chạy). Lần chạy đầu của `QE-SAME` lỗi parse (tên `Late` trùng hằng); bảng lấy lượt chạy lại.

| Lượt | Chế độ | Mục đích | Ứng với | Kỳ vọng | Kết quả | Vi phạm | Trạng thái phân biệt | Độ dài trace | Thời gian | Va chạm FP | Thư mục |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| QE-SAME | reach | Đối chứng: Eps = 0, phải trùng số trạng thái của QV-SAME | bản sao ClaimQueueV5 | hold | **hold** | — | 40 221 | — | 01s | 1.7E-10 | `20261206T171909Z_QE-SAME` |
| QE-E1 | reach | Lệch đồng hồ tới 1 tick, biên M + 1 | R5 | hold | **hold** | — | 160 047 | — | 01s | 5.3E-9 | `20261206T172100Z_QE-E1` |
| QE-E1-IND | ind | Quy nạp (J1-Δ), (J2-Δ) theo thời gian chuỗi, lệch 1, biên M + 1 | R5 | hold | **hold** | — | 137 592 | — | 03s | 4.7E-9 | `20261206T172102Z_QE-E1-IND` |
| QE-E2 | reach | Lệch tới 2 tick, biên M + 2 | R5 | hold | **hold** | — | 342 325 | — | 02s | 3.6E-8 | `20261206T172106Z_QE-E2` |
| QE-E2-IND | ind | Quy nạp, lệch 2, biên M + 2 | R5 | hold | **hold** | — | 287 240 | — | 04s | 2.9E-8 | `20261206T172109Z_QE-E2-IND` |
| QE-E1-TS | reach | Hai bước, kiểm lại lúc ghi, lệch 1, biên M + 1 | R5 | hold | **hold** | — | 383 655 | — | 02s | 3.2E-8 | `20261206T172115Z_QE-E1-TS` |
| QE-E1-B2-3ch | ind | Quy nạp, 3 kênh, B = 2, lệch 1, biên M + 1 | R5 | hold | **hold** | — | 20 097 420 | — | 07min 33s | 1.2E-4 | `20261206T172118Z_QE-E1-B2-3ch` |
| QE-E1-LAMP2-L2 | ind | Lệch 1 cùng λ̂ và giá 1 hoặc 2, L_max = 2 | R5, Cor. tight, Cor. prices | hold | **hold** | — | 1 702 260 | — | 49s | 7.9E-7 | `20261206T172853Z_QE-E1-LAMP2-L2` |
| QE-E2-chk1 | reach | Biên M + Eps − 1: bất đẳng thức chặt của (T) bù một tick | R5 | hold | **hold** | — | 3 201 900 | — | 19s | 3.4E-6 | `20261206T172942Z_QE-E2-chk1` |
| QE-E2-chk0 | reach | Đối chứng âm: lệch 2 mà không thêm biên | R5 | violate | **violate** | P2 | 214 123 | 12 | 02s | — | `20261206T173003Z_QE-E2-chk0` |
| QE-E2-chk0-IND | ind | Đối chứng âm, quy nạp: lệch 2 mà không thêm biên | R5 | violate | **violate** | IndInv | 336 451 | 2 | 04s | — | `20261206T173005Z_QE-E2-chk0-IND` |
| QE-E3-chk1 | reach | Đối chứng âm: lệch 3, biên M + 1 | R5 | violate | **violate** | P2 | 435 128 | 12 | 02s | — | `20261206T173011Z_QE-E3-chk1` |
| QE-E1-early | reach | (W) cắt đích theo đồng hồ merchant với M + EpsChk | R5, (W) | ? | **violate** | J1D | 27 607 | 10 | 01s | — | `20261206T173014Z_QE-E1-early` |
| QE-E1-early-IND | ind | Như trên, quy nạp | R5, (W) | ? | **violate** | IndInv | 137 595 | 2 | 02s | — | `20261206T173016Z_QE-E1-early-IND` |
| QE-E1-early-P2 | reach | Như QE-E1-early, chỉ kiểm P2 và Covered | R5, (W) | ? | **violate** | P2 | 48 562 | 12 | 01s | — | `20261206T173029Z_QE-E1-early-P2` |

- `QE-SAME` cho 40 221 trạng thái như `QV-SAME`.
- Với `|off| ≤ Eps` và biên `M + EpsChk`, `EpsChk ≥ Eps`, cho (T) và (N) trên đồng hồ merchant: P2, (J1-Δ), (J2-Δ) theo thời gian chuỗi giữ và là quy nạp, với `Eps` 1 và 2, request hai bước, 3 kênh với `B = 2`, và cùng λ̂ với giá tổng quát.
- `EpsChk = Eps − 1` vẫn giữ (`QE-E2-chk1`), như `QV-LAM-cut1`: (T) dùng `<` chặt nên dư một tick so với (J1). Thiếu từ 2 tick (`QE-E2-chk0*`, `QE-E3-chk1`) thì P2 bị vi phạm và bất biến không quy nạp.
- Ngưỡng chặn đích của (W) phải tính theo hướng muộn: chỉ chặn khi claim không kịp dưới mọi độ lệch (`LimLate = TRUE`). Áp ngưỡng với `M + EpsChk` trên đồng hồ merchant (`QE-E1-early*`) vi phạm P2: trong trace, phí được nhận khi còn 4 tick, đồng hồ merchant nhảy từ −1 lên +1, worker tưởng đã muộn nên chặn đích ở `bal − w = 0` và không claim, dù còn đủ thời gian.
- Phạm vi: như `QV-*`; `off` đổi tùy ý trong khoảng ở mọi bước, mạnh hơn trôi đồng hồ có cận. Mô hình không có claim revert, nên không nói gì về chi phí của việc chặn đích muộn.
