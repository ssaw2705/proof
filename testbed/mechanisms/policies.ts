// Các cấu hình được thử (03 mục 8, protocol v2 ở 04 mục 14). Mỗi cấu hình là một EnginePolicy; B1 và B3a dùng
// ChannelManager của SDK nguyên bản (testbed/merchant/configs/B1.ts, B3a.ts) và không đi qua file này.
// Tham số môi trường (giây): XG_LMAX, XG_M (60), XG_D (900), XG_TAU, XG_B, XG_PERIOD (60), XG_KQ (2), XG_CAP, XG_GAMMA
// (đơn vị token nhỏ nhất). Giá trị mặc định của campaign ghi ở 04 mục 14; harness luôn đặt đủ các biến này.
import type { EnginePolicy, WorkerPolicy } from "./engine.js";
import type { AdmitRules, QueueParams } from "./queue.js";

// Cận phản ứng Δ của worker (09 Bổ đề 5-Δ), giây. Nhịp của worker là 250 ms (engine.ts).
export const DELTA_S = 1;

const num = (k: string, d: number) => (process.env[k] ? Number(process.env[k]) : d);
const big = (k: string, d: bigint) => (process.env[k] ? BigInt(process.env[k]!) : d);

export function params() {
  const L = num("XG_LMAX", 10), m = num("XG_M", 60), D = num("XG_D", 900), tau = num("XG_TAU", 5);
  const B = num("XG_B", 25), period = num("XG_PERIOD", 60), kq = num("XG_KQ", 2);
  const cap = big("XG_CAP", 20_000n), gamma = big("XG_GAMMA", 60_000n);
  return { L, m, D, tau, B, period, kq, cap, gamma };
}

