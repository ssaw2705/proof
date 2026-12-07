// Cấu hình chạy engine (CM, CM-E2, ablation, B2, B3b, B4, B4q, B5): XG_POLICY chọn chính sách ở mechanisms/policies.ts.
// Kho: như B1 (configs/storage.ts). Job settle của SDK giữ nguyên (300 s); claim do engine làm, không dùng job claim.
// Cấu hình CM (có protections) dùng kho file có fsync; CM-noE ghi đĩa trễ XG_NOE_DEFER_MS (mặc định 3000 ms).
import type { EnginePolicy } from "../../mechanisms/engine.js";
import { policy } from "../../mechanisms/policies.js";
import type { MerchantConfig } from "../types.js";
import { sdkStorage } from "./storage.js";

export function storageOptions(engine: EnginePolicy) {
  const durable = engine.protections !== undefined;
  const deferWriteMs = engine.protections?.durableBeforeResponse === false ? Number(process.env.XG_NOE_DEFER_MS ?? 3000) : 0;
  return { durable, deferWriteMs };
}

export default function config(): MerchantConfig {
  const engine = policy(process.env.XG_POLICY ?? "CM");
  const { storage, close } = sdkStorage(storageOptions(engine));
  return { storage, close, start: { settleIntervalSecs: 300 }, engine };
}
