// Phần thuần của cơ chế (không I/O, không import SDK): hàng đợi claim dùng chung, khóa ưu tiên, các phép kiểm nhận
// và cách chọn lô/đích claim. Đây là nơi duy nhất cài các công thức; worker, cổng nhận và baseline đều gọi vào đây.
//
// Ánh xạ tới lý thuyết (docs/research/09_proofs.md; models/ClaimQueue.tla dùng cùng tên):
//   pending          09 §1.3, Pending(c)   ch > max(tc, f)
//   exposed/unsafe   09 §1.2, Exposed/Unsafe
//   key              rule (W): (d, id) chỉ cho kênh lớp F chưa an toàn mà lệnh rút đã được thấy  (keyMode "exposed")
//                    biến thể EDF thường: mọi kênh đang rút đã thấy                              (keyMode "edf-all")
//                    thứ tự SDK: chỉ theo channelId                                              (keyMode "id")
//   perChannelOK     điều 1 của DBF = phép kiểm từng kênh của bản v1 (PerOK)
//   dbfOK            điều 1 và điều 2 của DBF (DbfOK)
//   marginOK         ngưỡng hằng của x402 issue #2901: không nhận khi now ≥ d − margin
//   nMax             bộ đếm (N), ρ = 1: B·⌊(D − τ_obs − m − L − r_X·L)/L⌋
//   target           rule (W) / B-SR16: min(ch, bal), hạ về min(ch, bal − w) khi lệnh rút đã thấy và s + L > d − m
//   selectBatch      worker lấy tối đa B kênh có khóa nhỏ nhất; XLOW: lô có hàng gấp không chứa hàng lớp X
// Thời gian tính bằng giây trên đồng hồ server đồng bộ với timestamp khối; số tiền là bigint theo đơn vị nhỏ nhất của token.

export const INF = Number.POSITIVE_INFINITY;

export type EvidenceClass = "F" | "X";

export type Chan = {
  id: string;            // channelId, chữ thường; thứ tự hòa của khóa (cùng thứ tự liệt kê của kho SDK)
  cls: EvidenceClass;    // F: PA ≠ 0; X: PA = 0
  ch: bigint;            // mức đã tính hiệu dụng cho cổng nhận: max(đã ghi, đã giữ chỗ qua cổng)
  chc: bigint;           // mức đã ghi bền trong kho (worker chỉ claim tới đây)
  tc: bigint;            // totalClaimed đã chốt
  bal: bigint;           // số dư theo sổ server (bal_s = bal − refund đã ký mà chưa vào khối)
  w: bigint;             // lệnh rút đang chờ (0: không có)
  d?: number;            // hạn = t_w + D, có khi w > 0
  seen: boolean;         // server đã thấy lệnh rút
  fl: bigint;            // đích của hàng trong giao dịch đang bay (0: không có)
  quarantined: boolean;
};

export type KeyMode = "exposed" | "edf-all" | "id";

export type QueueParams = {
  L: number;             // L_max khai báo, cận trên của L_eff
  delta?: number;        // Cận phản ứng theo giây của 09 Bổ đề 5-Δ (0 cho worker tức thời trong mô hình).
  m: number;
  B: number;
  D: number;             // withdrawDelay (hoặc D_min, 09 Hệ quả 5.4)
  tauObs: number;
  rX: number;            // ngân sách khe lớp X (0 với XLOW)
  keyMode: KeyMode;
};

const max = (a: bigint, b: bigint) => (a > b ? a : b);
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const ceilDiv = (a: number, b: number) => Math.ceil(a / b);

export const pending = (c: Chan) => c.ch > max(c.tc, c.fl);
export const pendingCommitted = (c: Chan) => c.chc > max(c.tc, c.fl);
export const exposed = (c: Chan) => c.w > 0n && c.ch > c.bal - c.w;
export const unsafe = (c: Chan) => c.seen && pending(c) && exposed(c);
export const uFin = (c: Chan) => c.ch > c.tc;

export function key(c: Chan, mode: KeyMode): number {
  if (mode === "id") return INF;
  if (c.d === undefined || !c.seen || c.w === 0n) return INF;
  if (mode === "exposed") return c.cls === "F" && unsafe(c) ? c.d : INF;
  return c.d; // edf-all: mọi kênh đang rút đã thấy, kể cả lớp X và kênh đã an toàn
}

