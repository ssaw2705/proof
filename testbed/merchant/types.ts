// Kiểu chung cho file cấu hình merchant (testbed/merchant/configs/<mã>.ts), docs/research/08_sdk_and_environment.md
import type { AutoSettlementConfig, ChannelStorage } from "@x402/evm/batch-settlement/server";
import type { EnginePolicy } from "../mechanisms/engine.js";

export type MerchantConfig = {
  storage: ChannelStorage;
  // Có thì gọi channelManager.start(start) (B1 trở đi); B0 không có job, claim bằng POST /_admin/claim.
  start?: AutoSettlementConfig;
  maxClaimsPerBatch?: number;
  // Đóng kết nối kho khi tiến trình dừng (Redis).
  close?: () => Promise<void>;
  // Cấu hình chạy cơ chế của project (CM) hoặc baseline tự cài (B2, B3b, B4, B4q, B5): testbed/mechanisms/.
  engine?: EnginePolicy;
};
