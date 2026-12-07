// (K) với request nạp qua đường SDK thật: x402ResourceServer, BatchSettlementEvmScheme (server), x402HTTPResourceServer
// và middleware @x402/express của SDK 2.28, với facilitator giả và chuỗi giả (không cần Anvil). Engine CM đứng ngoài SDK
// như ở merchant: bọc kho và đăng ký hook thủ công.
// Lỗi (K) tìm thấy ở campaign v3 phần 2: khi engine từ chối ghi phí ở bước ghi (deposit-commit), SDK vẫn trả 200, vì
// x402ResourceServer.settlePayment bỏ qua lỗi ErrChannelBusy mà scheme ném trong hook afterSettle. Test thứ nhất ghi lại
// hành vi đó của SDK (không có commitRefusalGuard). Hai test sau kiểm bản sửa: request bị từ chối nhận 402 settle thất
// bại, và request nạp được nhận vẫn nhận 200.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { FacilitatorClient } from "@x402/core/server";
import type { PaymentPayload, SettleResponse, SupportedResponse, VerifyResponse } from "@x402/core/types";
import { computeChannelId } from "@x402/evm/batch-settlement/client";
import { BatchSettlementEvmScheme as ClientScheme, InMemoryClientChannelStorage } from "@x402/evm/batch-settlement/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { BatchSettlementEvmScheme, type Channel, type ChannelStorage } from "@x402/evm/batch-settlement/server";
import { paymentMiddlewareFromHTTPServer, x402HTTPResourceServer, x402ResourceServer } from "@x402/express";
import express from "express";
import type { Hex } from "viem";

process.env.XG_DEPOSIT_WAIT_MS = "200";
const { ChainWatch } = await import("../mechanisms/chain-watch.js");
const { Engine } = await import("../mechanisms/engine.js");
const { policy } = await import("../mechanisms/policies.js");
const { commitRefusalGuard } = await import("../mechanisms/commit-guard.js");
const { accounts, MIN_WITHDRAW_DELAY, NETWORK, USDC } = await import("../shared/config.js");

const TX = `0x${"cd".repeat(32)}` as Hex;
const SIG = `0x${"11".repeat(65)}` as Hex;
const DEPOSIT = 5000n;
const merchant = accounts.merchant.address;
const channelConfig = {
  payer: accounts.payer.address, payerAuthorizer: accounts.payer.address, receiver: merchant,
  receiverAuthorizer: accounts.receiverAuthorizer.address, token: USDC as Hex, withdrawDelay: MIN_WITHDRAW_DELAY,
  salt: `0x${"00".repeat(32)}` as Hex,
};
const channelId = computeChannelId(channelConfig, NETWORK).toLowerCase() as Hex;

// Kho trong bộ nhớ, trả status như kho của testbed.
function memoryStorage(): ChannelStorage {
  const m = new Map<string, Channel>();
  return {
    get: async id => m.get(id.toLowerCase()),
    list: async () => [...m.values()],
    updateChannel: async (id, update) => {
      const k = id.toLowerCase();
      const cur = m.get(k);
      const next = update(cur);
      if (next === cur) return { channel: cur, status: "unchanged" };
      if (!next) { m.delete(k); return { channel: undefined, status: cur ? "deleted" : "unchanged" }; }
      m.set(k, next);
      return { channel: next, status: "updated" };
    },
  };
}

// Như withObservation của merchant: một dòng {prev, next} (chargedCumulativeAmount) cho mỗi lần ghi không phải "unchanged".
function observed(inner: ChannelStorage, truth: { prev: string | null; next: string | null }[]): ChannelStorage {
  return {
    get: id => inner.get(id),
    list: () => inner.list(),
    updateChannel: async (id, update) => {
      let prev: string | null = null, next: string | null = null;
      const r = await inner.updateChannel(id, current => {
        const n = update(current);
        prev = current?.chargedCumulativeAmount ?? null;
        next = n?.chargedCumulativeAmount ?? null;
        return n;
      });
      if (r.status !== "unchanged") truth.push({ prev, next });
      return r;
    },
  };
}

