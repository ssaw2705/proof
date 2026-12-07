// B0: SDK gốc, kho trong bộ nhớ, không job tự động (08 mục 4.2).
import { InMemoryChannelStorage } from "@x402/evm/batch-settlement/server";
import type { MerchantConfig } from "../types.js";

export default function config(): MerchantConfig {
  return { storage: new InMemoryChannelStorage() };
}
