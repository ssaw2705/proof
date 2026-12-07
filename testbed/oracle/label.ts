// Gán nhãn nghĩa vụ theo docs/research/03_metrics_and_mechanisms.md mục 3.2 (epoch, phân bổ claim delta, các loại
// C, C_trễ, F, L_rút, L_hoàn, L_chứng_cứ, L_khác, Q, Z) và hai phép kiểm đồng nhất (phía nghĩa vụ, phía dòng tiền).
// Hàm thuần: không đọc chuỗi, không đọc kho, không import mã SDK (08 mục 2). Đầu vào là sổ sự thật của harness và
// trạng thái chuỗi đã đọc sẵn (oracle/chain.ts). Mọi thời điểm tính bằng mili giây.

export type LedgerEvent =
  // Một phí đã commit: đoạn tích lũy (a, b] của kênh, lúc t.
  | { kind: "commit"; channelId: string; a: bigint; b: bigint; t: number; reqId?: string }
  // Kho của hệ được thử bị đặt lại baseline về beta (mất kho f2, lùi kho f3, khôi phục theo B-SR12).
  | { kind: "baseline"; channelId: string; beta: bigint; t: number; cause: string };

// Một claim delta trên chuỗi: totalClaimed từ x lên y, ở khối có timestamp t.
export type ClaimDelta = { channelId: string; x: bigint; y: bigint; t: number; tx: string };

// Sự kiện làm đổi balance của kênh, kèm balance sau sự kiện.
export type BalanceEvent = { channelId: string; t: number; kind: "Deposited" | "WithdrawFinalized" | "Refunded"; balanceAfter: bigint; tx: string };

// Trạng thái kênh tại H. known = false khi không đọc được (xếp Z). sigValidAtH = false khi chữ ký voucher mới nhất
// không còn hợp lệ tại H (kênh PA = 0); bỏ trống nghĩa là hợp lệ.
export type ChannelAtH = { channelId: string; known: boolean; balance: bigint; totalClaimed: bigint; sigValidAtH?: boolean };

export type Label = "C" | "C_trễ" | "F" | "L_rút" | "L_hoàn" | "L_chứng_cứ" | "L_khác" | "Q" | "Z";
export const LABELS: Label[] = ["C", "C_trễ", "F", "L_rút", "L_hoàn", "L_chứng_cứ", "L_khác", "Q", "Z"];

export type Obligation = { id: string; channelId: string; epoch: number; a: bigint; b: bigint; t: number; reqId?: string };
export type Segment = {
  obligationId: string; channelId: string; epoch: number; a: bigint; b: bigint; tCommit: number; reqId?: string;
  label: Label; amount: bigint; claimTx?: string; claimT?: number; cause?: string;
};
export type FlowCheck = { channelId: string; claimed: bigint; allocated: bigint; unallocated: { x: bigint; y: bigint; tx: string }[]; doubleAllocated: bigint };
export type LabelResult = {
  obligations: Obligation[];       // mọi nghĩa vụ trong sổ (kể cả commit sau t*)
  segments: Segment[];             // chỉ nghĩa vụ thuộc O(t*), mỗi đoạn một nhãn
  totals: Record<Label, bigint>;
  totalObligated: bigint;          // Σ p_q trên O(t*)
  obligationSideOk: boolean;       // Σ nhãn = Σ p_q
  flow: FlowCheck[];
  flowSideOk: boolean;             // mỗi kênh: claim delta tới H = phần đã phân bổ, không phân bổ hai lần
  epochs: Record<string, { epoch: number; openT: number; closeT?: number; beta: bigint; cause?: string }[]>;
};

// tsSlackMs: timestamp của khối chỉ chính xác tới giây và đồng hồ chuỗi có thể chậm hơn đồng hồ máy, còn thời điểm
// commit là mili giây theo đồng hồ máy. Oracle lấy t + tsSlackMs làm lúc muộn nhất claim có thể đã vào khối: nghĩa vụ
// commit trước mốc đó được nhận phần delta, và epoch của claim là epoch mở tại mốc đó (quy tắc 2b vẫn trả phần còn lại
// cho epoch cũ). Trên kênh chưa đặt lại baseline, mỗi vị trí chỉ có một nghĩa vụ và claim chỉ mang voucher đã commit,
// nên loại một nghĩa vụ vì nó commit sau timestamp khối chỉ là sai số đo. Trên kênh đã đặt lại, dung sai chỉ đổi nghĩa
// vụ nào trong các nghĩa vụ cùng vị trí được nhận phần đã trả; nghĩa vụ còn lại vẫn là F.
export type LabelParams = { tStar: number; H: number; thetaLateMs: number; tsSlackMs?: number };