// Facilitator giả: verify hợp lệ (kênh mới), settle khoản nạp thành công; onSettle chạy trước khi settle trả về.
class FakeFacilitator implements FacilitatorClient {
  onSettle?: () => Promise<void>;
  async verify(p: PaymentPayload): Promise<VerifyResponse> {
    const payer = (p.payload as { channelConfig: { payer: string } }).channelConfig.payer;
    return { isValid: true, payer, extra: { balance: "0", totalClaimed: "0", withdrawRequestedAt: 0, refundNonce: 0 } } as unknown as VerifyResponse;
  }
  async settle(p: PaymentPayload): Promise<SettleResponse> {
    await this.onSettle?.();
    const raw = p.payload as { channelConfig: { payer: string }; deposit: { amount: string } };
    return { success: true, transaction: TX, network: NETWORK, payer: raw.channelConfig.payer,
      extra: { channelState: { channelId, balance: raw.deposit.amount, totalClaimed: "0", withdrawRequestedAt: 0, refundNonce: "0" } } } as unknown as SettleResponse;
  }
  async getSupported(): Promise<SupportedResponse> {
    return { kinds: [{ x402Version: 2, scheme: "batch-settlement", network: NETWORK }], extensions: [], signers: {} } as unknown as SupportedResponse;
  }
}