export const before = (x: Chan, y: Chan, mode: KeyMode) => {
  const kx = key(x, mode), ky = key(y, mode);
  return kx < ky || (kx === ky && x.id < y.id);
};

// n của (N): số kênh có U_fin > 0, đúng như 09 mục 2 định nghĩa, kể cả kênh đã cách ly (bảo thủ: kênh cách ly không
// chiếm chỗ của worker, nhưng vẫn được đếm).
export const nDep = (all: Chan[]) => all.filter(c => uFin(c)).length;

export function nMax(p: QueueParams): number {
  const slot = p.L + (p.delta ?? 0);
  const s = p.D - p.tauObs - p.m - slot - p.rX * slot;
  return s <= 0 ? 0 : p.B * Math.floor(s / slot);
}

const busy = (all: Chan[]) => (all.some(c => c.fl > 0n) ? 1 : 0);

// Tập kênh đứng trước một hàng có khóa k của kênh c (gồm c): AheadAt của mô hình.
function aheadAt(all: Chan[], k: number, c: Chan, mode: KeyMode): number {
  let n = 1;
  for (const x of all) {
    if (x.id === c.id || x.quarantined || !uFin(x)) continue;
    const kx = key(x, mode);
    if (kx < k || (kx === k && x.id < c.id)) n++;
  }
  return n;
}

// |Ahead(y) ∪ {c}|: các kênh đứng trước y theo khóa hiện tại, cộng y, cộng c.
function aheadWith(all: Chan[], y: Chan, c: Chan, mode: KeyMode): number {
  const s = new Set<string>([y.id, c.id]);
  for (const x of all) if (!x.quarantined && uFin(x) && before(x, y, mode)) s.add(x.id);
  return s.size;
}

export type TimeCheck = { ok: boolean; worst?: { y: string; lhs: number; d: number } };

// Điểm bắt đầu của vế trái. Mặc định (Eq. dbf1, dbf2): now + slot·β. Với markS (test chặt hơn, Corollary tight của bài,
// R2 vòng 2): giao dịch đang bay, đánh dấu lúc markS, có kết quả trước markS + L theo (A4), nên dùng λ̂ = markS + L. Nếu
// now đã vượt markS + L (cận L bị vi phạm), quay về dạng mặc định cho bảo thủ.
function start(all: Chan[], now: number, p: QueueParams, markS?: number): number {
  const slot = p.L + (p.delta ?? 0);
  if (!busy(all)) return now;
  if (markS !== undefined && now <= markS + p.L) return markS + p.L;
  return now + slot;
}

// Điều 1 (phép kiểm từng kênh): hàng kế tiếp của c, với khóa d(c), chốt trước d(c) − m.
export function perChannelOK(all: Chan[], c: Chan, now: number, p: QueueParams, markS?: number): TimeCheck {
  if (c.d === undefined) return { ok: false };
  const slot = p.L + (p.delta ?? 0);
  const lhs = start(all, now, p, markS) + slot * (p.rX + ceilDiv(aheadAt(all, c.d, c, p.keyMode), p.B)) + p.m;
  return { ok: lhs < c.d, worst: { y: c.id, lhs, d: c.d } };
}

// Điều 1 và điều 2 của DBF: thêm phí lộ của c không đẩy kênh nào có khóa hữu hạn đứng sau c quá hạn.
export function dbfOK(all: Chan[], c: Chan, now: number, p: QueueParams, markS?: number): TimeCheck {
  const first = perChannelOK(all, c, now, p, markS);
  if (!first.ok || c.d === undefined) return first;
  const kc = c.d;
  for (const y of all) {
    if (y.id === c.id || y.quarantined || !uFin(y)) continue;
    const ky = key(y, p.keyMode);
    if (ky === INF) continue;
    const behind = kc < ky || (kc === ky && c.id < y.id);
    if (!behind) continue;
    const slot = p.L + (p.delta ?? 0);
    const lhs = start(all, now, p, markS) + slot * (p.rX + ceilDiv(aheadWith(all, y, c, p.keyMode), p.B)) + p.m;
    if (!(lhs < (y.d as number))) return { ok: false, worst: { y: y.id, lhs, d: y.d as number } };
  }
  return first;
}

