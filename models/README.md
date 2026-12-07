# Mô hình hữu hạn WP2

Mô hình TLA+ để kiểm bộ rule của đề tài ở kích thước nhỏ: bộ rule có **đủ** không (không mất phí đã chấp nhận của lớp F/S/R, phơi nhiễm lớp X nằm trong hạn mức) và có rule nào **dư thừa** không (tắt từng rule thì có phản ví dụ). Giao thức ở [04, mục 5.1](../docs/research/04_validation_protocol.md#51-mô-hình-hữu-hạn-wp2-bước-đầu-tiên).

> **Trạng thái (28/10/2026):** đã viết mô hình; đã chạy kiểm ở các kích thước ghi trong [RESULTS.md](RESULTS.md). **Chưa chứng minh.** Không tìm thấy phản ví dụ trong mô hình hữu hạn không thay được chứng minh tổng quát; chứng minh viết tay (WP2b, bản nháp) ở [09](../docs/research/09_proofs.md). Mọi kết quả chỉ đúng với các trừu tượng hóa dưới đây. Phát hiện và đề xuất sửa bộ rule ở [07, mục 11](../docs/research/07_review_log.md#11-kết-quả-wp2-và-đề-xuất-sửa-bộ-rule-28102026).

## Cách chạy

Công cụ cài cục bộ trong `tools/` (Git bỏ qua): Temurin JDK 21.0.12.1 (sha256 của bản zip `f9d6e191…8b4e`, khớp checksum của Adoptium) và `tla2tools.jar` v1.7.4, TLC 2.19 (sha256 `936a2620…0e88`).

~~~sh
python models/run.py list              # danh sách lượt kiểm
python models/run.py run R-DU X-off-SR2 # chạy từng lượt
python models/run.py run all           # chạy cả chiến dịch
python models/run.py summary           # bảng kết quả mới nhất của mỗi lượt
~~~

Biến môi trường:
- `TLC_WORKERS`: số worker của TLC, mặc định 8;
- `TLC_HEAP`: heap JVM, mặc định `4g`;
- `TLC_METADIR`: nơi TLC ghi dữ liệu tạm (fingerprint, hàng đợi trạng thái), có thể tới vài GB. Mặc định là thư mục tạm của hệ thống, ngoài repository. Dữ liệu tạm bị xóa khi lượt kết thúc.

Các lượt trước 15:07 ngày 28/10/2026 ghi dữ liệu tạm vào `_meta/` trong thư mục kết quả; `.gitignore` bỏ qua thư mục đó.

Mỗi lượt ghi một thư mục **không ghi đè** `models/results/<giờ UTC>_<tên>/`, gồm:
- `config.cfg`: cấu hình TLC sinh ra;
- `BatchSettlement.tla`: bản sao đúng mô hình đã kiểm. TLC chạy trên bản sao này. Có từ lượt `20261028T064908Z` trở đi; lượt `20261028T064349Z_S-DU` được lưu bổ sung bản sao;
- `tlc.log`: log đầy đủ;
- `trace.txt`: phản ví dụ rút gọn, chỉ in biến đổi giá trị;
- `summary.json`: tham số, kết quả, số trạng thái, thời gian, sha256 của mô hình và của `tla2tools.jar`;
- `SHA256SUMS`.

Khi mô hình sửa, lượt cũ vẫn giữ; băm mô hình trong `summary.json` cho biết lượt chạy trên bản nào. Lệnh `summary` lấy lượt mới nhất của mỗi tên và bỏ qua thư mục có `ABORTED.txt` (lượt bị dừng tay, không phải bằng chứng). Các bảng trong RESULTS.md thì cố định theo băm mô hình ghi ở từng mục (mục 3 theo `795491b6`, mục 7.2 theo `a5d15066`), nên chạy lại `summary` bây giờ có thể in lượt mới hơn ở vài tên.

## Trừu tượng hóa

| Thành phần | Trong mô hình | So với hệ thật |
| --- | --- | --- |
| Thời gian | Rời rạc, một tick = một khối; `block.timestamp = now` | Lệch đồng hồ ε = 0 |
| Giá | `p = 1` mỗi request; ký quỹ `Dep` nhỏ (2) | Không xét định giá động `p_q ≤ p` |
| Claim | Một worker, gửi ngay khi có việc (không nhàn rỗi), mỗi giao dịch ≤ `B` hàng, vào khối sau 1..`Lmax` tick (G4), chốt ngay (k = 0) | Không có chu kỳ `Δ_cl`; không reorg |
| Thực thi lô | Nguyên tử; mỗi hàng kiểm π_mono, π_bal, π_sig tại lúc vào khối (02 mục 4.6); finalize cùng khối có thể đứng trước | Đúng hợp đồng tại `84ffb641` theo đọc mã |
| Lớp X_ctx | Validator qua mọi lần mô phỏng, trượt mọi lần thực thi (a9 tất định, như Đ8) | Hành vi thật phụ thuộc client và RPC (TC-18 chưa chạy) |
| Lớp X_tx | Payer thu hồi chữ ký bằng một hành động; có thể xen giữa lúc gửi và lúc vào khối | Không mô hình riêng G11 (đối thủ "đoán trúng" thời điểm là trường hợp xấu nhất) |
| Request | Một bước (kiểm, phục vụ, ghi) hoặc hai bước `Begin`/`Commit` khi bật `CONCURRENT`; handler xong trong cùng tick, nhưng worker và kênh khác được xen giữa hai bước. Với `BIND` (thêm 30/11/2026), (K) và (T) được kiểm lại ở `Commit`, cùng bước với lúc ghi như phát biểu của (T) ở 09 mục 2; `RefuseCommit` khi không đạt | Không xét handler dài hơn TTL (f10); handler kéo dài qua nhiều tick có ở `ClaimQueueCommit.tla` |
| Kho | `chV` (hiện tại), `chD` (bền); `Persist` không đồng bộ khi tắt B-SR6; một lần crash (f1), một lần lùi về ảnh chụp (f3) | Mất kho hoàn toàn (f2) không mô hình riêng |
| Đối thủ | Rút tiền (`initiateWithdraw`/`finalizeWithdraw` mọi lúc hợp lệ), nạp chưa xác nhận rồi rơi (G2559), thu hồi chữ ký, gửi request lúc bất kỳ | Không đọc kho hay hàng đợi của merchant |
| Oracle | `st[c][b]`: trạng thái của từng vị trí tích lũy; `lost`, `forf` đếm phí mất và phí bỏ quyền do f3 | Phí bỏ quyền do lùi kho nằm ngoài G1, không tính vào P3 |

**Không mô hình hóa ở lượt này:** B-SR1 (ràng buộc cấu hình kênh; mô hình dùng `D` đồng nhất làm giả thiết), B-SR7 (phát lại phía client), B-SR11 (ngữ nghĩa báo thành công), B-SR13 (gas), B-SR14 (phụ lục), chế độ PREPAY của B-SR2, nhiều worker, `D` không đồng nhất, refund gặp lệnh rút đang chờ (bị bỏ qua), mất kho hoàn toàn.

## Rule và thuộc tính

| Công tắc | Rule (02 mục 5) | Trong mô hình |
| --- | --- | --- |
| `SR2` | B-SR2, chế độ hạn mức | `U_fin(c) + 1 ≤ Cap` và tổng lớp X `+ 1 ≤ Γ_X` lúc nhận; `U_fin` tính cả request đang chạy |
| `SR3`, `SR4a` | B-SR3, B-SR4(a) | Vế T khi lệnh rút hiển thị: chế độ lượng `b ≤ bal − w`, hoặc chế độ thời gian `now + L̂ + m < d` (kiểm từng kênh, bản v1) |
| `SR4dbf` | B-SR4(a) bản v2 | Chế độ thời gian kiểu demand bound: kiểm hạn của chính kênh với khóa mới, và hạn của mọi kênh chưa an toàn đứng sau nó (09 mục 4, `DbfOK`) |
| `SR4b` | B-SR4(b) | Bộ đếm năng lực của ĐK-L: `ρ·(n_dep + 1) ≤ N_max` khi kênh chuyển sang `U_fin > 0`; `N_max = B·⌊(D − τ_obs − m − L − XReserve·L)/L⌋` |
| `SR5` | B-SR5 | Không dùng khoản nạp chưa xác nhận trong vế K |
| `SR6` | B-SR6 | Ghi bền cùng lúc với ghi phí, trước khi phát hành |
| `SR8` | B-SR8 | Tuần tự theo kênh: một request mỗi lúc; refund trong khóa kênh |
| `SR10` | B-SR10 (E1) | Mô phỏng từng hàng trước khi gửi; hàng thu hồi chữ ký thì cách ly |
| `SR12` | B-SR12 | Baseline `max(ch, tc)` ở mỗi lần nhận; khôi phục nâng lên `tc`; chờ claim đang bay chốt trước khi phục vụ hay refund |
| `SR12r` | B-SR12, cách đọc hẹp | Chỉ đồng bộ lúc khôi phục (để so sánh) |
| `SR15` | B-SR15 (E2) | Hàng lớp X đi giao dịch riêng, lô lớp F gửi trước |
| `SR16` | B-SR16 | Đích claim `min(ch, bal − w)` khi claim có thể vào khối sau `d − m` |
| `SR17` | B-SR17 (E3) | Quy lỗi sau khi gửi; chỉ lỗi chữ ký được tính (bản v2, 07 mục 11 PH-04); cách ly sau `Kq` lần |
| `EDF` | I1 | Worker chọn hạn sớm nhất; khi tắt, theo id như SDK |
| `EDFu` | I1 bản v2 | Chỉ kênh còn phí lộ (`chV > bal − w`) mới được ưu tiên theo hạn; kênh đã an toàn xếp sau |
| `XLOW` | I1 và cách lập lô E3, bản v2 | Hàng lớp X không được ưu tiên theo hạn và không đi chung giao dịch với hàng gấp (có ưu tiên theo hạn) của kênh `PA ≠ 0` (07 mục 11 PH-08) |
| `DBFR` | Cách sửa thứ hai cho PH-08, để so sánh | Phép kiểm DBF trừ thêm `XReserve` khe cho giao dịch thất bại |
| `BIND` | (T): kiểm và cập nhật hàng đợi là một bước (09 mục 2, 7.4; PH-16) | `Commit` đòi (K) và (T) đúng lúc ghi. Chỉ có tác dụng khi bật `CONCURRENT` |

Tính năng môi trường thêm ngày 14/11/2026: `LATELAND` (hằng `LateLand`): một giao dịch claim đã gửi có thể vào khối trễ tới `LateLand` tick sau `L_max`, tức G4 bị phá theo kiểu landing trễ (khác `ENVFAIL`, worker ngừng gửi). Nhóm `G4L` của `run.py` (SC-04, 09 Mệnh đề 4′).

**Hai bộ rule** trong `run.py`.
- `MAIN_V1` là bộ rule v1 (văn bản 02 trước ngày 29/10/2026), ở phần mô hình biểu diễn được (`SR4a`, `EDF`).
- `MAIN` là bộ rule v2: `SR4dbf` thay `SR4a`, thêm `EDFu`, `XLOW` và (từ 30/11/2026) `BIND`. Bộ này dùng cho các lượt "đủ" và các lượt tắt từng rule. Lượt có hậu tố `-v1` dùng `MAIN_V1` để giữ phản ví dụ cho bản 02; RSA-v1 bỏ thêm `SR4a` để chỉ còn chế độ lượng. Lượt `RST-off-SR4dbf-v1time` dùng `MAIN` nhưng thay `SR4dbf` bằng `SR4a`.

| Bất biến | Thuộc tính (02 mục 4.0) |
| --- | --- |
| `P3_Collect` | P3: không phí lớp F nào bị mất; phí còn mở vẫn được số dư phủ |
| `P2_Deadline` | P2: qua `d − m` thì mọi phí còn mở của kênh đang rút nằm trong phần `bal − w` |
| `NoStuck` | P2 sau khôi phục: baseline server đưa ra không thấp hơn `tc` (client SDK từ chối baseline thấp hơn) |
| `P4_XExposure` | P4: `U_fin` lớp X ≤ `Cap` mỗi kênh, ≤ `Γ_X` tổng |
| `FailBound` | Đ9′ (b) với α = 1: số giao dịch chung thất bại ≤ `Kq` × số kênh lớp X |
| `NoRevert` | Phát biểu của B-SR16: không giao dịch claim nào revert (nhóm chỉ có lớp F) |
| `W_P5_NoPaid`, `W_XCapNotReached` | Nhân chứng, **phải bị vi phạm**: có phí được claim (P5 không rỗng); hạn mức lớp X đạt được (Đ8 b) |

## Mô hình rút gọn `ClaimQueue.tla` (WP2b)

Mô hình thứ hai, nhỏ hơn, chỉ gồm hàng đợi claim của kênh `PA ≠ 0`: phí, lệnh rút, một worker không nhàn rỗi, lô nguyên tử luôn thực thi được (giả thiết X0 của 09), G4 làm cận hạ cánh. Thời gian giữ ở dạng tương đối (`rem` = số tick còn lại tới hạn rút, `txIn` = số tick xấu nhất tới khi giao dịch vào khối), nên mô hình không phụ thuộc mốc thời gian tuyệt đối. Mô hình này phục vụ chứng minh ở [09](../docs/research/09_proofs.md) theo hai cách:

- **Kiểm quy nạp.** `IndInit` là bất biến của chứng minh Bổ đề 5 (J1, J2, bộ đếm, kiểu) viết sao cho TLC liệt kê được mọi trạng thái thỏa nó. Lượt kiểu `ind` lấy mọi trạng thái đó làm trạng thái đầu và kiểm mọi bước kế tiếp vẫn thỏa bất biến. Vi phạm ở đây nghĩa là bất biến của chứng minh tay không quy nạp.
- **Worker chỉ không nhàn rỗi với hàng gấp** (thêm 14/11/2026, 09 Hệ quả 5.5). Hằng `Lazy`: với `TRUE`, thời gian được trôi khi mọi hàng ứng viên có khóa `∞`; với `FALSE` (mặc định của runner) như trước.
- **Ràng buộc kịch bản** (thêm 14/11/2026). Tham số `Scenario` của `run_queue.py` thêm một `CONSTRAINT` của TLC trong `MC.tla` (kịch bản `chaser`, `chaser-tw` cho 09 Bổ đề 6). Ràng buộc chỉ cắt bớt hành vi được duyệt: vi phạm tìm được là hành vi của `Spec` gốc; kết quả giữ chỉ nói về kịch bản.
- **Độ trễ quan sát theo kênh.** Hằng `Tau` cho mỗi kênh một độ trễ riêng, và `KeyMode` chọn khóa ưu tiên theo hạn hay theo thứ tự thấy lệnh rút (Bổ đề 5′).

## Mô hình rút gọn `ClaimQueueCommit.tla` (30/11/2026)

Biến thể của `ClaimQueue.tla` cho hai giả thiết của Đ6 mà `ClaimQueue.tla` coi là chính xác; `ClaimQueue.tla` không đổi nên các lượt của nó giữ nguyên nghĩa. `τ_obs = 0`, khóa theo hạn, mọi rule bật.

- **Worker phản ứng trễ.** `Delta`: worker rảnh để một hàng gấp chờ tối đa `Delta` tick, đếm chung cho mọi hàng gấp (09 Bổ đề 5-Δ đo theo từng kênh); hàng không gấp chờ tùy ý. `Lchk` là `L` dùng trong (T) và (N); ngưỡng hạ đích của (W) vẫn dùng `Lmax`. `Delta = 0`, `Lchk = Lmax` là giả thiết của 09 Hệ quả 5.5; `Lchk = Lmax + Delta` là 09 Bổ đề 5-Δ.
- **Request hai bước.** `TwoStep`: `Reserve` ở cổng, `Commit` khi ghi phí, cách nhau tối đa `Hgap` tick. Quyết định nhận thấy cả giữ chỗ, và `Reserve` đòi cả (K), (T): phép kiểm này chặt hơn 09 mục 4, vốn chỉ đếm phí đã ghi và chỉ đặt (N), (V) ở cổng ([RESULTS.md, mục 10.5](RESULTS.md)). Worker chỉ thấy phí đã ghi. `Bind`: (K) và (T) được kiểm lại ở `Commit`.
- **Kiểm quy nạp.** `IndInit` gồm (J1-Δ), (J2-Δ) của Bổ đề 5-Δ, chỉ cho request một bước. Chú thích của `Lam` trong file mô tả `λ̃` theo bản cũ của bổ đề (worker theo chu kỳ); định nghĩa được kiểm là `t − idle` khi rảnh. Không sửa chú thích để giữ băm `254a5039` của các lượt đã chạy.

Lượt của mô hình này chạy bằng `run_queue.py`, tên bắt đầu bằng `QC-`.

Chạy bằng `python models/run_queue.py list|run <tên>|run all|summary`. Kết quả ghi cùng bố cục với `run.py`, thêm file `MC.tla` (định nghĩa `Tau`), tên lượt bắt đầu bằng `Q-`.

## Kết quả

Bảng sinh bằng `python models/run.py summary` và `python models/run_queue.py summary`; giải thích và phát hiện ở [RESULTS.md](RESULTS.md).

## Hai biến thể của commit queue (chép vào đây 06/12/2026)

Hai file dưới đây là bản sao nguyên byte của mô hình đã kiểm ở `results/manual/`, chép vào `models/` để artifact chứa đủ mọi mô hình mà Appendix "Model-Checking Record" của bài USENIX nêu. Cấu hình, log và `SHA256SUMS` của các lượt vẫn ở thư mục gốc; không sửa file ở đây để giữ băm.

| File | sha256 | Nguồn | Vai trò trong bài |
| --- | --- | --- | --- |
| `CQC.tla` | `ddcb07cc3110b5778fa6853ab9062cba3e31e5f0311bd126e5cebea2b4ed5754` | `results/manual/2026-11-30-dbf-committed-view/` | biến thể thứ nhất: phép kiểm thời gian chỉ đọc phí đã ghi |
| `CQ5.tla` | `66ac0e2d2b091fbcd886a4a60a8b3aaf36f5cae596075aa932a9666df201371a` | `results/manual/2026-12-01-delta-per-channel-tlc/` | biến thể thứ hai: cổng chỉ ràng buộc (N), Δ đếm theo từng kênh |

## Mô hình `ClaimQueueV5.tla` (06/12/2026, review vòng 2)

Bản sao của `ClaimQueueCommit.tla` thêm ba hằng; `ClaimQueueCommit.tla` không đổi, các lượt `QC-*` giữ nguyên nghĩa.

- `Pmax`: mỗi request ghi một phí có giá bất kỳ trong `1..Pmax` (Corollary "General prices" của bài USENIX).
- `Lambda`: (T) tính giao dịch đang bay bằng thời gian còn lại tới khi hạ cánh, `txIn` (λ̂ = s + L), thay cho một khe `Lchk` (Corollary "Tighter test").
- `LamCut`: đối chứng âm; với `Lambda`, phép kiểm dùng `txIn − LamCut`, tức chặt hơn chứng minh cho phép.

Với `Pmax = 1`, `Lambda = FALSE`, `LamCut = 0` hai mô hình có cùng hành vi; lượt `QV-SAME` lặp `QC-AT-d1` và phải cho cùng số trạng thái. Lượt chạy bằng `run_queue.py`, tên bắt đầu bằng `QV-`; dự đoán ghi trong `run_queue.py` trước lần chạy đầu.

## Mô hình `ClaimQueueEps.tla` (07/12/2026, review vòng 2, R5)

Bản sao của `ClaimQueueV5.tla` thêm độ lệch đồng hồ của merchant; `ClaimQueueV5.tla` không đổi.

- `Eps`: merchant đọc thời gian chuỗi cộng `off`, với `|off| ≤ Eps`; `off` nhận giá trị bất kỳ trong khoảng đó ở bất kỳ bước nào (hành động `Drift`).
- `EpsChk`: merchant chạy (T) và (N) với biên `M + EpsChk` thay cho `M`, trên đồng hồ của mình (`RemM`).
- `LimLate`: (W) chỉ chặn đích khi claim không kịp hạ cánh trước hạn dưới mọi độ lệch (`TRUE`), hoặc áp ngưỡng với `M + EpsChk` trên đồng hồ merchant (`FALSE`).
- P2, `Covered`, (J1-Δ), (J2-Δ) phát biểu theo thời gian chuỗi.

Điều kiện đủ được kiểm: `EpsChk ≥ Eps`. Với `Eps = 0`, `EpsChk = 0` hai mô hình có cùng hành vi; `QE-SAME` phải cho cùng số trạng thái với `QV-SAME` (40 221). Lượt chạy bằng `run_queue.py`, tên bắt đầu bằng `QE-`; dự đoán ghi trong `run_queue.py` trước lần chạy đầu.