const max = (x: bigint, y: bigint) => (x > y ? x : y);
const min = (x: bigint, y: bigint) => (x < y ? x : y);

export function labelObligations(
  ledger: LedgerEvent[], claims: ClaimDelta[], balances: BalanceEvent[], atH: ChannelAtH[], p: LabelParams,
): LabelResult {
  // ---- quy tắc 1: epoch theo kênh ----
  const epochs: LabelResult["epochs"] = {};
  const obligations: Obligation[] = [];
  const maxB: Record<string, bigint> = {};
  const sorted = [...ledger].sort((u, v) => u.t - v.t);
  for (const ev of sorted) {
    const c = ev.channelId;
    if (!epochs[c]) epochs[c] = [{ epoch: 1, openT: -Infinity, beta: 0n }];
    const cur = epochs[c][epochs[c].length - 1];
    if (ev.kind === "commit") {
      obligations.push({ id: `${c}:${cur.epoch}:${ev.a}-${ev.b}`, channelId: c, epoch: cur.epoch, a: ev.a, b: ev.b, t: ev.t, reqId: ev.reqId });
      maxB[c] = max(maxB[c] ?? 0n, ev.b);
    } else if (ev.beta < (maxB[c] ?? 0n)) {
      cur.closeT = ev.t;
      cur.cause = ev.cause;
      epochs[c].push({ epoch: cur.epoch + 1, openT: ev.t, beta: ev.beta });
      maxB[c] = ev.beta;
    }
  }
  const epochAt = (c: string, t: number) => (epochs[c] ?? [{ epoch: 1, openT: -Infinity, beta: 0n }])
    .find(e => e.openT <= t && (e.closeT === undefined || t < e.closeT))?.epoch;

  // ---- quy tắc 2: phân bổ claim delta cho nghĩa vụ của epoch đang mở ----
  // Quy tắc 2b: phần delta không nghĩa vụ nào của epoch đang mở phủ được thuộc về nghĩa vụ chưa phân bổ của epoch đã
  // đóng, epoch gần nhất trước: claim gửi trước lúc kho lùi vẫn có thể vào khối sau đó (PH-03), và voucher nó mang là
  // của epoch cũ.
  type Alloc = { lo: bigint; hi: bigint; tx: string; t: number };
  const allocs = new Map<string, Alloc[]>();
  const flow: Record<string, FlowCheck> = {};
  for (const d of [...claims].filter(d => d.t <= p.H).sort((u, v) => u.t - v.t)) {
    const f = (flow[d.channelId] ??= { channelId: d.channelId, claimed: 0n, allocated: 0n, unallocated: [], doubleAllocated: 0n });
    f.claimed += d.y - d.x;
    const tLand = d.t + (p.tsSlackMs ?? 0);
    const e = epochAt(d.channelId, tLand);
    const overlaps = (o: Obligation, lo: bigint, hi: bigint) => o.channelId === d.channelId && o.t <= tLand && o.b > lo && o.a < hi;
    const byPos = (u: Obligation, v: Obligation) => (u.a < v.a ? -1 : u.a > v.a ? 1 : 0);
    const allocate = (o: Obligation, lo: bigint, hi: bigint) => {
      const list = allocs.get(o.id) ?? [];
      const overlap = list.reduce((s, x) => s + max(0n, min(x.hi, hi) - max(x.lo, lo)), 0n);
      f.doubleAllocated += overlap;
      list.push({ lo, hi, tx: d.tx, t: d.t });
      allocs.set(o.id, list);
      f.allocated += hi - lo - overlap;
    };
    // Quy tắc 2: epoch đang mở. Ghi lại các khoảng của (x, y] chưa được phủ.
    let gaps: [bigint, bigint][] = [];
    let cursor = d.x;
    for (const o of obligations.filter(o => o.epoch === e && overlaps(o, d.x, d.y)).sort(byPos)) {
      const lo = max(o.a, d.x), hi = min(o.b, d.y);
      if (hi <= lo) continue;
      allocate(o, lo, hi);
      if (lo > cursor) gaps.push([cursor, lo]);
      cursor = max(cursor, hi);
    }
    if (cursor < d.y) gaps.push([cursor, d.y]);
    // Quy tắc 2b: epoch đã đóng, gần nhất trước; chỉ phần của nghĩa vụ chưa được phân bổ.
    const older = obligations.filter(o => e !== undefined && o.epoch < e && overlaps(o, d.x, d.y))
      .sort((u, v) => v.epoch - u.epoch || byPos(u, v));
    for (const o of older) {
      const taken = allocs.get(o.id) ?? [];
      gaps = gaps.flatMap(([g0, g1]) => {
        const lo = max(o.a, g0), hi = min(o.b, g1);
        if (hi <= lo || taken.some(x => x.lo < hi && x.hi > lo)) return [[g0, g1] as [bigint, bigint]];
        allocate(o, lo, hi);
        return ([[g0, lo], [hi, g1]] as [bigint, bigint][]).filter(([a, b]) => b > a);
      });
    }
    for (const [x, y] of gaps) f.unallocated.push({ x, y, tx: d.tx });
  }

  // ---- nhãn cho từng đơn vị của q ∈ O(t*) tại H ----
  const segments: Segment[] = [];
  const state = new Map(atH.map(s => [s.channelId, s]));
  for (const o of obligations.filter(o => o.t <= p.tStar)) {
    const base = { obligationId: o.id, channelId: o.channelId, epoch: o.epoch, tCommit: o.t, reqId: o.reqId };
    const push = (a: bigint, b: bigint, label: Label, extra: Partial<Segment> = {}) => {
      if (b > a) segments.push({ ...base, a, b, label, amount: b - a, ...extra });
    };
    // Phần đã phân bổ (C hoặc C_trễ), theo thứ tự đoạn.
    const list = (allocs.get(o.id) ?? []).sort((u, v) => (u.lo < v.lo ? -1 : 1));
    let rest: [bigint, bigint][] = [[o.a, o.b]];
    for (const al of list) {
      push(al.lo, al.hi, al.t - o.t > p.thetaLateMs ? "C_trễ" : "C", { claimTx: al.tx, claimT: al.t });
      rest = rest.flatMap(([a, b]) => [[a, min(b, al.lo)], [max(a, al.hi), b]] as [bigint, bigint][]).filter(([a, b]) => b > a);
    }
    const ep = epochs[o.channelId].find(e => e.epoch === o.epoch)!;
    const st = state.get(o.channelId);
    const reset = epochs[o.channelId].length > 1;
    for (const [a0, b] of rest) {
      let a = a0;
      if (ep.closeT !== undefined && ep.closeT <= p.H) { push(a, b, "F", { cause: ep.cause }); continue; }
      if (!st || !st.known) { push(a, b, "Z"); continue; }
      // Sau một lần đặt lại baseline, phần chưa phân bổ nằm dưới tc(H) là vị trí bị dùng lại: voucher của nó trùng
      // voucher đã claim, nên không bao giờ thu được (PH-03). Kênh chưa từng đặt lại baseline không có trường hợp này.
      if (reset && a < min(b, st.totalClaimed)) {
        const top = min(b, st.totalClaimed);
        push(a, top, "F", { cause: "position-reused" });
        a = top;
        if (a >= b) continue;
      }
      // Phần trên balance tại H: không thu được nếu payer không nạp thêm; nguyên nhân là sự kiện đầu tiên làm
      // balance xuống dưới b.
      const cut = max(a, min(b, st.balance));
      if (cut < b) {
        const first = balances.filter(x => x.channelId === o.channelId && x.t <= p.H && x.kind !== "Deposited" && x.balanceAfter < b)
          .sort((u, v) => u.t - v.t)[0];
        const label: Label = first?.kind === "WithdrawFinalized" ? "L_rút" : first?.kind === "Refunded" ? "L_hoàn" : "L_khác";
        push(cut, b, label, { cause: first ? `${first.kind} ${first.tx}` : "balance < b" });
      }
      if (a < cut) push(a, cut, st.sigValidAtH === false ? "L_chứng_cứ" : "Q");
    }
  }

  const totals = Object.fromEntries(LABELS.map(l => [l, 0n])) as Record<Label, bigint>;
  for (const s of segments) totals[s.label] += s.amount;
  const totalObligated = obligations.filter(o => o.t <= p.tStar).reduce((s, o) => s + (o.b - o.a), 0n);
  const flowList = Object.values(flow);
  return {
    obligations, segments, totals, totalObligated,
    obligationSideOk: LABELS.reduce((s, l) => s + totals[l], 0n) === totalObligated,
    flow: flowList,
    flowSideOk: flowList.every(f => f.unallocated.length === 0 && f.doubleAllocated === 0n && f.claimed === f.allocated),
    epochs,
  };
}
