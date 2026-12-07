# Danh sách lượt chính thức

Sinh bởi `scripts/official-runs.mjs`. Ô của campaign v4 lấy lượt v4; ô còn lại lấy lượt v3. Không gộp v3 và v4 trong một ô. Campaign v5 là một nhóm riêng. Lượt smoke, lượt v2 và lượt bị thay thế không nằm trong danh sách. Chi tiết từng lượt: `official-runs.json`.

Tổng 264 spec: v3 in-assumption 92; v3 out-of-assumption 1; v4 in-assumption 107; v4 inconclusive 6; v4 out-of-assumption 7; v5 in-assumption 51.

| Ô | Campaign | Cấu hình (số lượt) | Thiếu hoặc hỏng | Công bố |
| --- | --- | --- | --- | --- |
| bind, capacity, mode = pair, stagS = 115 | v4 | CM (2), CM-noBind (2) | 0 | được |
| bind, fast, mode = edge, k = 12, stagS = 20 | v4 | CM (2), CM-noDelta (2) | 0 | được |
| outage, fast, outS = 930 | v4 | B1 (2) | 0 | được |
| outage, fast, outS = 300 | v4 | B1 (2) | 0 | được |
| xclass, fast, nA = 1, xMode = number, durationS = 480 | v4 | B4 (2), B4q (2), B4q-ctx (2), CM (2), CM-E2 (2) | 0 | được |
| xclass, fast, nA = 4, xMode = number, durationS = 480 | v4 | B4 (2), B4q (2), B4q-ctx (2), CM (2), CM-E2 (2) | 0 | được |
| mixed, fast | v4 | B1 (5), B5 (5), CM (5) | 0 | được |
| capacity, capacity, n = 34 | v4 | CM (2), CM-nocnt (2) | 0 | được |
| reservice-time, capacity | v4 | CM-per (6), CM-perM30 (4), CM-perM60 (4), CM-perM120 (2), CM (4), B1 (4), B5 (4), CM-edf (2) | 0 | được |
| burst, capacity | v4 | CM-per (6), CM-perM30 (4), CM-perM60 (4), CM-perM120 (2), CM (4), B1 (2), B5 (4) | 0 | được |
| wload, capacity | v4 | CM (2), CM-perM60 (2), CM-perM30 (2) | 0 | được |
| reservice-time, capacity, victims = 6 | v4 | CM (2), CM-per (2), B5 (2) | 0 | được |
| reservice-time, stress | v4 | CM (1) | 0 | được |
| capacity, capacity, n = 20 | v3 | CM-nocnt (1) | 0 | được |
| capacity, capacity, n = 26 | v3 | CM-nocnt (1) | 0 | được |
| capacity, capacity, n = 30 | v3 | CM-nocnt (1) | 0 | được |
| capacity, capacity, n = 31 | v3 | CM-nocnt (1) | 0 | được |
| capacity, capacity, n = 32 | v3 | CM-nocnt (1) | 0 | được |
| capacity, capacity, n = 33 | v3 | CM-nocnt (1) | 0 | được |
| capacity, capacity, n = 40 | v3 | CM-nocnt (1) | 0 | được |
| reservice-amt, capacity | v3 | CM (2), CM-edf (2), B5 (2) | 0 | được |
| reservice-amt, capacity, victims = 6 | v3 | CM (2), CM-edf (2), B5 (2) | 0 | được |
| reservice-time, capacity, chaserW = 1000 | v3 | CM (2), CM-edf (2) | 0 | được |
| recovery, capacity, XG_B = 3 | v3 | CM (2), CM-noR (2), B1 (2) | 0 | được |
| refund-late, fast, XG_PERIOD = 3600 | v3 | CM (2), CM-noSprime (2) | 0 | được |
| crash-e, fast | v3 | CM (2), CM-noE (2) | 0 | được |
| benign, fast | v3 | B1 (5), B2 (5), B5 (5), CM (5) | 0 | được |
| xclass, fast, nA = 1 | v3 | B1 (2), B3a (2), B3b (2), B4 (2), B4q (2), B5 (2), CM (2), CM-E2 (2) | 0 | được |
| xclass, fast, nA = 4 | v3 | B1 (2), B3a (2), B3b (2), B4 (2), B4q (2), B5 (2), CM (2), CM-E2 (2) | 0 | được |
| burst, capacity, kL = 5 | v3 | B5 (2), CM (2) | 0 | được |
| xwithdraw, capacity, XG_B = 2 | v5 | CM (3), CM-skipAll (3) | 0 | được |
| capacity, capacity, n = 70, XG_B = 2 | v5 | CM (2), CM-nocnt (2) | 0 | được |
| reservice-time, capacity, XG_B = 2 | v5 | CM (2), CM-per (2) | 0 | được |
| burst, capacity, XG_B = 2 | v5 | CM (2), CM-per (2) | 0 | được |
| mixed, fast | v5 | CM-amt (5) | 0 | được |
| reservice-time, capacity | v5 | CM-amt (4), CM-lambda (4) | 0 | được |
| reservice-time, capacity, victims = 6 | v5 | CM-amt (2), CM-lambda (2) | 0 | được |
| burst, capacity | v5 | CM-amt (4) | 0 | được |
| wload, capacity | v5 | CM-amt (2), CM-lambda (2) | 0 | được |
| xclass, fast, nA = 1, xMode = number, durationS = 480 | v5 | CM (2), CM-E2 (2) | 0 | được |
| xclass, fast, nA = 4, xMode = number, durationS = 480 | v5 | CM (2), CM-E2 (2) | 0 | được |

| Mã (`mechanismsSha256`) | Số lượt |
| --- | --- |
| `0608e36e6b13ba328e6f5cb2af14b72cb9d9141a9ac5600f1d51cd353b34caaa` | 93 |
| `2d131a477c4733afaeb2f27372d793cd77e7b6677391155c489dd8d8d302d5c8` | 51 |
| `d92dd33ce28738f16e632bf8805840b9658f0e1789dcb663935a4ff9ac53730a` | 120 |
