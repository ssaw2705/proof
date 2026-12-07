// B1: SDK gốc, job claim/settle/refund của channelManager (08 mục 4.2, 04 mục 2). Kho: Redis (mặc định) hoặc kho file
// của SDK (MERCHANT_STORE=file, configs/storage.ts).
// Bộ lọc refund theo selectRefundChannels của examples/typescript/servers/batch-settlement/index.ts (x402 e95b0666),
// với ngưỡng nhàn rỗi 3600 s thay cho 180 s.
import type { MerchantConfig } from "../types.js";
import { sdkStorage } from "./storage.js";

const MAX_CLAIMS_PER_BATCH = Number(process.env.MAX_CLAIMS_PER_BATCH ?? 100);
const REFUND_IDLE_MS = 3_600_000;

export default function config(): MerchantConfig {
  const { storage, close } = sdkStorage();
  return {
    storage,
    maxClaimsPerBatch: MAX_CLAIMS_PER_BATCH,
    start: {
      claimIntervalSecs: Number(process.env.XG_PERIOD ?? 60),
      settleIntervalSecs: 300,
      refundIntervalSecs: 3600,
      maxClaimsPerBatch: MAX_CLAIMS_PER_BATCH,
      selectRefundChannels: (channels, context) =>
        channels.filter(channel => {
          if (BigInt(channel.balance) === 0n) return false;
          if (channel.pendingRequest && channel.pendingRequest.expiresAt > context.now) return false;
          return context.now - channel.lastRequestTimestamp >= REFUND_IDLE_MS;
        }),
    },
    close,
  };
}
