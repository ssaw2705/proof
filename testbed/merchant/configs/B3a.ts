// B3a: B1 với một hàng mỗi giao dịch, giữ hành vi của SDK (dừng ở giao dịch lỗi đầu tiên, lần sau chọn lại cùng thứ tự).
import type { MerchantConfig } from "../types.js";
import b1 from "./B1.js";

export default function config(): MerchantConfig {
  const c = b1();
  return { ...c, maxClaimsPerBatch: 1, start: { ...c.start, maxClaimsPerBatch: 1 } };
}
