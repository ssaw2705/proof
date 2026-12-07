# Gói `@x402/*` build từ commit ghim

Đối chiếu gói theo `docs/reports/2026-10-29_plan_to_draft.md` mục 2.2.1, chạy ngày 29/10/2026.

**Cách làm.** Build từ `third_party/x402/typescript` tại `e95b06661e1a2a8a9a21fce34cc28b9934834650` bằng pnpm 11.1.1 (corepack, `pnpm install --frozen-lockfile` rồi `pnpm --filter ... build`), đóng gói bằng `pnpm --filter @x402/<gói> pack`. Gói registry lấy bằng `npm pack @x402/<gói>@2.28.0`. So sánh mọi file `.mjs` trong `dist/esm`, sau khi bỏ dòng `//# sourceMappingURL` và chuẩn hóa tên file `chunk-*.mjs`.

**Kết quả (`sdkPackageCheck`).**

| Gói | Registry 2.28.0 so với build tại `e95b0666` |
| --- | --- |
| `@x402/core` | **khác mã** |
| `@x402/evm` | **khác mã** (riêng `dist/esm/batch-settlement`: cả sáu file `.mjs` khác; ví dụ `server/index.mjs`, đường kiểm `maxClaimableAmount` của voucher khác nhau) |
| `@x402/extensions` | **khác mã** |
| `@x402/express` | trùng |
| `@x402/fetch` | trùng |

Hệ quả: gói 2.28.0 trên npm **không** phải bản build của commit ghim, dù cùng số phiên bản. Testbed vì vậy dùng năm tarball dưới đây (khai báo `file:` trong `testbed/package.json`, `overrides` để mọi phụ thuộc bắc cầu dùng cùng bản). Từ đây mọi phát biểu "SDK tại `e95b0666`" trong kết quả testbed mới đúng nghĩa. `env.json` của mọi lượt ghi lại bảng này.

| Tarball | sha256 |
| --- | --- |
| `x402-core-2.28.0.tgz` | `0d7161fcac1302d0db9e27fe8f5a9fdf2b40c94ae5a6df1d18486e482d468ce4` |
| `x402-evm-2.28.0.tgz` | `808d79b91b44461c30dc5a247c1347e9e0f1479b4d77f4eae8d43d525a0f0338` |
| `x402-express-2.28.0.tgz` | `63ca42562bc7570135ea37f2f1d38a152432f174768fe49f2faf3502bbd09fff` |
| `x402-extensions-2.28.0.tgz` | `7c8d370960ca998d30dc993c501c9ec8089945cd9d452264588851e098558275` |
| `x402-fetch-2.28.0.tgz` | `52cb2f82760c016e09fd4343cc2949b1d2c639ef9ce21fafca70fc72c9a4bd2b` |

Băm tarball phụ thuộc thời điểm đóng gói (trường thời gian trong tar), nên khi đóng gói lại thì so phần `dist/`, không so băm tarball.

Test `testbed/test/d2-pipeline.test.ts` (T3-01) đã chạy đạt trên cả gói registry lẫn gói vendor này.