async function setup(t: TestContext, o: { guard: boolean; depositSeen: boolean }) {
  // Chuỗi giả: khoản nạp chỉ hiện trên lát cắt h khi depositSeen (facilitator đẩy sự kiện trước khi settle trả về).
  const chain = { head: 6n, events: [] as { block: bigint; amount: bigint }[] };
  const watch = new ChainWatch("http://127.0.0.1:1", 60_000);
  t.after(() => watch.stop());
  Object.assign(watch.client, {
    getBlockNumber: async () => chain.head,
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: blockNumber + 1000n }),
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => chain.events
      .filter(e => e.block >= fromBlock && e.block <= toBlock)
      .map((e, i) => ({ eventName: "Deposited", blockNumber: e.block, logIndex: i, transactionHash: TX, args: { channelId, amount: e.amount, newBalance: e.amount } })),
    readContract: async () => 0n,
  });
  await watch.start(6n);

  const inner = memoryStorage();
  const log: Record<string, unknown>[] = [];
  const engine = new Engine(policy("CM"), inner, "http://127.0.0.1:1", accounts.receiverAuthorizer, watch, accounts.facilitator.address, merchant, e => log.push(e));
  t.after(() => engine.stop());
  const truth: { prev: string | null; next: string | null }[] = [];
  const facilitator = new FakeFacilitator();
  if (o.depositSeen) facilitator.onSettle = async () => { chain.events.push({ block: 7n, amount: DEPOSIT }); chain.head = 7n; await watch.poll(); };
  const scheme = new BatchSettlementEvmScheme(merchant, {
    receiverAuthorizerSigner: accounts.receiverAuthorizer, withdrawDelay: MIN_WITHDRAW_DELAY, enforceMinDeposit: false, storage: observed(engine.storage, truth),
  });
  const resourceServer = new x402ResourceServer(facilitator).register(NETWORK, scheme);
  engine.install(resourceServer);
  await engine.loadCache();
  const httpServer = new x402HTTPResourceServer(resourceServer, {
    "GET /resource": { accepts: [{ scheme: "batch-settlement", price: "$0.001", network: NETWORK, payTo: merchant, maxTimeoutSeconds: 60 }] },
  });
  await httpServer.initialize();

  const app = express();
  if (o.guard) app.use(commitRefusalGuard((c, s) => engine.takeRefusedCommit(c, s), NETWORK));
  app.use(paymentMiddlewareFromHTTPServer(httpServer, undefined, undefined, false));
  const handler = { beforeResponse: () => {} };
  app.get("/resource", (_req, res) => { handler.beforeResponse(); res.json({ content: "premium-content" }); });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(r => server.once("listening", () => r()));
  t.after(() => new Promise<void>(r => server.close(() => r())));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/resource`;
  return { url, inner, log, truth, handler, engine, watch };
}

// Request nạp mở kênh: lấy yêu cầu thanh toán từ 402 đầu tiên, rồi gửi payload nạp (chữ ký giả: facilitator giả nhận).
async function depositRequest(url: string) {
  const first = await fetch(url);
  assert.equal(first.status, 402);
  const required = decodePaymentRequiredHeader(first.headers.get("payment-required")!);
  const accepted = required.accepts[0];
  const payload = {
    x402Version: 2, resource: required.resource, accepted,
    payload: {
      type: "deposit", channelConfig,
      voucher: { channelId, maxClaimableAmount: accepted.amount, signature: SIG },
      deposit: { amount: DEPOSIT.toString(), authorization: { erc3009Authorization: { validAfter: "0", validBefore: "99999999999", salt: `0x${"22".repeat(32)}`, signature: SIG } } },
    },
  } as unknown as PaymentPayload;
  const res = await fetch(url, { headers: { "payment-signature": encodePaymentSignatureHeader(payload) } });
  const body = await res.text();
  const header = res.headers.get("payment-response");
  return { status: res.status, body, settle: header ? decodePaymentResponseHeader(header) : undefined, price: accepted.amount };
}

const commitEvents = (log: Record<string, unknown>[], ok: boolean) => log.filter(e => e.event === "gate" && e.payload === "deposit-commit" && e.ok === ok);

test("voucher SDK: từ chối tại kho, client dừng và request kế tiếp ghi được", async t => {
  const { url, inner, truth, handler, engine, watch } = await setup(t, { guard: true, depositSeen: true });
  const opened = await depositRequest(url);
  assert.equal(opened.status, 200);
  const clientStorage = new InMemoryClientChannelStorage();
  await clientStorage.set(channelId, { balance: DEPOSIT.toString(), chargedCumulativeAmount: opened.price, totalClaimed: "0" });
  const scheme = new ClientScheme(accounts.payer, { storage: clientStorage, salt: channelConfig.salt, payerAuthorizer: accounts.payer.address });
  const client = new x402Client().setSpendControls({ maxAmountPerPayment: "$1" }).register(NETWORK, scheme);
  let calls = 0;
  const paid = wrapFetchWithPayment(async (input, init) => {
    assert.ok(++calls <= 3, "client lặp lại request sau từ chối");
    return fetch(input, init);
  }, client);
  const before = watch.get(channelId);
  let balance = before.bal;
  t.mock.method(watch, "get", () => ({ ...before, bal: balance }));
  handler.beforeResponse = () => { balance = BigInt(opened.price); };
  const refused = await paid(url);
  assert.equal(refused.status, 402);
  assert.equal(calls, 2);
  assert.equal(decodePaymentResponseHeader(refused.headers.get("payment-response")!).errorReason, "invalid_batch_settlement_evm_channel_busy");
  assert.equal((await refused.text()).includes("premium-content"), false);
  assert.equal((await inner.get(channelId))?.pendingRequest, undefined);
  assert.equal((await inner.get(channelId))?.chargedCumulativeAmount, opened.price);
  assert.equal((await clientStorage.get(channelId))?.chargedCumulativeAmount, opened.price);
  assert.equal(engine.snapshot()[0].ch, BigInt(opened.price));
  assert.equal(truth.filter(e => BigInt(e.next ?? 0) > BigInt(opened.price)).length, 0);
  balance = before.bal;
  calls = 0;
  handler.beforeResponse = () => {};
  assert.equal((await paid(url)).status, 200);
  assert.equal(calls, 2);
  assert.equal((await inner.get(channelId))?.chargedCumulativeAmount, String(BigInt(opened.price) * 2n));
});

// SDK 2.28 không gọi hook nào khi verify trả isValid = false hoặc một hook beforeVerify đứng sau cổng chặn request. Giữ
// chỗ của request đó phải được trả, nếu không một voucher sai khóa kênh mãi với lý do channel-busy.
test("giữ chỗ được trả khi SDK loại request sau cổng: chữ ký sai, lệch mức tích lũy", async t => {
  const { url, inner, log } = await setup(t, { guard: true, depositSeen: true });
  const opened = await depositRequest(url);
  assert.equal(opened.status, 200);
  const price = BigInt(opened.price);
  const required = decodePaymentRequiredHeader((await fetch(url)).headers.get("payment-required")!);
  const send = async (max: bigint, signature: string) => (await fetch(url, { headers: { "payment-signature": encodePaymentSignatureHeader({
    x402Version: 2, resource: required.resource, accepted: required.accepts[0],
    payload: { type: "voucher", channelConfig, voucher: { channelId, maxClaimableAmount: max.toString(), signature } },
  } as unknown as PaymentPayload) } })).status;
  assert.equal(await send(price * 2n, SIG), 402, "chữ ký sai, đúng mức tích lũy");
  assert.equal(await send(price * 3n, SIG), 402, "lệch mức tích lũy");
  assert.equal((await inner.get(channelId))?.pendingRequest, undefined);
  const clientStorage = new InMemoryClientChannelStorage();
  await clientStorage.set(channelId, { balance: DEPOSIT.toString(), chargedCumulativeAmount: opened.price, totalClaimed: "0" });
  const scheme = new ClientScheme(accounts.payer, { storage: clientStorage, salt: channelConfig.salt, payerAuthorizer: accounts.payer.address });
  const paid = wrapFetchWithPayment(fetch, new x402Client().setSpendControls({ maxAmountPerPayment: "$1" }).register(NETWORK, scheme));
  assert.equal((await paid(url)).status, 200, "request hợp lệ kế tiếp của kênh được nhận");
  assert.equal((await inner.get(channelId))?.chargedCumulativeAmount, String(price * 2n));
  assert.equal(log.filter(e => e.event === "gate" && e.reason === "channel-busy").length, 0);
});

test("SDK 2.28, không có commitRefusalGuard: engine từ chối ở bước ghi nhưng phản hồi 200 vẫn rời server (lỗi K)", async t => {
  const { url, inner, log, truth } = await setup(t, { guard: false, depositSeen: false });
  const r = await depositRequest(url);
  assert.equal(commitEvents(log, false).length, 1, "bước ghi bị từ chối: khoản nạp chưa có trên lát cắt h");
  assert.equal(r.status, 200, "hành vi của SDK 2.28: lỗi của hook afterSettle bị bỏ qua");
  assert.ok(r.body.includes("premium-content"));
  assert.equal((await inner.get(channelId))?.chargedCumulativeAmount, "0", "phục vụ mà không ghi phí");
  assert.equal(truth.some(x => x.next !== null && BigInt(x.next) > 0n), false);
});

test("(K) bản sửa: request nạp bị từ chối ở bước ghi nhận 402 settle thất bại; không phí, không khóa, không dòng sổ sự thật", async t => {
  const { url, inner, log, truth } = await setup(t, { guard: true, depositSeen: false });
  const r = await depositRequest(url);
  assert.equal(commitEvents(log, false).length, 1);
  assert.equal(r.status, 402);
  assert.equal(r.body, "{}");
  assert.equal(r.body.includes("premium-content"), false);
  assert.equal(r.settle?.success, false);
  assert.equal(r.settle?.errorReason, "x402guard_exceeds-balance");
  const rec = await inner.get(channelId);
  assert.equal(rec?.chargedCumulativeAmount, "0");
  assert.equal(rec?.pendingRequest, undefined, "khóa của request bị từ chối được bỏ");
  assert.ok(log.some(e => e.event === "deposit-commit-refused" && e.lockCleared === true));
  assert.equal(truth.some(x => x.next !== null && BigInt(x.next) > 0n), false, "sổ sự thật không có commit");
});

test("(K) bản sửa: request nạp có khoản nạp đã thấy trên h vẫn được nhận, ghi phí và trả 200", async t => {
  const { url, inner, log, truth } = await setup(t, { guard: true, depositSeen: true });
  const r = await depositRequest(url);
  assert.equal(commitEvents(log, true).length, 1);
  assert.equal(commitEvents(log, false).length, 0);
  assert.equal(r.status, 200);
  assert.ok(r.body.includes("premium-content"));
  assert.equal(r.settle?.success, true);
  assert.equal((await inner.get(channelId))?.chargedCumulativeAmount, r.price);
  assert.deepEqual(truth.at(-1), { prev: "0", next: r.price });
});