export const marginOK = (c: Chan, now: number, margin: number) => c.d !== undefined && now < c.d - margin;

// ---------------- cổng nhận ----------------

export type TimeRule = "dbf" | "per" | "margin" | "none";

export type AdmitRules = {
  amountMode: boolean;     // B-SR3: nhận phí an toàn b ≤ bal − w khi đang rút
  timeRule: TimeRule;      // B-SR4(a): dbf (v2), per (v1), margin (issue #2901), none
  margin?: number;         // cho timeRule "margin"
  counter: boolean;        // B-SR4(b)
  xMode: "CAP" | "REJECT" | "NONE"; // B-SR2; NONE: không kiểm (baseline)
  cap: bigint;             // hạn mức U_fin mỗi kênh lớp X (giá trị)
  gammaX: bigint;          // hạn mức tổng lớp X
  rejectAfterWithdrawal?: boolean; // marginOK chỉ áp khi đang rút; "none" + false = nhận mọi thứ (SDK)
  extraMargin?: number;    // Q4: biên thêm μ (giây) chỉ cho phép kiểm thời gian của cổng nhận
  dbfReservations?: true;  // CM-noBind: cổng là phép kiểm duy nhất, nên DBF tính cả giữ chỗ của kênh khác như engine v3
  lambda?: true;           // CM-lambda: DBF với λ̂ = s + L cho giao dịch đang bay thay cho now + slot (R2 vòng 2)
};

export type AdmitRequest = {
  c: Chan;                 // trạng thái kênh trước khi nhận (ch hiệu dụng hiện tại)
  b: bigint;               // vị trí mới = maxClaimableAmount của voucher
  extraBalance: bigint;    // khoản nạp đi kèm request (payload deposit); 0 với voucher
  price: bigint;
  now: number;
  inflightMarkS?: number;  // thời điểm mark (giây) của giao dịch đang bay; chỉ dùng khi rules.lambda
};

export type AdmitResult = { ok: true; mode: "plain" | "amount" | "time" } | { ok: false; reason: string; detail?: unknown };

export function admit(all: Chan[], r: AdmitRequest, p: QueueParams, rules: AdmitRules,
  stage: "gate" | "voucher-commit" | "receipt-only-deposit" = "gate"): AdmitResult {
  const c = r.c;
  if (stage === "gate" && c.quarantined) return { ok: false, reason: "quarantined" };
  const bal = c.bal + r.extraBalance;
  if (stage !== "receipt-only-deposit" && r.b > bal) return { ok: false, reason: "exceeds-balance" };
  if (stage === "gate" && c.cls === "X") {
    if (rules.xMode === "REJECT") return { ok: false, reason: "class-x-rejected" };
    if (rules.xMode === "CAP") {
      if (r.b - c.tc > rules.cap) return { ok: false, reason: "class-x-cap" };
      const sumX = all.filter(x => x.cls === "X" && x.id !== c.id).reduce((s, x) => s + max(x.ch - x.tc, 0n), 0n);
      if (sumX + (r.b - c.tc) > rules.gammaX) return { ok: false, reason: "class-x-gamma" };
    }
  }
  let mode: "plain" | "amount" | "time" = "plain";
  if (c.w > 0n && c.seen) {
    const amountOK = rules.amountMode && r.b <= bal - c.w;
    if (amountOK) mode = "amount";
    else {
      // Trạng thái giả định sau khi nhận: c có hàng chờ với phí lộ ở vị trí b.
      const next: Chan = { ...c, ch: max(c.ch, r.b), bal };
      // DBF dùng phí đã ghi của các kênh khác (09 mục 1.3). N/V vẫn tính giữ chỗ.
      const others = all.map(x => x.id === c.id ? next : rules.dbfReservations ? x : { ...x, ch: x.chc });
      let t: TimeCheck;
      const pt = rules.extraMargin ? { ...p, m: p.m + rules.extraMargin } : p;
      switch (rules.timeRule) {
        case "dbf": t = dbfOK(others, next, r.now, pt, rules.lambda ? r.inflightMarkS : undefined); break;
        case "per": t = perChannelOK(others, next, r.now, pt); break;
        case "margin": t = { ok: marginOK(next, r.now, rules.margin ?? 0) }; break;
        default: t = { ok: !rules.rejectAfterWithdrawal };
      }
      // Nhãn theo phép kiểm đã dùng: ngưỡng hằng của issue #2901 (B2, B5) hay phép kiểm thời gian (DBF, từng kênh).
      if (!t.ok) return { ok: false, reason: rules.timeRule === "margin" ? "withdrawal-margin" : "withdrawal-time", detail: t.worst };
      mode = "time";
    }
  }
  if (stage === "gate" && rules.counter && !uFin(c) && nDep(all) + 1 > nMax(p)) return { ok: false, reason: "capacity" };
  return { ok: true, mode };
}

