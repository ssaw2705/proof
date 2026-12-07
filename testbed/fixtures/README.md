# Fixture của testbed

| File | Nội dung | Kích thước | sha256 | Nguồn |
| --- | --- | --- | --- | --- |
| `base-sepolia-47591000.json` | Ảnh trạng thái Anvil (`--dump-state`) của một fork Base Sepolia, khối cuối 47 591 098; chứa USDC FiatTokenV2_2 tại `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | 1 229 921 byte | `a7c887c9450e455660df41dfc9c87a243ebd4606deba75683073b03d118f86ed` | Lấy lại nguyên file từ commit `5d156ee3` (blob `4474a888c7fd7073cffd5cde1f7fa515d08e7a3d`, trùng `git rev-parse 5d156ee3:testbed/fixtures/base-sepolia-47591000.json`) |
| `multicall3.runtime.hex` | Runtime bytecode Multicall3 đặt tại `0xcA11bde05977b3631167028862bE2a173976CA11` bằng `anvil_setCode` | 5 561 byte (11 124 ký tự hex, có `0x`, không xuống dòng) | `b04b5c64f3bd65d1d8a30ae32166dbf533cb21062018820984316109cce003ab` | Xem dưới |

## Nguồn của `multicall3.runtime.hex`

Môi trường trong [08](../../docs/research/08_sdk_and_environment.md) dùng fixture cục bộ. Nguồn bytecode và cách dựng lại được ghi dưới đây.

1. Initcode Multicall3 (5 593 byte) là hằng `multicall3Bytecode` của viem, có sẵn trong bản viem được bundle vào `third_party/x402/typescript/packages/http/paywall/src/evm/gen/template.ts` tại commit x402 `e95b0666`; đã đối chiếu từng byte với `multicall3Bytecode` trong gói `viem@2.57.2` cài từ npm.
2. Runtime lấy bằng `cast call --create <initcode>` trên Anvil cục bộ (`eth_call` không có `to`, trả về mã runtime); keccak256 của runtime: `0x5a29a1eb2f59e45e4249b938c8192cac0d2bd32398e1afa03f302a867db692ea`.

Chưa đối chiếu với mã đang triển khai trên mạng công khai. Hằng của viem được dùng để triển khai Multicall3 "deployless", nên cùng ABI; nếu mã khác byte với bản chuẩn thì đây là trường hợp "mã khác byte, cùng ABI" mà kế hoạch đã cho phép ở phương án dự phòng, và `env.json` ghi rõ nguồn này.

Đã chạy (29/10/2026, Anvil 1.5.1 với fixture trên): `getBlockNumber()` trả đúng số khối hiện tại; `getEthBalance(address)` trả đúng số dư.
