// Client trung thực (docs/research/08_sdk_and_environment.md).
// Theo phần EVM của examples/typescript/clients/batch-settlement/index.ts (x402 e95b0666), sửa một chỗ: publicClient
// dùng chuỗi cục bộ (shared/config.ts) thay cho baseSepolia của viem (không URL, sẽ gọi mạng công khai).
// Thêm ngoài SDK: header x-order-id mỗi request, log client.jsonl (orderId, status, bodyHash, paymentResponseHeader,
// chargedCumulativeAmount đọc từ kho file của client, channelId và channelConfig lấy từ payload vừa ký).
// Env: PAYER (payer | payer2) hoặc PAYER_KEY, REQUESTS (3), INTERVAL_MS (0), CHANNEL_SALT (0x00…00),
//      DEPOSIT_MULTIPLIER (5), MERCHANT_URL (http://127.0.0.1:4310), ENDPOINT (/resource), STORAGE_DIR, LOG_DIR.
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { PaymentPayload } from "@x402/core/types";
import { toClientEvmSigner } from "@x402/evm";
import { BatchSettlementEvmScheme } from "@x402/evm/batch-settlement/client";
import { FileClientChannelStorage } from "@x402/evm/batch-settlement/client/file-storage";
import { wrapFetchWithPayment, x402Client, x402HTTPClient } from "@x402/fetch";
import { createPublicClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { chain, KEYS, LOG_DIR, PORTS, RPC_URL } from "../shared/config.js";
import { createLogger } from "../shared/instrument.js";

const role = process.env.PAYER ?? "payer";
if (!process.env.PAYER_KEY && role !== "payer" && role !== "payer2") throw new Error(`PAYER không hợp lệ: ${role}`);
const payerKey = (process.env.PAYER_KEY?.trim() || KEYS[role as "payer" | "payer2"]) as `0x${string}`;
const REQUESTS = Number(process.env.REQUESTS ?? 3);
const INTERVAL_MS = Number(process.env.INTERVAL_MS ?? 0);
const salt = (process.env.CHANNEL_SALT ?? `0x${"00".repeat(32)}`) as `0x${string}`;
const depositMultiplier = Number(process.env.DEPOSIT_MULTIPLIER ?? 5);
const url = `${process.env.MERCHANT_URL ?? `http://127.0.0.1:${PORTS.merchant}`}${process.env.ENDPOINT ?? "/resource"}`;

const account = privateKeyToAccount(payerKey);
const storageDir = process.env.STORAGE_DIR ?? join(LOG_DIR, "client-store", account.address.toLowerCase());
const log = createLogger("client");

type BatchPayload = { type?: string; channelConfig?: unknown; voucher?: { channelId?: string; maxClaimableAmount?: string } };

async function main(): Promise<void> {
  const publicClient = createPublicClient({ chain, transport: http(RPC_URL) });
  const signer = toClientEvmSigner(account, publicClient);
  const storage = new FileClientChannelStorage({ directory: storageDir });
  const scheme = new BatchSettlementEvmScheme(signer, { depositPolicy: { depositMultiplier }, salt, storage });

  // Payload vừa ký của request hiện tại (để ghi channelId, loại payload, maxClaimableAmount).
  const seen: { last?: PaymentPayload } = {};
  const lastPayload = (): PaymentPayload | undefined => seen.last;
  const client = new x402Client()
    .setSpendControls({ maxAmountPerPayment: "$1" })
    .onAfterPaymentCreation(async ctx => {
      seen.last = ctx.paymentPayload;
    });
  client.register("eip155:*", scheme);
  const httpClient = new x402HTTPClient(client);
  const fetchWithPayment = wrapFetchWithPayment(fetch, httpClient);

  log({ event: "start", payer: account.address, salt, url, requests: REQUESTS, storageDir });
  for (let i = 0; i < REQUESTS; i++) {
    const orderId = randomUUID();
    seen.last = undefined;
    const t0 = performance.now();
    try {
      const response = await fetchWithPayment(url, { method: "GET", headers: { "x-order-id": orderId } });
      const raw = await response.clone().text();
      const result = await httpClient.processResponse(response);
      const p = lastPayload()?.payload as BatchPayload | undefined;
      const channelId = p?.voucher?.channelId;
      const ctx = channelId ? await storage.get(channelId.toLowerCase()) : undefined;
      const entry = {
        event: "request", i, orderId, status: result.status, paymentStatus: result.paymentStatus,
        bodyHash: createHash("sha256").update(raw).digest("hex"),
        premium: raw.includes("premium-content"),
        payloadType: p?.type ?? null, channelId: channelId ?? null, maxClaimableAmount: p?.voucher?.maxClaimableAmount ?? null,
        channelConfig: p?.channelConfig ?? null,
        paymentResponseHeader: result.header ?? null,
        chargedCumulativeAmount: ctx?.chargedCumulativeAmount ?? null,
        ms: Number((performance.now() - t0).toFixed(1)),
      };
      log(entry);
      console.log(`request ${i + 1}: ${result.status} ${result.paymentStatus} ${p?.type ?? "-"} charged=${entry.chargedCumulativeAmount}`);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      log({ event: "request-error", i, orderId, error, ms: Number((performance.now() - t0).toFixed(1)) });
      console.error(`request ${i + 1}: error ${error}`);
    }
    if (INTERVAL_MS > 0 && i + 1 < REQUESTS) await new Promise(r => setTimeout(r, INTERVAL_MS));
  }
}

main().catch(error => {
  console.error(error?.response?.data?.error ?? error);
  process.exit(1);
});