// ---------------- worker: chọn lô và đích ----------------

export type TargetRule = "ch" | "cap-bal" | "durable";

export function target(c: Chan, sMark: number, p: QueueParams, rule: TargetRule): bigint {
  if (rule === "ch") return c.chc;
  if (rule === "cap-bal") return min(c.chc, c.bal);
  const lower = c.seen && c.w > 0n && c.d !== undefined && sMark + p.L > c.d - p.m;
  return min(c.chc, lower ? c.bal - c.w : c.bal);
}

// Sau một lô thất bại trong cùng lượt gửi: hàng có bị loại khỏi lần chọn kế tiếp không. retryUrgent (bản sửa của R4):
// hàng lớp F đang gấp, chưa cách ly, vẫn được chọn, vì (W) không cho bỏ qua hàng gấp.
export function skippedAfterFailure(c: Chan, skip: ReadonlySet<string>, retryUrgent: boolean): boolean {
  if (!skip.has(c.id)) return false;
  return !(retryUrgent && c.cls === "F" && !c.quarantined && key({ ...c, ch: c.chc }, "exposed") < INF);
}

export type XPlacement = "shared" | "xlow" | "singleton";

export type SelectPolicy = { keyMode: KeyMode; targetRule: TargetRule; xPlacement: XPlacement; B: number };

export type Row = { id: string; target: bigint; urgent: boolean; cls: EvidenceClass };

// Chọn giao dịch kế tiếp khi không có giao dịch đang bay. Kết quả rỗng: không có việc.
export function selectBatch(all: Chan[], sMark: number, p: QueueParams, pol: SelectPolicy): Row[] {
  const cand = all
    .filter(c => !c.quarantined && c.fl === 0n)
    .map(c => ({ c, t: target(c, sMark, p, pol.targetRule) }))
    .filter(x => x.t > x.c.tc);
  const k = (c: Chan) => key({ ...c, ch: c.chc }, pol.keyMode);
  const urgent = (c: Chan) => key({ ...c, ch: c.chc }, "exposed") < INF;
  cand.sort((u, v) => {
    const ku = k(u.c), kv = k(v.c);
    if (ku !== kv) return ku < kv ? -1 : 1;
    return u.c.id < v.c.id ? -1 : u.c.id > v.c.id ? 1 : 0;
  });
  if (pol.xPlacement === "singleton") {
    const f = cand.filter(x => x.c.cls === "F");
    if (f.length) return f.slice(0, pol.B).map(x => ({ id: x.c.id, target: x.t, urgent: urgent(x.c), cls: "F" as const }));
    const x = cand.find(y => y.c.cls === "X");
    return x ? [{ id: x.c.id, target: x.t, urgent: false, cls: "X" }] : [];
  }
  const ordered = cand.slice(0, pol.B);
  // Tách theo tính gấp, độc lập với khóa sắp xếp. EDF có thể đặt một hàng X trước hàng gấp.
  const batch = pol.xPlacement === "xlow" && ordered.some(x => urgent(x.c))
    ? cand.filter(x => x.c.cls === "F").slice(0, pol.B) : ordered;
  return batch.map(x => ({ id: x.c.id, target: x.t, urgent: urgent(x.c), cls: x.c.cls }));
}
