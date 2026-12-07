// Engine dùng chung cho CM (CM-1 + CM-2) và các baseline tự cài (B2, B3b, B4, B4q, B5). Mọi khác biệt giữa các cấu
// hình nằm ở EnginePolicy (testbed/mechanisms/policies.ts); công thức nằm ở queue.ts. SDK không bị vá: engine đứng
// ngoài SDK, bọc kho (ChannelStorage), đăng ký hook thủ công của x402ResourceServer (chạy TRƯỚC hook của scheme, nên
// cả voucher kiểm cục bộ cũng đi qua cổng), và gửi claim qua đúng đường facilitator /settle mà ChannelManager dùng.
//
// Ánh xạ rule → mã (09 mục 1.4 và mục 2; 02 B-SR1–17):
//   (K) B-SR3/B-SR5, (T) B-SR3 + B-SR4(a), (N) B-SR4(b), (V) B-SR2     → install (hook onBeforeVerify) → decide → queue.admit
//   (K) với request nạp: cổng tính khoản nạp đi kèm; phí chỉ được ghi  → wrapStorage.updateChannel (deposit-commit): đợi h
//       khi lát cắt h đã thấy khoản nạp (kiểm lại với phần nạp bằng 0)     thấy khoản nạp rồi kiểm lại (K), (T), (N), (V);
//       từ chối thì request thất bại, không có phản hồi 200                refuseCommit + mechanisms/commit-guard.ts
//   (S) B-SR8, "Nhận nguyên tử toàn cục": mọi quyết định nhận và bước chọn lô của worker qua một hàng chờ tuần tự
//       (serialize); request đã qua cổng mà chưa ghi giữ chỗ trong resv tới khi ghi bền, hủy hay thất bại
//   (S′) refund: trần r ≤ bal_s − ch, và r ≤ bal_s − w − ch khi đã thấy lệnh rút; sổ refund bền   → decideRefund, reconcileRefunds
//   (W) I1 + B-SR16, XLOW / E2                                          → tick → queue.selectBatch, queue.target
//   E1 (mô phỏng từng hàng), (A) B-SR17 quy lỗi theo hàng + cách ly    → simulateRow, attribute (chỉ lỗi chữ ký; mô phỏng lại
//       trong ngữ cảnh khối của lần thực thi), quarantine
//   "Đọc cũ": lát cắt h không giảm, có checkpoint; f chỉ xóa khi giao dịch vào khối ở khối ≤ h, hoặc khi biết chắc
//       giao dịch không được phát                                       → ChainWatch, submit
//   (E) B-SR6 ghi bền trước phản hồi                                     → configs/storage.ts (fsync; CM-noE ghi trễ)
//   (R) B-SR12: baseline max(ch, tc) mỗi lần đọc; sau khôi phục không phục vụ và không refund tới khi mọi claim gửi
//       trước lúc khôi phục đã chốt                                      → channelView, quiesce, resolveClaim; sổ: recovery-state.ts
// Ablation qua EnginePolicy.protections và gate: CM-noE, CM-noK, CM-noA, CM-noSprime, CM-noR, CM-noV, CM-noBind; CM-noDelta
// qua QueueParams.delta (policies.ts).
// Không có ở đây: B-SR7 (phát lại theo định danh thao tác), B-SR14, mất kho hoàn toàn (f2).
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { HTTPFacilitatorClient } from "@x402/core/server";
import type { x402ResourceServer } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { BATCH_SETTLEMENT_ADDRESS, BATCH_SETTLEMENT_DOMAIN, claimBatchTypes } from "@x402/evm";
import { computeChannelId } from "@x402/evm/batch-settlement/client";
import type { Channel, ChannelStorage } from "@x402/evm/batch-settlement/server";
import { BaseError, createWalletClient, decodeErrorResult, encodeFunctionData, getAddress, http, isHash, isHex, parseAbi, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { chain, CHAIN_ID, NETWORK, RPC_URL, USDC } from "../shared/config.js";
import { ChainWatch } from "./chain-watch.js";
import { type PendingClaim, RecoveryState, refundCeiling } from "./recovery-state.js";
import {
  admit, skippedAfterFailure, type AdmitRules, type Chan, INF, key, type KeyMode, nDep, nMax, type QueueParams, type Row, selectBatch,
  type TargetRule, type XPlacement,
} from "./queue.js";

export type WorkerPolicy = {
  keyMode: KeyMode;            // thứ tự lấy hàng
  targetRule: TargetRule;      // ch (SDK) | cap-bal (PR #3726) | durable (B-SR16)
  xPlacement: XPlacement;      // shared | xlow | singleton (E2)
  B: number;
  periodSec: number;           // Δ_cl cho việc không gấp
  eagerUrgent: boolean;        // gửi ngay khi có hàng gấp (CM, 09 Bổ đề 5 với worker lười cho hàng không gấp)
  triggerOnWithdrawal: boolean;// chạy một chu kỳ ngay khi thấy lệnh rút (issue #3464 mục 1, PR #4211)
  onFailure: "stop" | "continue";
  preSim: boolean;             // mô phỏng từng hàng trong ngữ cảnh thực thi trước khi gộp lô (E1, kiểu TAP)
  quarantineKq?: number;       // cách ly sau k_q lần quy lỗi (B-SR17 / ERC-4337)
  // Ngữ cảnh mô phỏng lại từng hàng khi quy lỗi. "execution": khối mà giao dịch đã vào, hoặc "pending" khi giao dịch không
  // được phát (09 mục 6, E3: quy lỗi theo lần thực thi). Bỏ trống: "latest", như B4q và B5 của campaign v3.
  attribution?: "execution";
  // Sau một lô thất bại, các hàng của lô bị bỏ qua tới hết lượt gửi. true: trừ hàng lớp F đang gấp, như (W) đòi (sai lệch
  // "skipped rows" của Appendix engine, R4 vòng 2). Bỏ trống: bỏ qua mọi hàng, như engine đóng băng của campaign v4.
  retryUrgentAfterFailure?: boolean;
};

// reactionBoundS: cận Δ mà verdict dùng để xét lượt có trong giả định; cùng giá trị cho CM và mọi ablation, kể cả CM-noDelta.
export type EnginePolicy = { name: string; gate?: AdmitRules; queue: QueueParams; worker: WorkerPolicy; protections?: {
  durableBeforeResponse?: false; confirmedDeposits?: false; signatureOnly?: false; capPendingWithdrawRefund?: false; quietRecovery?: false;
  bindCommit?: false;
}; reactionBoundS?: number };

const ZERO = "0x0000000000000000000000000000000000000000";
const claimAbi = parseAbi([
  "struct ChannelConfig { address payer; address payerAuthorizer; address receiver; address receiverAuthorizer; address token; uint40 withdrawDelay; bytes32 salt; }",
  "struct Voucher { ChannelConfig channel; uint128 maxClaimableAmount; }",
  "struct VoucherClaim { Voucher voucher; bytes signature; uint128 totalClaimed; }",
  "function claimWithSignature(VoucherClaim[] voucherClaims, bytes authorizerSignature)",
  "function refund(ChannelConfig config, uint128 amount)",
  "error InvalidSignature()",
  "error ECDSAInvalidSignature()",
  "error ECDSAInvalidSignatureLength(uint256 length)",
  "error ECDSAInvalidSignatureS(bytes32 s)",
  "error ClaimExceedsBalance()",
]);

// Thời gian tối đa đợi bộ theo dõi chuỗi thấy một khoản nạp đã có receipt, trước khi kiểm lại phí ở bước ghi.
const DEPOSIT_WAIT_MS = Number(process.env.XG_DEPOSIT_WAIT_MS ?? 15_000);
// (R) và giả định "Lùi kho" (09 mục 1.4): một claim trong sổ mà relay chưa có dấu vết được coi là chưa phát khi đã
// quá cận của G4 kể từ lúc ghi sổ (lúc ghi sổ ≥ mốc s của claim), cộng một biên cho việc ghi log của relay. Dưới G4,
// claim đã phát thì vào khối và được thấy trong L kể từ s. XG_RECOVERY_WAIT_MS ghi đè cận này (chỉ dùng cho test).
const RECOVERY_WAIT_OVERRIDE_MS = process.env.XG_RECOVERY_WAIT_MS ? Number(process.env.XG_RECOVERY_WAIT_MS) : undefined;
const RELAY_TRACE_MARGIN_MS = 2_000;
// Chu kỳ đối chiếu sổ refund với refundNonce trên chuỗi (refund bị chặn về 0 không phát sự kiện Refunded).
const REFUND_CHECK_MS = Number(process.env.XG_REFUND_CHECK_MS ?? 2_000);

type Claim = { voucher: { channel: Channel["channelConfig"]; maxClaimableAmount: string }; signature: string; totalClaimed: string };
type Log = (e: Record<string, unknown>) => void;
const max = (a: bigint, b: bigint) => a > b ? a : b;
type Reservation = { b: bigint; cls: "F" | "X"; bal: bigint; payment: PaymentPayload; requirements: PaymentRequirements; deposit: boolean; admittedAtMs: number };
type Refusal = { reason: string; signature: string; pendingId?: string; deposit: boolean };
type StoredPending = NonNullable<Channel["pendingRequest"]> & { payloadType?: "voucher" | "deposit" };
type RowError = "signature" | "balance" | "rpc" | "config" | "other";

export function claimRowError(error: unknown): RowError {
  const raw = error instanceof BaseError ? (error.walk(e => {
    const data = (e as { data?: unknown } | undefined)?.data;
    return typeof data === "string" && isHex(data);
  }) as { data?: Hex } | undefined)?.data : undefined;
  if (!raw) return "rpc";
  try {
    const { errorName } = decodeErrorResult({ abi: claimAbi, data: raw });
    if (errorName === "ClaimExceedsBalance") return "balance";
    if (errorName === "InvalidSignature" || errorName.startsWith("ECDSAInvalidSignature")) return "signature";
  } catch { /* Revert khác ABI của claim. */ }
  return "other";
}

export class Engine {
  private readonly cache = new Map<string, Channel>();           // bản ghi kho đã ghi bền, theo channelId
  private readonly resv = new Map<string, Reservation>();
  private readonly refusedCommits = new Map<string, { signature: string; reason: string }>(); // (K) ở bước ghi
  private readonly inflight = new Map<string, bigint>();
  private markS?: number; // thời điểm mark (giây) của giao dịch đang bay; có nghĩa khi inflight khác rỗng
  private lastQueueState?: string;
  private readonly quar = new Set<string>();
  private readonly tcLocal = new Map<string, bigint>();          // tc đã chốt theo receipt của chính worker
  private readonly rowFail = new Map<string, number>();
  private gateQ: Promise<unknown> = Promise.resolve();
  private busy = false;
  private stopped = false;
  private recovering = false;                                    // khoảng tĩnh lặng sau khôi phục (R)
  private restoring?: Promise<void>;
  private readonly syncedTc = new Map<string, bigint>();          // CM-noR: tc lúc khởi động, đồng bộ một lần như v1
  private readonly refundSigning = new Map<string, PaymentPayload>(); // request refund đang chạy trong SDK, theo kênh
  private wantPeriodic = false;
  private timers: NodeJS.Timeout[] = [];
  private readonly facilitator: HTTPFacilitatorClient;
  readonly stats = { submitted: 0, succeeded: 0, failedSim: 0, failedTx: 0, rowsDropped: 0, quarantined: 0, admitted: 0, rejected: {} as Record<string, number> };

  readonly storage: ChannelStorage;   // kho đã bọc; merchant đưa kho này cho scheme của SDK

  constructor(
    readonly policy: EnginePolicy,
    inner: ChannelStorage,
    facilitatorUrl: string,
    private readonly ra: PrivateKeyAccount,
    readonly watch: ChainWatch,
    private readonly relayer: Hex,
    private readonly merchant: Hex,
    private readonly log: Log,
    private readonly recovery?: RecoveryState,
  ) {
    this.facilitator = new HTTPFacilitatorClient({ url: facilitatorUrl });
    this.storage = this.wrapStorage(inner);
  }

  // ---------- kho ----------
  // Bọc kho của SDK: giữ bản sao mới nhất của mỗi bản ghi để cổng nhận không phải đọc đĩa, và trả giữ chỗ khi
  // phí đã được ghi bền.
  private wrapStorage(inner: ChannelStorage): ChannelStorage {
    return {
      get: async id => this.channelView(await inner.get(id)),
      list: () => inner.list(),
      updateChannel: async (id, update) => {
        const k = id.toLowerCase();
        // (K): SDK chỉ ghi phí của một request nạp sau khi giao dịch nạp có receipt. Trước khi kiểm lại ở bước ghi,
        // đợi lát cắt h của bộ theo dõi bao phủ khoản nạp, để mọi quyết định dùng cùng một nguồn trạng thái chuỗi.
        const pendingDeposit = this.resv.get(k);
        const confirmed = this.policy.protections && this.policy.protections.confirmedDeposits !== false;
        if (confirmed && pendingDeposit?.deposit && this.cache.get(k)?.pendingRequest) {
          const seen = await this.watch.waitUntil(() => this.balance(k) >= pendingDeposit.bal, DEPOSIT_WAIT_MS);
          if (!seen) this.log({ event: "deposit-not-observed", channelId: k, need: pendingDeposit.bal, have: this.balance(k), h: this.watch.lastBlock });
        }
        return this.serialize(async () => {
        const rs = this.resv.get(k);
        const refusal: { v?: Refusal } = {};
        let closedPending = false;
        let increased = false;
        const r = await inner.updateChannel(id, current => {
          const previous = this.channelView(current);
          const next = update(previous);
          if (!this.policy.protections || !next || next === previous) return next === previous ? current : next;
          closedPending = Boolean(previous?.pendingRequest && !next.pendingRequest);
          const charge = previous && closedPending && BigInt(next.chargedCumulativeAmount) > BigInt(previous.chargedCumulativeAmount);
          increased = Boolean(charge);
          if (charge && !rs) {
            refusal.v = { reason: "missing-reservation", signature: next.signature, pendingId: previous.pendingRequest?.pendingId,
              deposit: (previous.pendingRequest as StoredPending).payloadType === "deposit" };
            return current;
          }
          if (charge && rs && (rs.deposit || this.policy.protections.bindCommit !== false)) {
            const b = BigInt(next.chargedCumulativeAmount);
            const stage = !rs.deposit ? "voucher-commit" : confirmed ? "deposit-commit" : "receipt-only-deposit";
            const admitted = this.evaluate(k, rs.cls, b, 0n, rs.requirements, stage);
            this.gateLog(k, b, rs.deposit ? "deposit-commit" : "voucher-commit", admitted);
            if (!admitted.result.ok) {
              refusal.v = { reason: admitted.result.reason, signature: next.signature, pendingId: previous.pendingRequest?.pendingId, deposit: rs.deposit };
              return current;
            }
          }
          if (rs && next.pendingRequest && next.pendingRequest.pendingId !== previous?.pendingRequest?.pendingId) {
            const pendingRequest: StoredPending = { ...next.pendingRequest, expiresAt: Number.MAX_SAFE_INTEGER,
              payloadType: rs.deposit ? "deposit" : "voucher" };
            return { ...next, pendingRequest };
          }
          return next;
        });
        if (r.channel) this.cache.set(k, r.channel); else if (r.status === "deleted") this.cache.delete(k);
        if (refusal.v) await this.refuseCommit(id, inner, refusal.v);
        else if (rs && r.channel && (this.policy.protections ? closedPending && r.status === "updated" : BigInt(r.channel.chargedCumulativeAmount) >= rs.b)) {
          this.resv.delete(k);
          if (this.policy.protections && increased) this.log({ event: "fee-committed", channelId: k, b: r.channel.chargedCumulativeAmount,
            payload: rs.deposit ? "deposit" : "voucher", admittedAtMs: rs.admittedAtMs, committedAtMs: Date.now() });
        }
        this.recordQueue();
        return r;
        });
      },
    };
  }

  // SDK 2.28 không gọi onSettleFailure khi voucher bị từ chối trong beforeSettle.
  // Mở khóa ở đây cho cả hai loại request. Riêng deposit ghi trong afterSettle nên
  // commitRefusalGuard cần nhận lý do để thay phản hồi thành công đã đệm.
  private async refuseCommit(id: string, inner: ChannelStorage, f: Refusal) {
    const k = id.toLowerCase();
    const c = await inner.updateChannel(id, cur =>
      cur?.pendingRequest && cur.pendingRequest.pendingId === f.pendingId ? { ...cur, pendingRequest: undefined } : cur);
    if (c.channel) this.cache.set(k, c.channel);
    this.resv.delete(k);
    // 2.28: voucher trả abort từ beforeSettle, chỉ afterSettle của deposit cần guard ở đường HTTP.
    if (f.deposit) this.refusedCommits.set(k, { signature: f.signature.toLowerCase(), reason: f.reason });
    this.log({ event: f.deposit ? "deposit-commit-refused" : "voucher-commit-refused", channelId: k,
      reason: f.reason, pendingId: f.pendingId ?? null, lockCleared: c.status === "updated", h: this.watch.lastBlock });
  }

  // Lý do từ chối ở bước ghi của đúng voucher này (khớp channelId và chữ ký), lấy ra một lần.
  takeRefusedCommit(channelId: string, signature: string): string | undefined {
    const k = channelId.toLowerCase();
    const f = this.refusedCommits.get(k);
    if (!f || f.signature !== signature.toLowerCase()) return undefined;
    this.refusedCommits.delete(k);
    return f.reason;
  }

  // bal_s = bal(h) − refund đã nhận ở cổng mà chưa thấy trên chuỗi (S′). Mọi quyết định của engine dùng giá trị này.
  // Riêng góc nhìn của SDK cho chính request refund đang chạy trên kênh (forSdk) không trừ refund đó, để SDK tính
  // phần còn lại và ký đúng số đã qua cổng; SDK giữ pendingRequest nên không request nào khác của kênh dùng góc nhìn này.
  private balance(id: string, observed = this.watch.get(id), forSdk = false) {
    if (forSdk && this.refundSigning.has(id)) return observed.bal;
    return max(0n, observed.bal - BigInt(this.recovery?.refund(id)?.amount ?? 0));
  }

  private channelView(current?: Channel): Channel | undefined {
    if (!current || !this.policy.protections) return current;
    const id = current.channelId.toLowerCase();
    const oc = this.watch.get(id);
    // (R): baseline max(ch, tc) ở mỗi lần đọc. CM-noR: chỉ đồng bộ một lần với tc lúc khởi động (B-SR12 bản v1).
    const floor = this.policy.protections.quietRecovery === false ? (this.syncedTc.get(id) ?? 0n) : oc.tc;
    return { ...current, totalClaimed: String(oc.tc), balance: String(this.balance(id, oc, true)),
      withdrawRequestedAt: oc.tw ?? 0, chargedCumulativeAmount: String(max(BigInt(current.chargedCumulativeAmount), floor)) };
  }

  async loadCache() {
    for (const c of await this.storage.list()) this.cache.set(c.channelId.toLowerCase(), c);
  }

  // ---------- ảnh chụp hàng đợi ----------
  snapshot(withoutReservation?: string): Chan[] {
    const ids = new Set<string>([...this.cache.keys(), ...this.resv.keys()]);
    const out: Chan[] = [];
    for (const id of ids) {
      const rec = this.cache.get(id);
      const rs = id === withoutReservation ? undefined : this.resv.get(id);
      const oc = this.watch.get(id);
      const chc = rec ? BigInt(rec.chargedCumulativeAmount) : 0n;
      // Giữ chỗ của request nạp chỉ được bỏ khỏi n và ΣU_fin khi phí của nó sẽ được kiểm lại ở bước ghi (deposit-commit);
      // Với CM-noK, giữ chỗ đã tính vào N/V tại cổng. Bước ghi vẫn kiểm T.
      const recheck = this.policy.protections && this.policy.protections.confirmedDeposits !== false;
      const resvB = rs && !(rs.deposit && recheck) ? rs.b : 0n;
      out.push({
        id,
        cls: rec ? (getAddress(rec.channelConfig.payerAuthorizer) === ZERO ? "X" : "F") : (rs?.cls ?? "F"),
        ch: chc > resvB ? chc : resvB,
        chc,
        tc: this.policy.protections ? oc.tc : [oc.tc, rec ? BigInt(rec.totalClaimed) : 0n, this.tcLocal.get(id) ?? 0n].reduce(max),
        // Số dư đã xác nhận: bộ theo dõi sự kiện trễ tới một nhịp thăm dò sau khi nạp, còn bản ghi SDK cập nhật ngay
        // khi giao dịch nạp có receipt; trước khi có sự kiện làm giảm số dư, lấy max của hai nguồn (đều đã xác nhận).
        bal: this.policy.protections ? this.balance(id, oc) : oc.reducedAtMs !== undefined ? oc.bal
          : [oc.bal, rec ? BigInt(rec.balance) : 0n, rs?.bal ?? 0n].reduce(max),
        w: oc.w, d: oc.d, seen: oc.seenAtMs !== undefined,
        fl: this.inflight.get(id) ?? 0n,
        quarantined: this.quar.has(id),
      });
    }
    return out;
  }

  // Chỉ hàng đã ghi mới có thể gấp. Ghi cả hàng chưa được chọn để verdict có mẫu số đầy đủ. sendByMs: mốc s cuối cùng mà
  // (W) còn giữ đích của hàng ở phần lộ (s + L ≤ d − m); sau mốc đó worker không còn hàng để gửi, nên thời gian rảnh sau
  // mốc không phải phản ứng chậm. Đích không bị hạ (CM-nosr16) thì không có mốc.
  private recordQueue(atMs = Date.now()) {
    if (!this.policy.protections) return;
    const q = this.policy.queue;
    const rows = this.snapshot().filter(c => !c.quarantined && key({ ...c, ch: c.chc }, "exposed") < INF).sort((a, b) => (a.id < b.id ? -1 : 1));
    const urgent = rows.map(c => c.id);
    const sendByMs = rows.map(c => (this.policy.worker.targetRule === "durable" ? Math.floor(((c.d as number) - q.m - q.L) * 1000) : null));
    const occupied = this.inflight.size > 0;
    const state = JSON.stringify([occupied, urgent, sendByMs]);
    if (state === this.lastQueueState) return;
    this.lastQueueState = state;
    this.log({ event: "queue-state", atMs, urgent, sendByMs, occupied });
  }

  // ---------- cổng nhận (CM-1) ----------
  install(rs: x402ResourceServer) {
    const gate = this.policy.gate;
    if (!gate) return;
    rs.onBeforeVerify(async ctx => {
      try {
        return await this.serialize(() => this.decide(ctx.paymentPayload as unknown as PaymentPayload, ctx.requirements as unknown as PaymentRequirements));
      } catch (e) {
        // Không đoán khi thiếu trạng thái (B-SR5): từ chối thay vì để SDK bỏ qua hook.
        this.log({ event: "gate-error", error: String((e as Error).message ?? e) });
        return { abort: true as const, reason: "x402guard_gate_error", message: "admission state unavailable" };
      }
    });
    // Voucher ghi trong beforeSettle, deposit ghi trong afterSettle của scheme. Kho trả giữ chỗ khi đã ghi.
    const release = async (p: unknown, signed: boolean, settled = false) => {
      const raw = (p as PaymentPayload).payload as { type?: string; voucher?: { channelId?: string } };
      const id = raw.voucher?.channelId?.toLowerCase();
      if (!id) return;
      if (!settled && (!this.policy.protections || this.resv.get(id)?.payment === p)) this.resv.delete(id);
      if (raw.type !== "refund" || this.refundSigning.get(id) !== p) return;
      // Trước bước settle, SDK chưa ký refund: bỏ mục khỏi sổ. Từ bước settle, chữ ký có thể đã tới relay: giữ mục
      // tới khi refundNonce trên chuỗi vượt qua nonce đã ký (reconcileRefunds).
      await this.serialize(async () => {
        this.refundSigning.delete(id);
        if (!signed && this.recovery?.refund(id)) {
          await this.recovery.setRefund(id, undefined);
          this.recordQueue();
          this.log({ event: "refund-released", channelId: id, h: this.watch.lastBlock });
        }
      });
    };
    rs.onVerifyFailure(async ctx => { await release(ctx.paymentPayload, false); });
    rs.onVerifiedPaymentCanceled(async ctx => { await release(ctx.paymentPayload, false); });
    rs.onSettleFailure(async ctx => { await release(ctx.paymentPayload, true); });
    rs.onAfterSettle(async ctx => { await release(ctx.paymentPayload, true, true); });
    if (!this.policy.protections) return;
    // SDK 2.28 không gọi hook nào khi bước verify kết thúc với isValid = false (chữ ký sai, lệch mức tích lũy, một hook
    // beforeVerify đứng sau chặn) hoặc khi beforeSettle chặn vì lý do khác. Request đó không còn ghi phí được nữa, nên giữ
    // chỗ và mục refund của chính nó phải được trả; nếu không, một voucher sai khóa kênh mãi. Trả theo đúng payload.
    const verify = rs.verifyPayment.bind(rs), settle = rs.settlePayment.bind(rs);
    rs.verifyPayment = async (...a: Parameters<typeof verify>) => {
      let valid = false;
      try { const r = await verify(...a); valid = r.isValid; return r; }
      finally { if (!valid) await release(a[0], false); }
    };
    rs.settlePayment = async (...a: Parameters<typeof settle>) => {
      try { return await settle(...a); }
      finally { await release(a[0], true); }
    };
  }

  private serialize<T>(fn: () => Promise<T> | T): Promise<T> {
    const p = this.gateQ.then(fn, fn);
    this.gateQ = p.catch(() => undefined);
    return p;
  }

  // Một quyết định nhận trên ảnh chụp hiện tại (gọi trong hàng chờ tuần tự của cổng nhận).
  private evaluate(id: string, cls: "F" | "X", b: bigint, extra: bigint, req: PaymentRequirements,
    stage: "gate" | "voucher-commit" | "deposit-commit" | "receipt-only-deposit" = "gate") {
    const all = this.snapshot(stage === "gate" ? undefined : id);
    const oc = this.watch.get(id);
    const known = all.find(x => x.id === id);
    const c: Chan = known ?? {
      id, cls, ch: 0n, chc: 0n, tc: oc.tc, bal: this.policy.protections ? this.balance(id, oc) : oc.bal, w: oc.w, d: oc.d,
      seen: oc.seenAtMs !== undefined, fl: 0n, quarantined: false,
    };
    const now = Date.now() / 1000;
    const inflightMarkS = this.inflight.size > 0 ? this.markS : undefined;
    const result = admit(known ? all : [...all, c], { c, b, extraBalance: extra, price: BigInt(req.amount), now, inflightMarkS },
      this.policy.queue, this.policy.gate!, stage === "deposit-commit" ? "gate" : stage);
    return { result, c, now, nDep: nDep(all), nMax: nMax(this.policy.queue) };
  }

  private gateLog(id: string, b: bigint, payload: string, e: ReturnType<Engine["evaluate"]>) {
    const r = e.result;
    const common = { channelId: id, b, payload, nDep: e.nDep, nMax: e.nMax, d: e.c.d, now: e.now, h: this.watch.lastBlock };
    if (r.ok) { this.log({ event: "gate", ok: true, mode: r.mode, ...common }); return; }
    this.stats.rejected[r.reason] = (this.stats.rejected[r.reason] ?? 0) + 1;
    this.log({ event: "gate", ok: false, reason: r.reason, detail: r.detail, ...common });
  }

  private decide(pp: PaymentPayload, req: PaymentRequirements) {
    const raw = pp.payload as {
      type?: string; channelConfig?: { payerAuthorizer: string }; voucher?: { channelId: string; maxClaimableAmount: string };
      deposit?: { amount: string }; amount?: string;
    };
    if (raw.type === "refund") return this.decideRefund(pp, raw.voucher!.channelId.toLowerCase(), raw.amount);
    if (raw.type !== "voucher" && raw.type !== "deposit") return undefined;
    const id = raw.voucher!.channelId.toLowerCase();
    if (this.recovering) return this.reject(id, BigInt(raw.voucher!.maxClaimableAmount), raw.type, "recovering");
    const cls = raw.channelConfig && getAddress(raw.channelConfig.payerAuthorizer) === ZERO ? "X" : "F";
    const b = BigInt(raw.voucher!.maxClaimableAmount);
    if (this.policy.protections && this.resv.has(id)) return this.reject(id, b, raw.type, "channel-busy");
    // Request nạp: cổng tính khoản nạp đi kèm để quyết định thử. (K) "không tính khoản nạp chưa xác nhận" được thực thi
    // ở bước ghi (deposit-commit), nơi phí chỉ được ghi khi lát cắt h đã thấy khoản nạp.
    const extra = raw.type === "deposit" ? BigInt(raw.deposit!.amount) : 0n;
    const e = this.evaluate(id, cls, b, extra, req);
    this.gateLog(id, b, raw.type, e);
    const r = e.result;
    if (r.ok) {
      this.stats.admitted++;
      // Giữ chỗ sống tới khi request kết thúc (ghi phí, verify thất bại, hủy, settle thất bại); không có hạn theo
      // thời gian, để U_fin của (N) và (X) luôn tính request đã qua cổng mà chưa ghi (B-SR8).
      this.resv.set(id, { b, cls: e.c.cls, bal: e.c.bal + extra, payment: pp, requirements: req, deposit: raw.type === "deposit", admittedAtMs: Math.round(e.now * 1000) });
      if (r.mode === "time" && this.policy.worker.eagerUrgent) setImmediate(() => void this.tick("admit"));
      return undefined;
    }
    return { abort: true as const, reason: `x402guard_${r.reason}`, message: `rejected by admission control: ${r.reason}` };
  }

  private reject(id: string, b: bigint, payload: string, reason: string, detail?: Record<string, unknown>) {
    this.stats.rejected[reason] = (this.stats.rejected[reason] ?? 0) + 1;
    this.log({ event: "gate", ok: false, reason, detail, channelId: id, b, payload, now: Date.now() / 1000, h: this.watch.lastBlock });
    return { abort: true as const, reason: `x402guard_${reason}`, message: `rejected by admission control: ${reason}` };
  }

  // (S′), B-SR8 bổ sung: nhận refund r chỉ khi r ≤ bal_s − ch, và r ≤ bal_s − w − ch khi đã thấy lệnh rút đang chờ
  // (CM-noSprime bỏ điều kiện sau). Ghi bền r vào sổ refund trong cùng bước tuần tự, trước khi SDK ký ở bước settle.
  // Không nhận refund trong khoảng tĩnh lặng sau khôi phục (R, PH-04). Cấu hình không có protections giữ hành vi SDK.
  private async decideRefund(pp: PaymentPayload, id: string, amount: string | undefined) {
    if (!this.policy.protections || !this.recovery) return undefined;
    const rec = this.cache.get(id);
    const known = this.snapshot().find(c => c.id === id);
    const oc = this.watch.get(id);
    const balS = this.balance(id, oc);
    const ch = max(known?.ch ?? 0n, oc.tc);
    const r = amount === undefined ? balS - ch : BigInt(amount);
    const w = oc.seenAtMs !== undefined ? oc.w : 0n;
    const ceiling = refundCeiling(balS, ch, w, this.policy.protections.capPendingWithdrawRefund !== false);
    const detail = { r, ceiling, balS, ch, w };
    if (this.recovering) return this.reject(id, r, "refund", "recovering", detail);
    if (!rec) return this.reject(id, r, "refund", "refund-unknown-channel", detail);
    if (this.recovery.refund(id)) return this.reject(id, r, "refund", "refund-pending", detail);
    if (r <= 0n || r > ceiling) return this.reject(id, r, "refund", "refund-exceeds", detail);
    const nonce = String(rec.refundNonce ?? 0);
    await this.recovery.setRefund(id, { id: id as Hex, config: rec.channelConfig, nonce, amount: r.toString() });
    this.recordQueue();
    this.refundSigning.set(id, pp);
    this.log({ event: "gate", ok: true, mode: "refund", channelId: id, b: r, payload: "refund", nonce, ...detail, h: this.watch.lastBlock });
    return undefined;
  }

  // Bỏ mục khỏi sổ refund khi refundNonce tại h đã vượt nonce đã ký: chữ ký đó không còn dùng được, và nếu đã vào khối
  // thì bal(h) đã giảm theo nó. Kiểm theo nonce, không theo sự kiện, vì refund bị chặn về 0 không phát Refunded.
  async reconcileRefunds() {
    if (!this.recovery) return;
    for (const r of this.recovery.refunds) {
      const h = this.watch.lastBlock;
      let onChain: bigint;
      try { onChain = await this.watch.refundNonce(r.id, h); }
      catch (e) { this.log({ event: "refund-check-error", channelId: r.id, error: String((e as Error).message ?? e) }); continue; }
      if (onChain <= BigInt(r.nonce)) continue;
      await this.serialize(async () => {
        if (this.recovery!.refund(r.id)?.nonce !== r.nonce) return;
        await this.recovery!.setRefund(r.id, undefined);
        this.recordQueue();
        this.log({ event: "refund-settled", channelId: r.id, nonce: r.nonce, onChainNonce: onChain, amount: r.amount, h });
      });
    }
  }

  // ---------- worker (CM-2) ----------
  async start() {
    await this.loadCache();
    if (this.policy.protections) {
      // Giữ chỗ không có hạn theo thời gian, nên giữ chỗ do tiến trình trước để lại (crash giữa request) phải được dọn
      // khi khởi động: request đó đã chết cùng tiến trình, và giữ chỗ còn lại sẽ khóa kênh mãi.
      for (const c of [...this.cache.values()]) {
        if (!c.pendingRequest) continue;
        await this.storage.updateChannel(c.channelId, cur => (cur?.pendingRequest ? { ...cur, pendingRequest: undefined } : cur));
        this.log({ event: "stale-pending-cleared", channelId: c.channelId.toLowerCase(), pendingId: c.pendingRequest.pendingId });
      }
    }
    if (this.policy.protections && this.recovery) {
      const pending = this.recovery.claims;
      if (this.policy.protections.quietRecovery === false) {
        // CM-noR (B-SR12 bản v1): đồng bộ ch ← max(ch_kho, tc) một lần theo h lúc khởi động, không đợi claim đang bay.
        for (const id of this.cache.keys()) this.syncedTc.set(id, this.watch.get(id).tc);
        this.log({ event: "recovery-sync", mode: "v1", h: this.watch.lastBlock, pendingClaims: pending.map(([id]) => id) });
        // Ablation chỉ bỏ khoảng tĩnh lặng. Server vẫn theo dõi claim của chính mình ("Đọc cũ", 09 mục 1.4), nên các
        // claim trong sổ vẫn được đối soát ở nền, chỉ để ghi kết cục (và đo G4), không chặn phục vụ.
        if (pending.length) this.restoring = this.resolvePending(pending).then(() => undefined, e => this.log({ event: "recovery-error", error: String((e as Error).message ?? e) }));
      } else if (pending.length) {
        this.recovering = true;
        this.restoring = this.quiesce(pending);
      }
      this.watch.onEvent(e => { if (e.kind === "Refunded") void this.reconcileRefunds(); });
      this.timers.push(setInterval(() => { if (this.recovery!.refunds.length) void this.reconcileRefunds(); }, REFUND_CHECK_MS));
    }
    this.stopped = false;
    const w = this.policy.worker;
    if (this.policy.protections) {
      this.log({ event: "queue-monitor-start", atMs: Date.now() });
      this.lastQueueState = undefined;
      this.recordQueue();
      this.watch.onEvent(() => this.recordQueue());
    }
    this.timers.push(setInterval(() => { this.wantPeriodic = true; void this.tick("period"); }, w.periodSec * 1000));
    if (w.eagerUrgent) this.timers.push(setInterval(() => void this.tick("eager"), 250));
    if (w.triggerOnWithdrawal) this.watch.onEvent(e => { if (e.kind === "WithdrawInitiated") { this.wantPeriodic = true; void this.tick("withdrawal"); } });
    this.watch.onEvent(e => { if (e.kind === "WithdrawInitiated" && w.eagerUrgent) void this.tick("withdrawal-eager"); });
    this.log({ event: "engine-start", policy: this.policy, nMax: nMax(this.policy.queue) });
  }

  // (R), B-SR12 bản v2: sau khôi phục, không phục vụ và không refund cho tới khi mọi claim gửi trước lúc khôi phục đã
  // chốt (09 mục 2). Server biết tập claim đó nhờ sổ claim ghi bền trước khi gửi (giả định "Lùi kho", 09 mục 1.4).
  // Với mỗi claim: tìm giao dịch qua dấu vết của relay theo claimId; có giao dịch thì đợi h bao phủ receipt, không đặt
  // hạn; không có dấu vết thì đợi tới cận của G4 (traceDeadline). Sau đó baseline max(ch, tc) đã gồm mọi claim đó.
  private async quiesce(pending: [string, PendingClaim][]) {
    const t0 = Date.now();
    this.log({ event: "recovery-start", h: this.watch.lastBlock, pendingClaims: pending.map(([id]) => id) });
    try {
      if (!(await this.resolvePending(pending))) return;
      this.recovering = false;
      this.log({ event: "recovery-end", ms: Date.now() - t0, h: this.watch.lastBlock });
    } catch (e) {
      // Không rời khoảng tĩnh lặng khi chưa đối soát được (B-SR5): server tiếp tục từ chối request.
      this.log({ event: "recovery-error", error: String((e as Error).message ?? e) });
    }
  }

  // Đối soát lần lượt các claim trong sổ; trả false nếu engine đã dừng giữa chừng.
  private async resolvePending(pending: [string, PendingClaim][]): Promise<boolean> {
    for (const [claimId, claim] of pending) {
      const { obs: _obs, ...outcome } = await this.resolveClaim(claimId, claim);
      if (this.stopped) return false;
      await this.recovery!.setClaim(claimId, undefined);
      this.log({ event: "recovery-claim", claimId, ...outcome, h: this.watch.lastBlock });
    }
    return true;
  }

  private traceDeadline(claim: PendingClaim) {
    return claim.sentAtMs + (RECOVERY_WAIT_OVERRIDE_MS ?? this.policy.queue.L * 1000 + RELAY_TRACE_MARGIN_MS);
  }

  private async resolveClaim(claimId: string, claim: PendingClaim): Promise<{ status: string; tx?: Hex; block?: bigint;
    obs?: { block: bigint; blockTs: number; status: "success" | "reverted" } }> {
    const bound = this.traceDeadline(claim);
    for (;;) {
      const sent = claim.tx ?? await this.recovery!.fromRelay(claimId);
      if (sent === "not-sent") return { status: "not-sent" };
      if (sent) {
        // Quá cận của G4 mà giao dịch chưa vào khối là ngoài giả định; vẫn đợi, chỉ ghi lại để verdict thấy.
        const late = setTimeout(() => this.log({ event: "recovery-claim-late", claimId, tx: sent, boundMs: bound }), Math.max(0, bound - Date.now()));
        try {
          const o = await this.watch.observeClaim(sent);
          return o ? { status: o.status, tx: sent, block: o.block, obs: o } : { status: "stopped", tx: sent };
        } finally { clearTimeout(late); }
      }
      if (this.stopped || Date.now() >= bound) return { status: "no-trace" };
      await sleep(1000);
    }
  }

  // Xong khoảng tĩnh lặng (hoặc không có): dùng cho test và harness.
  recovered(): Promise<void> { return this.restoring ?? Promise.resolve(); }

  get quiet() { return this.recovering; }

  stop() {
    this.stopped = true;
    for (const timer of this.timers) clearInterval(timer);
  }

  // Một lượt: gửi tuần tự cho tới khi hết việc (chu kỳ) hoặc khi không còn hàng gấp (lượt gửi ngay).
  async tick(reason: string) {
    if (this.stopped || this.busy) return;
    this.busy = true;
    try {
      const periodic = this.wantPeriodic;
      this.wantPeriodic = false;
      const skip = new Set<string>();
      for (let guard = 0; !this.stopped && guard < 200; guard++) {
        // Chọn lô và đánh dấu hàng "đang bay" trong cùng hàng chờ tuần tự với các quyết định nhận (giả định "Nhận
        // nguyên tử toàn cục" phải phủ cả bước gửi của worker; lượt rà 3, PR3-01): từ lúc này mọi quyết định nhận
        // thấy β = 1 và đích đang bay, kể cả khi lô còn đang được mô phỏng và ký.
        const sel = await this.serialize(() => {
          const retry = this.policy.worker.retryUrgentAfterFailure === true;
          const all = this.snapshot().filter(c => !skippedAfterFailure(c, skip, retry));
          const sMarkMs = Date.now();
          const picked = selectBatch(all, sMarkMs / 1000, this.policy.queue, this.policy.worker);
          if (!picked.length) return undefined;
          const urgent = picked.some(r => r.urgent);
          if (!periodic && !(this.policy.worker.eagerUrgent && urgent)) return undefined;
          for (const r of picked) this.inflight.set(r.id, r.target);
          this.markS = sMarkMs / 1000;
          const claimId = randomUUID();
          this.log({ event: "claim-mark", claimId, sMarkMs, h: this.watch.lastBlock, reason, rows: picked });
          this.recordQueue(sMarkMs);
          return { all, picked, claimId };
        });
        if (!sel) break;
        const all = sel.all;
        let rows = sel.picked;
        if (this.policy.worker.preSim) {
          const ok: Row[] = [];
          for (const r of rows) {
            if ((await this.simulateRow(r)).ok) ok.push(r);
            else {
              await this.serialize(() => { this.inflight.delete(r.id); this.recordQueue(); });
              skip.add(r.id); this.stats.rowsDropped++; this.log({ event: "presim-drop", claimId: sel.claimId, channelId: r.id, target: r.target });
            }
          }
          rows = ok;
          if (!rows.length) {
            this.log({ event: "claim-not-submitted", claimId: sel.claimId, reason: "presim" });
            continue;
          }
        }
        const res = await this.submit(rows, reason, all, sel.claimId);
        if (this.stopped) break;
        if (!res.success) {
          for (const r of rows) skip.add(r.id);
          if (this.policy.worker.quarantineKq) await this.attribute(rows, res);
          if (this.policy.worker.onFailure === "stop") break;
        }
      }
    } catch (e) {
      this.log({ event: "worker-error", error: String((e as Error).message ?? e) });
    } finally {
      this.busy = false;
    }
  }

  private buildClaims(rows: Row[]): Claim[] {
    return rows.map(r => {
      const rec = this.cache.get(r.id)!;
      return {
        voucher: { channel: rec.channelConfig, maxClaimableAmount: rec.signedMaxClaimable },
        signature: rec.signature, totalClaimed: r.target.toString(),
      };
    });
  }

  private async sign(claims: Claim[]): Promise<Hex> {
    return this.ra.signTypedData({
      domain: { ...BATCH_SETTLEMENT_DOMAIN, chainId: CHAIN_ID, verifyingContract: getAddress(BATCH_SETTLEMENT_ADDRESS) },
      types: claimBatchTypes, primaryType: "ClaimBatch",
      message: {
        claims: claims.map(c => ({
          channelId: computeChannelId(c.voucher.channel, NETWORK) as Hex,
          maxClaimableAmount: BigInt(c.voucher.maxClaimableAmount), totalClaimed: BigInt(c.totalClaimed),
        })),
      },
    });
  }

  private requirements(): PaymentRequirements {
    return { scheme: "batch-settlement", network: NETWORK, asset: USDC, amount: "0", payTo: this.merchant, maxTimeoutSeconds: 0, extra: {} } as PaymentRequirements;
  }

  private async submit(rows: Row[], reason: string, all: Chan[], claimId: string) {
    const claims = this.buildClaims(rows);
    let sig: Hex;
    try {
      sig = await this.sign(claims);
    } catch (e) {
      await this.serialize(() => { for (const r of rows) this.inflight.delete(r.id); this.recordQueue(); });
      this.log({ event: "claim-not-submitted", claimId, reason: "sign", error: String(e) });
      throw e;
    }
    const t0 = Date.now();
    this.stats.submitted++;
    const view = rows.map(r => {
      const c = all.find(x => x.id === r.id)!;
      return { id: r.id, target: r.target, urgent: r.urgent, cls: r.cls, ch: c.chc, tc: c.tc, bal: c.bal, w: c.w, d: c.d, key: key(c, this.policy.queue.keyMode) === INF ? null : c.d };
    });
    // (R): ghi bền claim vào sổ khôi phục trước khi nó rời engine; nếu tiến trình chết trước khi có kết cục, lần khởi
    // động sau đợi claim này chốt rồi mới phục vụ lại.
    const sentAtMs = Date.now();
    if (this.recovery) await this.recovery.setClaim(claimId, { sentAtMs });
    this.log({ event: "submit", claimId, reason, t0, rows: view, inflightBefore: this.inflight.size });
    let res: { success: boolean; transaction?: string; errorReason?: string; errorMessage?: string; block?: bigint };
    try {
      res = await this.facilitator.settle(
        { x402Version: 2, accepted: this.requirements(), payload: { type: "claim", claims, claimAuthorizerSignature: sig },
          extensions: { x402guard: { claimId } } },
        this.requirements(),
      );
    } catch (e) {
      res = { success: false, errorReason: "facilitator_error", errorMessage: String((e as Error).message ?? e) };
    }
    let tx = res.transaction;
    let observed = tx && isHash(tx) ? await this.watch.observeClaim(tx) : undefined;
    // Lỗi gọi relay không cho biết claim đã được phát hay chưa. Với cấu hình có protections, đích đang bay f được giữ
    // tới khi biết kết cục ("Đọc cũ", 09 mục 1.4: f chỉ xóa khi giao dịch vào khối ở khối ≤ h); worker vẫn bận như
    // khi có giao dịch đang bay.
    if (!observed && !tx && res.errorReason === "facilitator_error" && this.recovery && !this.stopped) {
      const outcome = await this.resolveClaim(claimId, { sentAtMs });
      this.log({ event: "claim-unknown-resolved", claimId, status: outcome.status, tx: outcome.tx ?? null, block: outcome.block ?? null });
      if (outcome.tx && outcome.obs) { tx = outcome.tx; observed = outcome.obs; res = { ...res, transaction: outcome.tx }; }
    }
    if (this.stopped) return res;
    const tc = await this.serialize(() => {
      const observedTc = new Map<string, bigint>();
      for (const r of rows) {
        if (observed) {
          const value = this.watch.get(r.id).tc;
          this.tcLocal.set(r.id, value);
          observedTc.set(r.id, value);
        }
        this.inflight.delete(r.id);
      }
      if (observed) this.log({ event: "claim-observed", claimId, tx, oMs: Date.now(), h: this.watch.lastBlock,
        block: observed.block, blockTs: observed.blockTs, status: observed.status, tc: Object.fromEntries(observedTc) });
      this.recordQueue();
      return observedTc;
    });
    if (observed) res = { ...res, success: observed.status === "success", block: observed.block };
    // Có kết cục (receipt đã thấy ở h, relay trả lời không có giao dịch, hoặc lỗi gọi relay đã được đối soát ở trên):
    // bỏ khỏi sổ khôi phục.
    if (this.recovery) await this.recovery.setClaim(claimId, undefined);
    if (res.success) {
      this.stats.succeeded++;
      for (const [id, value] of tc) {
        await this.storage.updateChannel(id, cur => (!cur || BigInt(cur.totalClaimed) >= value ? cur : { ...cur, totalClaimed: value.toString() }));
      }
    } else if (String(res.errorReason ?? "").includes("simulation")) this.stats.failedSim++;
    else this.stats.failedTx++;
    this.log({ event: "result", claimId, reason, t0, ms: Date.now() - t0, success: res.success, tx: tx || null, errorReason: res.errorReason ?? null,
      errorMessage: res.errorMessage ? String(res.errorMessage).slice(0, 300) : null, rows: rows.map(r => r.id) });
    return res;
  }

  // Mô phỏng một hàng trong ngữ cảnh thực thi: eth_call từ ví relay, có gasPrice (khác mô phỏng của facilitator SDK
  // vốn không có trường phí, results/manual/2026-10-29-ethcall-probe).
  private async simulateRow(r: Row, at: { blockNumber?: bigint; blockTag?: "pending" } = {}): Promise<{ ok: true } | { ok: false; kind: RowError }> {
    const claims = this.buildClaims([r]);
    const sig = await this.sign(claims);
    const data = encodeFunctionData({ abi: claimAbi, functionName: "claimWithSignature", args: [claims.map(c => ({
      voucher: { channel: { ...c.voucher.channel, withdrawDelay: Number(c.voucher.channel.withdrawDelay) } as never, maxClaimableAmount: BigInt(c.voucher.maxClaimableAmount) },
      signature: c.signature as Hex, totalClaimed: BigInt(c.totalClaimed),
    })), sig] });
    try {
      const block = await this.watch.client.getBlock();
      const gasPrice = (block.baseFeePerGas ?? 1_000_000_000n) * 2n + 1n;
      await this.watch.client.call({ account: this.relayer, to: BATCH_SETTLEMENT_ADDRESS as Hex, data, gasPrice, ...at } as never);
      return { ok: true };
    } catch (e) {
      const rec = this.cache.get(r.id);
      return { ok: false, kind: rowErrorKind(claimRowError(e), rec ? rec.channelConfig.receiverAuthorizer : undefined, this.ra.address) };
    }
  }

  // Quy lỗi sau thất bại (B-SR17): mô phỏng lại từng hàng trong ngữ cảnh thực thi; chỉ hàng thất bại khi đứng riêng
  // bị tính. Không hàng nào thất bại: lỗi toàn lô hoặc không rõ, không quy cho ai. Với CM (protections), chỉ lỗi chữ ký
  // tính vào ngưỡng cách ly; lỗi số dư của hàng PA ≠ 0 là lỗi trạng thái của server (đối soát theo (R)), lỗi RPC không
  // quy cho kênh. CM-noA và các baseline tính mọi lỗi, như bản v1 (PH-04).
  // Mô phỏng ở "latest" thấy khối n, còn giao dịch vào khối n + 1 trở đi: một validator phụ thuộc số khối hay thời gian qua
  // được mô phỏng đó rồi trượt khi thực thi. Vì vậy CM quy lỗi ở khối đã thực thi, hoặc "pending" khi giao dịch không được
  // phát (bước ước lượng gas của facilitator đã trượt).
  private async attribute(rows: Row[], res: { errorReason?: string; block?: bigint }) {
    const failed: { id: string; kind: RowError }[] = [];
    const at = this.policy.worker.attribution !== "execution" ? {} : res.block !== undefined ? { blockNumber: res.block } : { blockTag: "pending" as const };
    for (const r of rows) {
      const s = await this.simulateRow(r, at);
      if (!s.ok) failed.push({ id: r.id, kind: s.kind });
    }
    const counted = countedRowFailures(failed, signatureOnlyFor(this.policy));
    for (const id of counted) {
      const n = (this.rowFail.get(id) ?? 0) + 1;
      this.rowFail.set(id, n);
      if (n >= (this.policy.worker.quarantineKq ?? Infinity) && !this.quar.has(id)) {
        this.quar.add(id); this.stats.quarantined++;
        this.recordQueue();
        this.log({ event: "quarantine", channelId: id, rowFail: n });
      }
    }
    this.log({ event: "attribute", errorReason: res.errorReason ?? null, at, rows: rows.map(r => r.id), failed, counted,
      scope: failed.length ? "row" : "batch-or-unknown" });
  }
}

// Hợp đồng ném InvalidSignature cả khi chữ ký RA của lô sai. Nếu receiverAuthorizer của kênh không phải khóa engine
// dùng để ký, lỗi chữ ký là lỗi cấu hình của server, không phải lỗi của kênh (02 mục 4.6, lỗi toàn lô), nên không
// được tính vào k_q.
export function rowErrorKind(kind: RowError, channelReceiverAuthorizer: string | undefined, signer: string): RowError {
  if (kind === "signature" && channelReceiverAuthorizer && getAddress(channelReceiverAuthorizer) !== getAddress(signer)) return "config";
  return kind;
}

// (A): cấu hình có protections chỉ tính lỗi chữ ký, trừ CM-noA; baseline tính mọi lỗi hàng.
export function signatureOnlyFor(p: EnginePolicy): boolean {
  return p.protections ? p.protections.signatureOnly !== false : false;
}

// Hàng nào được tính vào ngưỡng cách ly k_q (B-SR17). signatureOnly: chỉ lỗi chữ ký.
export function countedRowFailures(failed: { id: string; kind: RowError }[], signatureOnly: boolean): string[] {
  return failed.filter(f => !signatureOnly || f.kind === "signature").map(f => f.id);
}