export function policy(name: string): EnginePolicy {
  const p = params();
  const q = (keyMode: QueueParams["keyMode"]): QueueParams => ({ L: p.L, delta: name.startsWith("CM") && name !== "CM-noDelta" ? DELTA_S : 0,
    m: p.m, B: p.B, D: p.D, tauObs: p.tau, rX: 0, keyMode });
  // B2/B5: ngưỡng hằng của issue #2901, phủ độ trễ claim, nhịp lô và biên: margin = m + Δ_cl + 2·L_max.
  const marginGate: AdmitRules = { amountMode: false, timeRule: "margin", margin: p.m + p.period + 2 * p.L, counter: false,
    xMode: "NONE", cap: 0n, gammaX: 0n };
  const cmGate: AdmitRules = { amountMode: true, timeRule: "dbf", counter: true, xMode: "CAP", cap: p.cap, gammaX: p.gamma };
  const base: WorkerPolicy = { keyMode: "id", targetRule: "ch", xPlacement: "shared", B: p.B, periodSec: p.period,
    eagerUrgent: false, triggerOnWithdrawal: false, onFailure: "continue", preSim: false };
  const cmWorker: WorkerPolicy = { ...base, keyMode: "exposed", targetRule: "durable", xPlacement: "xlow", eagerUrgent: true,
    preSim: true, quarantineKq: p.kq, attribution: "execution", retryUrgentAfterFailure: true };
  const table: Record<string, EnginePolicy> = {
    // B1 + claim ngay khi thấy lệnh rút, kênh đang rút lên trước theo hạn (issue #3464 mục 1, PR #4211, PR #3726)
    // + ngưỡng nhận hằng sau lệnh rút (issue #2901). Giữ hành vi dừng chu kỳ ở lô lỗi đầu tiên của SDK.
    B2: { name: "B2", gate: marginGate, queue: q("edf-all"),
      worker: { ...base, keyMode: "edf-all", triggerOnWithdrawal: true, onFailure: "stop" } },
    // B1 với một hàng mỗi giao dịch và tiếp tục kênh khác sau lỗi.
    B3b: { name: "B3b", queue: q("id"), worker: { ...base, B: 1 } },
    // B1 + mô phỏng từng hàng trước khi gộp, bỏ hàng lỗi (kiểu TAP).
    B4: { name: "B4", queue: q("id"), worker: { ...base, preSim: true } },
    // B4 + cách ly kênh sau k_q lần thất bại quy được cho nó (kiểu ERC-4337).
    B4q: { name: "B4q", queue: q("id"), worker: { ...base, preSim: true, quarantineKq: p.kq } },
    // B4q với quy lỗi theo lần thực thi như CM: tách phần khác nhau do ngữ cảnh mô phỏng khỏi phần khác nhau do rule.
    "B4q-ctx": { name: "B4q-ctx", queue: q("id"), worker: { ...base, preSim: true, quarantineKq: p.kq, attribution: "execution" } },
    // B2 + B4q, đích chặn ở số dư trên chuỗi như PR #3726: đối chứng mạnh nhất từ các biện pháp công khai.
    B5: { name: "B5", gate: marginGate, queue: q("edf-all"),
      worker: { ...base, keyMode: "edf-all", targetRule: "cap-bal", triggerOnWithdrawal: true, preSim: true, quarantineKq: p.kq } },
    // CM = CM-E3 (lô chung, XLOW, quy lỗi và cách ly) và CM-E2 (một hàng lớp X mỗi giao dịch).
    CM: { name: "CM", gate: cmGate, queue: q("exposed"), worker: cmWorker },
    "CM-E2": { name: "CM-E2", gate: cmGate, queue: q("exposed"), worker: { ...cmWorker, xPlacement: "singleton" } },
    // Ablation theo rule (Q1): tắt đúng một phần.
    "CM-per": { name: "CM-per", gate: { ...cmGate, timeRule: "per" }, queue: q("exposed"), worker: cmWorker },
    "CM-edf": { name: "CM-edf", gate: cmGate, queue: q("edf-all"), worker: { ...cmWorker, keyMode: "edf-all" } },
    "CM-nocnt": { name: "CM-nocnt", gate: { ...cmGate, counter: false }, queue: q("exposed"), worker: cmWorker },
    "CM-nosr16": { name: "CM-nosr16", gate: cmGate, queue: q("exposed"), worker: { ...cmWorker, targetRule: "cap-bal" } },
    "CM-noamt": { name: "CM-noamt", gate: { ...cmGate, amountMode: false }, queue: q("exposed"), worker: cmWorker },
    "CM-noE": { name: "CM-noE", gate: cmGate, queue: q("exposed"), worker: cmWorker, protections: { durableBeforeResponse: false } },
    // (K) tắt: phí của request nạp được ghi ngay khi SDK có receipt của giao dịch nạp, không đợi lát cắt h thấy khoản nạp.
    "CM-noK": { name: "CM-noK", gate: cmGate, queue: q("exposed"), worker: cmWorker, protections: { confirmedDeposits: false } },
    // (V) tắt: không hạn mức cho lớp X.
    "CM-noV": { name: "CM-noV", gate: { ...cmGate, xMode: "NONE" }, queue: q("exposed"), worker: cmWorker },
    "CM-noA": { name: "CM-noA", gate: cmGate, queue: q("exposed"), worker: cmWorker, protections: { signatureOnly: false } },
    "CM-noSprime": { name: "CM-noSprime", gate: cmGate, queue: q("exposed"), worker: cmWorker, protections: { capPendingWithdrawRefund: false } },
    "CM-noR": { name: "CM-noR", gate: cmGate, queue: q("exposed"), worker: cmWorker, protections: { quietRecovery: false } },
    // (T) không ràng buộc lúc ghi: voucher chỉ được kiểm ở cổng, như engine của campaign v3; khe vẫn là L + Δ. Phí của
    // request nạp vẫn được kiểm lúc ghi (phần đó thuộc (K)).
    "CM-noBind": { name: "CM-noBind", gate: { ...cmGate, dbfReservations: true }, queue: q("exposed"), worker: cmWorker, protections: { bindCommit: false } },
    // Khe bằng L thay vì L + Δ trong DBF và (N); vẫn kiểm lúc ghi.
    "CM-noDelta": { name: "CM-noDelta", gate: cmGate, queue: q("exposed"), worker: cmWorker },
    // Campaign v5 (review vòng 2). R1: chỉ amount mode; phí lộ trên kênh đang rút bị từ chối, giữ (N), (W), (E), (K), (S),
    // (R), (V), (A). R2: DBF với λ̂ = s + L cho giao dịch đang bay (Corollary tight). R4: worker của engine đóng băng v4,
    // bỏ qua cả hàng gấp của lô thất bại tới hết lượt gửi (đối chứng cho bản sửa trong cmWorker).
    "CM-amt": { name: "CM-amt", gate: { ...cmGate, timeRule: "none", rejectAfterWithdrawal: true }, queue: q("exposed"), worker: cmWorker },
    "CM-lambda": { name: "CM-lambda", gate: { ...cmGate, lambda: true }, queue: q("exposed"), worker: cmWorker },
    "CM-skipAll": { name: "CM-skipAll", gate: cmGate, queue: q("exposed"), worker: { ...cmWorker, retryUrgentAfterFailure: false } },
  };
  // Q4: phép kiểm từng kênh có biên μ (giây), "CM-perM<μ>".
  const mm = /^CM-perM(\d+)$/.exec(name);
  if (mm) {
    const mu = Number(mm[1]);
    return { name, gate: { ...cmGate, timeRule: "per", extraMargin: mu }, queue: q("exposed"), worker: cmWorker, protections: {}, reactionBoundS: DELTA_S };
  }
  const r = table[name];
  if (!r) throw new Error(`XG_POLICY không có: ${name}`);
  return name.startsWith("CM") ? { ...r, protections: r.protections ?? {}, reactionBoundS: DELTA_S } : r;
}

