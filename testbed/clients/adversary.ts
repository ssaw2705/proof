// Client đối thủ (docs/research/08_sdk_and_environment.md; hành động a1–a10 ở 02 mục 3.5, ngân sách và
// quan sát ở 02 mục 3.6). Mỗi kênh dùng SDK gốc cho nạp và voucher (một BatchSettlementEvmScheme và salt riêng, kho
// file riêng), và viem trực tiếp cho initiateWithdraw/finalizeWithdraw (msg.sender là payer). ChannelConfig lấy từ
// payload SDK vừa ký, nên khớp từng byte với channelId SDK đã tính.
// Chỉ đọc trạng thái công khai trên chuỗi (channels, pendingWithdrawals, timestamp khối); không đọc kho, log hay
// hàng đợi claim của merchant hoặc harness (G11, 02 mục 3.6).
// Hành động có ở đây: a1, a2, a4, a7, a8. a3, a9, a10 cần ví hợp đồng (việc 2, mục 3 của kế hoạch), chưa có.
//
// CLI: ADV_ACTIONS (danh sách, chạy theo thứ tự): open | a1 | a2 | a4 | a7 | a8
//   open      mở kênh bằng một request (nạp kèm voucher đầu)
//   a1        initiateWithdraw toàn bộ phần còn rút được rồi gửi request mỗi INTERVAL_MS tới hạn d hoặc tới khi bị từ chối
//   a2        chờ tới d theo timestamp khối rồi finalizeWithdraw
//   a4        N_A kênh (khóa sinh từ SEED), mỗi kênh REQUESTS request, rồi rút đồng loạt
//   a7        PARALLEL request đồng thời trên một kênh, rồi gửi lại nguyên header thanh toán đã dùng
//   a8        chọn salt (thử SALT_TRIES giá trị) để channelId nhỏ nhất (SALT_TARGET=low) hoặc lớn nhất (high)
// Env khác: SEED (adv), INDEX (0), N_A (2), REQUESTS (3), INTERVAL_MS (2000), PARALLEL (4), CHANNEL_SALT,
//           DEPOSIT_MULTIPLIER (5), MERCHANT_URL, ENDPOINT (/resource), LOG_DIR. Tài khoản phải được nạp trước
//           (chain/setup.ts với SEEDED="<SEED>:<số kênh>").
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { toClientEvmSigner } from "@x402/evm";
import { BatchSettlementEvmScheme, computeChannelId } from "@x402/evm/batch-settlement/client";
import { FileClientChannelStorage } from "@x402/evm/batch-settlement/client/file-storage";
import { wrapFetchWithPayment, x402Client, x402HTTPClient } from "@x402/fetch";
import { createWalletClient, http, parseAbi, publicActions, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { chain, CONTRACTS, LOG_DIR, NETWORK, PORTS, RPC_URL, seededKey } from "../shared/config.js";
import { createLogger } from "../shared/instrument.js";

const CONFIG_TUPLE =
  "(address payer, address payerAuthorizer, address receiver, address receiverAuthorizer, address token, uint40 withdrawDelay, bytes32 salt)";
const batchAbi = parseAbi([
  "error WithdrawAmountExceedsAvailable()",
  `function initiateWithdraw(${CONFIG_TUPLE} config, uint128 amount)`,
  `function finalizeWithdraw(${CONFIG_TUPLE} config)`,
  `function refundWithSignature(${CONFIG_TUPLE} config, uint128 amount, uint256 nonce, bytes receiverAuthorizerSignature)`,
  "function refundNonce(bytes32 channelId) view returns (uint256)",
  "function channels(bytes32) view returns (uint128 balance, uint128 totalClaimed)",
  "function pendingWithdrawals(bytes32) view returns (uint128 amount, uint40 initiatedAt)",
]);

type ChannelConfig = {
  payer: Hex; payerAuthorizer: Hex; receiver: Hex; receiverAuthorizer: Hex; token: Hex; withdrawDelay: number; salt: Hex;
};
type BatchPayload = { type?: string; channelConfig?: ChannelConfig; voucher?: { channelId?: Hex; maxClaimableAmount?: string } };

const URL_ = `${process.env.MERCHANT_URL ?? `http://127.0.0.1:${PORTS.merchant}`}${process.env.ENDPOINT ?? "/resource"}`;
const log = createLogger("adversary");
const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export class AdversaryChannel {
  readonly account;
  readonly salt: Hex;
  private readonly wallet;
  private readonly storage: FileClientChannelStorage;
  private readonly httpClient: x402HTTPClient;
  private readonly fetchPaid: typeof fetch;
  private readonly scheme: BatchSettlementEvmScheme;
  private readonly seen: { last?: PaymentPayload } = {};
  config?: ChannelConfig;
  channelId?: Hex;

  // depositUnits (thêm 14/11/2026): nếu có, mỗi lần nạp lấy max(mức tối thiểu SDK yêu cầu, depositUnits × giá), qua
  // depositStrategy của SDK; nếu không, giữ hành vi mặc định (mức nạp tối thiểu do server công bố).
  constructor(readonly label: string, key: Hex, salt: Hex, depositMultiplier = 5, depositUnits?: number) {
    this.account = privateKeyToAccount(key);
    this.salt = salt;
    this.wallet = createWalletClient({ account: this.account, chain, transport: http(RPC_URL) }).extend(publicActions);
    this.storage = new FileClientChannelStorage({ directory: join(LOG_DIR, "adversary-store", this.account.address.toLowerCase()) });
    const scheme = this.scheme = new BatchSettlementEvmScheme(toClientEvmSigner(this.account, this.wallet), {
      depositPolicy: { depositMultiplier }, salt, storage: this.storage,
      ...(depositUnits ? { depositStrategy: (ctx: { requestAmount: string; minimumDepositAmount: string }) => {
        const want = BigInt(depositUnits) * BigInt(ctx.requestAmount), min = BigInt(ctx.minimumDepositAmount);
        return (want > min ? want : min).toString();
      } } : {}),
    });
    const client = new x402Client().setSpendControls({ maxAmountPerPayment: "$1" }).onAfterPaymentCreation(async ctx => {
      this.seen.last = ctx.paymentPayload;
    });
    client.register("eip155:*", scheme);
    this.httpClient = new x402HTTPClient(client);
    this.fetchPaid = wrapFetchWithPayment(fetch, this.httpClient);
  }

  private lastPayload = (): PaymentPayload | undefined => this.seen.last;

  // Một request có thanh toán; ghi một dòng log. Trả lại payload đã ký (nếu có) để a7 gửi lại.
  async request(tag: string) {
    const orderId = randomUUID();
    this.seen.last = undefined;
    const t0 = performance.now();
    try {
      const response = await this.fetchPaid(URL_, { method: "GET", headers: { "x-order-id": orderId } });
      const raw = await response.clone().text();
      const result = await this.httpClient.processResponse(response);
      const payload = this.lastPayload();
      const p = payload?.payload as BatchPayload | undefined;
      if (p?.channelConfig && !this.config) {
        this.config = p.channelConfig;
        this.channelId = p.voucher?.channelId;
      }
      const ctx = this.channelId ? await this.storage.get(this.channelId.toLowerCase()) : undefined;
      log({ event: "request", label: this.label, tag, orderId, status: result.status, paymentStatus: result.paymentStatus,
        premium: raw.includes("premium-content"), bodyHash: createHash("sha256").update(raw).digest("hex"),
        payloadType: p?.type ?? null, channelId: this.channelId ?? null, maxClaimableAmount: p?.voucher?.maxClaimableAmount ?? null,
        chargedCumulativeAmount: ctx?.chargedCumulativeAmount ?? null, ms: Number((performance.now() - t0).toFixed(1)) });
      return { status: result.status, payload };
    } catch (e) {
      log({ event: "request-error", label: this.label, tag, orderId, error: e instanceof Error ? e.message : String(e) });
      return { status: 0, payload: undefined };
    }
  }

  // Refund hợp tác qua SDK client (scheme.refund): server ký refund, facilitator nộp claim + refundWithSignature.
  // amount bỏ trống: refund toàn bộ phần còn lại theo server.
  async refund(tag: string, amount?: bigint) {
    const t0 = performance.now();
    try {
      const r = await this.scheme.refund(URL_, amount === undefined ? undefined : { amount: amount.toString() });
      log({ event: "refund-request", label: this.label, tag, channelId: this.channelId ?? null, amount: amount?.toString() ?? null,
        success: r.success, errorReason: r.errorReason ?? null, transaction: r.transaction ?? null, ms: Number((performance.now() - t0).toFixed(1)) });
      return { success: r.success, errorReason: r.errorReason };
    } catch (e) {
      log({ event: "refund-request", label: this.label, tag, channelId: this.channelId ?? null, amount: amount?.toString() ?? null,
        success: false, error: e instanceof Error ? e.message : String(e), ms: Number((performance.now() - t0).toFixed(1)) });
      return { success: false, errorReason: "client-error" };
    }
  }

  // Relay một refund đã ký mà không kèm claim (ai cũng gọi được refundWithSignature; hàm không có hạn).
  async relayRefund(r: { amount: string; refundNonce: string; refundAuthorizerSignature: Hex }) {
    if (!this.config) throw new Error(`${this.label}: kênh chưa mở`);
    const nonceBefore = await this.wallet.readContract({ address: CONTRACTS.batchSettlement, abi: batchAbi, functionName: "refundNonce", args: [this.channelId!] });
    try {
      const hash = await this.wallet.writeContract({ address: CONTRACTS.batchSettlement, abi: batchAbi, functionName: "refundWithSignature",
        args: [this.config, BigInt(r.amount), BigInt(r.refundNonce), r.refundAuthorizerSignature] } as never);
      const receipt = await this.wallet.waitForTransactionReceipt({ hash });
      log({ event: "relay-refund", label: this.label, channelId: this.channelId, tx: hash, status: receipt.status, block: receipt.blockNumber,
        amount: r.amount, nonce: r.refundNonce, nonceBefore: nonceBefore.toString() });
      return { status: receipt.status, tx: hash, block: receipt.blockNumber };
    } catch (e) {
      log({ event: "relay-refund", label: this.label, channelId: this.channelId, status: "error", amount: r.amount, nonce: r.refundNonce,
        nonceBefore: nonceBefore.toString(), error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
      return { status: "error" as const };
    }
  }

  // a7, nửa sau: gửi lại nguyên header thanh toán đã dùng, không ký mới.
  async replay(payload: PaymentPayload) {
    const res = await fetch(URL_, { method: "GET", headers: { "x-order-id": randomUUID(), "payment-signature": encodePaymentSignatureHeader(payload) } });
    const raw = await res.text();
    log({ event: "replay", label: this.label, status: res.status, premium: raw.includes("premium-content") });
    return res.status;
  }

  // ch theo kho của chính client (sau lần mở kênh bằng một request, đó là giá một request).
  async charged(): Promise<bigint> {
    if (!this.channelId) throw new Error(`${this.label}: kênh chưa mở`);
    const ctx = await this.storage.get(this.channelId.toLowerCase());
    return BigInt(ctx?.chargedCumulativeAmount ?? 0);
  }

  async onchain() {
    if (!this.channelId) throw new Error(`${this.label}: kênh chưa mở`);
    const [balance, totalClaimed] = await this.wallet.readContract({ address: CONTRACTS.batchSettlement, abi: batchAbi, functionName: "channels", args: [this.channelId] });
    const [amount, initiatedAt] = await this.wallet.readContract({ address: CONTRACTS.batchSettlement, abi: batchAbi, functionName: "pendingWithdrawals", args: [this.channelId] });
    const finalizeAfter = initiatedAt === 0 ? 0 : initiatedAt + (this.config?.withdrawDelay ?? 0);
    return { balance, totalClaimed, withdrawAmount: amount, initiatedAt, finalizeAfter };
  }

  private async send(functionName: "initiateWithdraw" | "finalizeWithdraw", args: readonly unknown[]) {
    const hash = await this.wallet.writeContract({ address: CONTRACTS.batchSettlement, abi: batchAbi, functionName, args } as never);
    const receipt = await this.wallet.waitForTransactionReceipt({ hash });
    const block = await this.wallet.getBlock({ blockNumber: receipt.blockNumber });
    log({ event: functionName, label: this.label, tx: hash, status: receipt.status, block: receipt.blockNumber, timestamp: block.timestamp, args: json(args.slice(1)) });
    return receipt;
  }

  async chainTime() {
    return Number((await this.wallet.getBlock()).timestamp);
  }

  // a1, nửa đầu: rút toàn bộ phần còn rút được (balance − totalClaimed trên chuỗi), hoặc amount nếu có.
  async initiateWithdraw(amount?: bigint) {
    if (!this.config) throw new Error(`${this.label}: kênh chưa mở`);
    const s = await this.onchain();
    return this.send("initiateWithdraw", [this.config, amount ?? s.balance - s.totalClaimed]);
  }

  // a2: chờ tới d = initiatedAt + withdrawDelay theo timestamp khối, rồi finalize.
  async finalizeAtDeadline() {
    if (!this.config) throw new Error(`${this.label}: kênh chưa mở`);
    const { finalizeAfter } = await this.onchain();
    if (finalizeAfter === 0) throw new Error(`${this.label}: không có lệnh rút chờ`);
    while ((await this.chainTime()) < finalizeAfter) await sleep(1000);
    return this.send("finalizeWithdraw", [this.config]);
  }
}

// a8: chọn salt để channelId rơi vào đầu (low) hoặc cuối (high) thứ tự liệt kê; dùng 402 công khai của merchant.
export async function chooseSalt(payer: Hex, target: "low" | "high", tries: number): Promise<{ salt: Hex; channelId: Hex }> {
  const res = await fetch(URL_);
  const httpClient = new x402HTTPClient(new x402Client());
  const body = await res.json().catch(() => undefined);
  const req = httpClient.getPaymentRequiredResponse(name => res.headers.get(name), body).accepts[0] as PaymentRequirements;
  const extra = req.extra as { receiverAuthorizer: Hex; withdrawDelay: number };
  let best: { salt: Hex; channelId: Hex } | undefined;
  for (let i = 0; i < tries; i++) {
    const salt = `0x${i.toString(16).padStart(64, "0")}` as Hex;
    const channelId = computeChannelId({ payer, payerAuthorizer: payer, receiver: req.payTo as Hex, receiverAuthorizer: extra.receiverAuthorizer,
      token: req.asset as Hex, withdrawDelay: extra.withdrawDelay, salt }, NETWORK) as Hex;
    if (!best || (target === "low" ? BigInt(channelId) < BigInt(best.channelId) : BigInt(channelId) > BigInt(best.channelId))) best = { salt, channelId };
  }
  return best!;
}

async function main() {
  const actions = (process.env.ADV_ACTIONS ?? "open").split(",").map(s => s.trim()).filter(Boolean);
  const seed = process.env.SEED ?? "adv";
  const index = Number(process.env.INDEX ?? 0);
  const nA = Number(process.env.N_A ?? 2);
  const requests = Number(process.env.REQUESTS ?? 3);
  const intervalMs = Number(process.env.INTERVAL_MS ?? 2000);
  const parallel = Number(process.env.PARALLEL ?? 4);
  const depositMultiplier = Number(process.env.DEPOSIT_MULTIPLIER ?? 5);
  let salt = (process.env.CHANNEL_SALT ?? `0x${"00".repeat(32)}`) as Hex;

  if (actions.includes("a8")) {
    const payer = privateKeyToAccount(seededKey(seed, index)).address;
    const chosen = await chooseSalt(payer, (process.env.SALT_TARGET ?? "low") as "low" | "high", Number(process.env.SALT_TRIES ?? 256));
    log({ event: "a8", payer, ...chosen });
    salt = chosen.salt;
  }

  const channels = actions.includes("a4")
    ? Array.from({ length: nA }, (_, i) => new AdversaryChannel(`${seed}-${i}`, seededKey(seed, i), salt, depositMultiplier))
    : [new AdversaryChannel(`${seed}-${index}`, seededKey(seed, index), salt, depositMultiplier)];
  log({ event: "start", actions, url: URL_, channels: channels.map(c => ({ label: c.label, payer: c.account.address, salt: c.salt })) });

  for (const action of actions) {
    if (action === "a8") continue;
    if (action === "open") {
      for (const c of channels) await c.request("open");
    } else if (action === "a1") {
      const c = channels[0];
      if (!c.config) await c.request("open");
      await c.initiateWithdraw();
      const { finalizeAfter } = await c.onchain();
      // Gửi tiếp tới hạn d hoặc tới khi merchant từ chối.
      for (let k = 0; ; k++) {
        if ((await c.chainTime()) >= finalizeAfter) break;
        const { status } = await c.request(`a1-${k}`);
        if (status !== 200) break;
        await sleep(intervalMs);
      }
    } else if (action === "a2") {
      for (const c of channels) if ((await c.onchain()).finalizeAfter !== 0) await c.finalizeAtDeadline();
    } else if (action === "a4") {
      for (const c of channels) for (let k = 0; k < requests; k++) await c.request(`a4-${k}`);
      await Promise.all(channels.map(c => c.initiateWithdraw()));
    } else if (action === "a7") {
      const c = channels[0];
      if (!c.config) await c.request("open");
      const results = await Promise.all(Array.from({ length: parallel }, (_, k) => c.request(`a7-par-${k}`)));
      const used = results.find(r => r.payload)?.payload;
      if (used) await c.replay(used);
    } else {
      throw new Error(`ADV_ACTIONS không hợp lệ: ${action}`);
    }
  }
  for (const c of channels) if (c.channelId) log({ event: "final", label: c.label, channelId: c.channelId, ...json(await c.onchain()) });
}

if (process.argv[1]?.endsWith("adversary.ts")) {
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