// Mã phiên bản bộ rule mà CM cài (docs/research/09_proofs.md mục 2, 02 B-SR1–17, với (S′) sửa theo PR2-01 và (R) bản
// v2). Harness ghi mã này vào manifest của mỗi lượt; đổi rule thì đổi mã.
export const RULE_SET_VERSION = "B-SR-v3-20261128";

// Các mệnh đề của bộ rule bị tắt so với CM (rỗng với CM, CM-E2). Baseline không có protections: trả null.
export function ablationsOf(p: EnginePolicy): string[] | null {
  if (!p.protections) return null;
  const off: string[] = [];
  const g = p.gate;
  if (!g) off.push("gate");
  else {
    if (!g.amountMode) off.push("T-amount");
    if (g.timeRule !== "dbf") off.push(`T-time:${g.timeRule}${g.extraMargin ? `+${g.extraMargin}` : ""}`);
    if (!g.counter) off.push("N");
    if (g.xMode !== "CAP") off.push(`V:${g.xMode}`);
    if (g.lambda) off.push("T-lambda");
  }
  if (p.protections.bindCommit === false) off.push("T-bind");
  if ((p.queue.delta ?? 0) !== DELTA_S) off.push("Delta");
  if (p.worker.keyMode !== "exposed") off.push(`W-key:${p.worker.keyMode}`);
  if (p.worker.targetRule !== "durable") off.push(`W-target:${p.worker.targetRule}`);
  if (p.worker.retryUrgentAfterFailure !== true) off.push("W-skipAll");
  if (p.protections.durableBeforeResponse === false) off.push("E");
  if (p.protections.confirmedDeposits === false) off.push("K");
  if (p.protections.signatureOnly === false) off.push("A");
  if (p.protections.capPendingWithdrawRefund === false) off.push("S'");
  if (p.protections.quietRecovery === false) off.push("R");
  return off;
}
