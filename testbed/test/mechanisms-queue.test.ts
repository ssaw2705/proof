// Kiểm phần thuần của cơ chế (testbed/mechanisms/queue.ts) trên các vector lấy từ trace TLC của models/results/.
// Đơn vị như mô hình: L = m = 1, D = 5, mỗi phí một đơn vị; "now" là thời điểm tuyệt đối, d = t_w + D.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  admit, type AdmitRules, type Chan, dbfOK, INF, key, nMax, perChannelOK, type QueueParams, selectBatch, target,
} from "../mechanisms/queue.js";

const P: QueueParams = { L: 1, m: 1, B: 1, D: 5, tauObs: 0, rX: 0, keyMode: "exposed" };
const chan = (id: string, o: Partial<Chan> = {}): Chan => ({
  id, cls: "F", ch: 0n, chc: 0n, tc: 0n, bal: 3n, w: 3n, d: 5, seen: true, fl: 0n, quarantined: false, ...o,
});
const RULES: AdmitRules = { amountMode: true, timeRule: "dbf", counter: true, xMode: "CAP", cap: 2n, gammaX: 3n };

// Phát lại hai phí trong bộ nhớ. Đồng hồ chuỗi và thời điểm receipt độc lập với đồng hồ của policy.
for (const skew of [0, 5, 30, 60]) {
  test(`G2, m = 60: hai phí được trả trong luồng thường khi đồng hồ server chậm ${skew} s`, () => {
    const params = { ...P, D: 900, m: 60, L: 30, delta: 1 };
    const deadline = 1000;
    let c = chan("ordinary", { bal: 5n, w: 4n, d: deadline });
    // Cùng hai thời điểm phục vụ trên chuỗi trong cả bốn lần phát lại.
    for (const [chainTime, b, mode] of [[700, 1n, "amount"], [701, 2n, "time"]] as const) {
      const request = { c, b, now: chainTime - skew, extraBalance: 0n, price: 1n };
      assert.deepEqual(admit([c], request, params, RULES, "voucher-commit"), { ok: true, mode });
      c = { ...c, ch: b, chc: b };
    }
    const markOnChainClock = 702;
    const [row] = selectBatch([c], markOnChainClock - skew, params,
      { keyMode: "exposed", targetRule: "durable", xPlacement: "xlow", B: 1 });
    const receiptOnChainClock = markOnChainClock + 20;
    assert.ok(receiptOnChainClock < deadline);
    assert.equal(row.target, 2n);
    c = { ...c, tc: row.target };
    const balanceAfterWithdraw = c.bal - c.w > c.tc ? c.bal - c.w : c.tc;
    assert.equal(c.chc - c.tc, 0n);
    assert.ok(balanceAfterWithdraw >= c.chc);
  });
}

// Lịch xấu nhất trong giả định: phí được ghi ở mili giây cuối cùng mà CM còn nhận, worker phản ứng sau đúng Δ, L_eff đúng
// bằng L. Đồng hồ server chậm hơn chuỗi ε giây, engine không biết ε (G2 của 09 giả định ε = 0, hoặc cộng ε vào m).
for (const [skew, atMargin, beforeDeadline] of [[0, true, true], [1, true, true], [5, false, true], [30, false, true], [59, false, true], [60, false, true], [61, false, false], [75, false, false]] as const) {
  test(`G2, m = 60, phí sát ngưỡng: đồng hồ chậm ${skew} s thì claim ${beforeDeadline ? "vào khối trước hạn" : "lỡ hạn, mất phí"}`, () => {
    const params = { ...P, D: 900, m: 60, L: 30, delta: 1, B: 1 };
    const deadline = 10_000, c = chan("edge", { bal: 5n, w: 5n, d: deadline });
    const ok = (nowMs: number) => admit([c], { c, b: 1n, now: nowMs / 1000, extraBalance: 0n, price: 1n }, params, RULES, "voucher-commit").ok;
    let last = (deadline - 400) * 1000;
    assert.ok(ok(last));
    while (ok(last + 1)) last++;
    assert.equal(last, (deadline - 60 - 31) * 1000 - 1, "mili giây cuối còn nhận");
    const mark = last / 1000 + 1;
    const [row] = selectBatch([{ ...c, ch: 1n, chc: 1n }], mark, params, { keyMode: "exposed", targetRule: "durable", xPlacement: "xlow", B: 1 });
    assert.equal(row.target, 1n, "đích còn ở phần lộ");
    const landsOnChain = mark + 30 + skew;
    assert.equal(landsOnChain < deadline - 60 + 1, atMargin, "mốc P2: đã trả khi đọc ở d − m + 1");
    assert.equal(landsOnChain < deadline, beforeDeadline, "trước khi finalize được");
  });
}

test("N_max = B·⌊(D − τ − m − L)/L⌋", () => {
  assert.equal(nMax(P), 3);
  assert.equal(nMax({ ...P, B: 2 }), 6);
  assert.equal(nMax({ ...P, L: 30, m: 60, D: 900, tauObs: 5 }), 26);
  assert.equal(nMax({ ...P, D: 2 }), 0);
});

test("Q-v1-time (b1): ba kênh nhận lúc d − 3 theo id giảm dần; phép kiểm từng kênh nhận cả ba, DBF chỉ nhận kênh đầu", () => {
  const now = 2; // rem = 3 trong trace 20261028T101015Z_Q-v1-time
  for (const rule of ["per", "dbf"] as const) {
    let all = [chan("c1"), chan("c2"), chan("c3")];
    const accepted: string[] = [];
    for (const id of ["c3", "c2", "c1"]) {
      const c = all.find(x => x.id === id)!;
      const r = admit(all, { c, b: c.ch + 1n, extraBalance: 0n, price: 1n, now }, P, { ...RULES, timeRule: rule });
      if (r.ok) {
        accepted.push(id);
        all = all.map(x => (x.id === id ? { ...x, ch: x.ch + 1n, chc: x.chc + 1n } : x));
      }
    }
    assert.deepEqual(accepted, rule === "per" ? ["c3", "c2", "c1"] : ["c3"]);
  }
});

// Mô phỏng rời rạc nhỏ theo ngữ nghĩa của models/ClaimQueue.tla: mỗi tick, giao dịch đang bay vào khối đúng lúc
// s + L (trường hợp xấu nhất của G4), rồi các lần nhận "trước lần gửi" của tick, rồi worker gửi nếu rảnh, rồi các
// lần nhận "sau lần gửi". Trả về kênh còn phí lộ chưa trả sau d − m (vi phạm P2), nếu có.
type Step = { t: number; when: "pre" | "post"; id: string };
function simulate(n: { chasers: string[]; victims: string[] }, steps: Step[], p: QueueParams, rule: "per" | "dbf") {
  const ids = [...n.chasers, ...n.victims];
  let all = ids.map(id => chan(id, { bal: 3n, w: 3n, d: 5 }));
  let inflight: { rows: { id: string; target: bigint }[]; landAt: number } | undefined;
  const refused: string[] = [];
  const accept = (t: number, when: "pre" | "post") => {
    for (const s of steps.filter(x => x.t === t && x.when === when)) {
      const c = all.find(x => x.id === s.id)!;
      const r = admit(all, { c, b: c.ch + 1n, extraBalance: 0n, price: 1n, now: t }, p, { ...RULES, timeRule: rule });
      if (r.ok) all = all.map(x => (x.id === s.id ? { ...x, ch: x.ch + 1n, chc: x.chc + 1n } : x));
      else refused.push(`${t}:${s.id}`);
    }
  };
  for (let t = 0; t <= 5; t++) {
    if (inflight && inflight.landAt === t) {
      const done = inflight;
      all = all.map(x => {
        const r = done.rows.find(y => y.id === x.id);
        return r ? { ...x, tc: x.tc > r.target ? x.tc : r.target, fl: 0n } : x;
      });
      inflight = undefined;
    }
    for (const c of all) if (t > (c.d as number) - p.m && c.ch > (c.bal - c.w > c.tc ? c.bal - c.w : c.tc)) return { violated: c.id, refused };
    accept(t, "pre");
    if (!inflight) {
      const rows = selectBatch(all, t, p, { keyMode: p.keyMode, targetRule: "durable", xPlacement: "xlow", B: p.B });
      if (rows.length) {
        inflight = { rows, landAt: t + p.L };
        all = all.map(x => { const r = rows.find(y => y.id === x.id); return r ? { ...x, fl: r.target } : x; });
      }
    }
    accept(t, "post");
  }
  return { violated: undefined, refused };
}

for (const B of [1, 2, 3]) {
  test(`họ (b2) với B = ${B}: phép kiểm từng kênh để nạn nhân cuối trễ hạn, DBF thì không`, () => {
    const p = { ...P, B };
    const chasers = Array.from({ length: B }, (_, i) => `e${i + 1}`);
    const victims = Array.from({ length: B + 1 }, (_, i) => `v${i + 1}`);
    // t_w = 0: nạn nhân nhận phí trước, rồi kênh chen; sau mỗi lần gửi j = 0, 1, … kênh chen nhận phí mới.
    const steps: Step[] = [...victims, ...chasers].map(id => ({ t: 0, when: "pre" as const, id }));
    for (let t = 0; t <= 4; t++) for (const id of chasers) steps.push({ t, when: "post", id });
    assert.equal(simulate({ chasers, victims }, steps, p, "per").violated, `v${B + 1}`);
    const dbf = simulate({ chasers, victims }, steps, p, "dbf");
    assert.equal(dbf.violated, undefined);
    assert.ok(dbf.refused.length > 0);
  });
  test(`họ (b1) với B = ${B}: 2B + 1 kênh nhận lúc d − m − L − 1 theo id giảm dần`, () => {
    const p = { ...P, B };
    const ids = Array.from({ length: 2 * B + 1 }, (_, i) => `c${i + 1}`);
    const steps: Step[] = [...ids].reverse().map(id => ({ t: 2, when: "pre" as const, id }));
    assert.equal(simulate({ chasers: [], victims: ids }, steps, p, "per").violated, `c${2 * B + 1}`);
    assert.equal(simulate({ chasers: [], victims: ids }, steps, p, "dbf").violated, undefined);
  });
}

test("khóa chỉ cho phí lộ: kênh đang rút mà phí an toàn mang khóa ∞; EDF thường thì không", () => {
  const safe = chan("a1", { bal: 5n, w: 1n, ch: 2n, chc: 2n }); // bal − w = 4 ≥ ch
  const victim = chan("c2", { bal: 1n, w: 1n, ch: 1n, chc: 1n });
  assert.equal(key(safe, "exposed"), INF);
  assert.equal(key(victim, "exposed"), 5);
  assert.equal(key(safe, "edf-all"), 5);
  // Q-v1-amt: với EDF thường e1 (id nhỏ) được chọn trước nạn nhân; với khóa chỉ phí lộ thì nạn nhân trước.
  const pick = (mode: "exposed" | "edf-all") =>
    selectBatch([safe, victim], 0, { ...P, keyMode: mode }, { keyMode: mode, targetRule: "durable", xPlacement: "xlow", B: 1 })[0].id;
  assert.equal(pick("edf-all"), "a1");
  assert.equal(pick("exposed"), "c2");
});

test("đích bền (B-SR16): hạ về bal − w khi s + L > d − m, giữ min(ch, bal) nếu không", () => {
  const c = chan("c", { bal: 10n, w: 4n, ch: 9n, chc: 9n, d: 100 });
  const p = { ...P, L: 10, m: 5 };
  assert.equal(target(c, 80, p, "durable"), 9n);   // 80 + 10 = 90 ≤ 95
  assert.equal(target(c, 86, p, "durable"), 6n);   // 96 > 95 → min(9, 10 − 4)
  assert.equal(target(c, 86, p, "ch"), 9n);
  assert.equal(target({ ...c, chc: 12n, ch: 12n }, 0, p, "cap-bal"), 10n);
});

test("chế độ lượng nhận phí an toàn mà không cần phép kiểm thời gian", () => {
  const c = chan("c", { bal: 5n, w: 1n, ch: 2n, chc: 2n });
  const r = admit([c], { c, b: 3n, extraBalance: 0n, price: 1n, now: 4.5 }, P, RULES);
  assert.deepEqual(r, { ok: true, mode: "amount" });
  const r2 = admit([c], { c, b: 5n, extraBalance: 0n, price: 1n, now: 4.5 }, P, RULES);
  assert.equal(r2.ok, false);
});

test("bộ đếm chặn kênh mới chuyển sang U_fin > 0 khi n + 1 > N_max; không chặn kênh đã có U_fin", () => {
  const busy = [1, 2, 3].map(i => chan(`b${i}`, { w: 0n, d: undefined, seen: false, ch: 1n, chc: 1n }));
  const fresh = chan("n", { w: 0n, d: undefined, seen: false });
  const r = admit([...busy, fresh], { c: fresh, b: 1n, extraBalance: 0n, price: 1n, now: 0 }, P, RULES);
  assert.deepEqual(r, { ok: false, reason: "capacity" });
  const again = admit([...busy, fresh], { c: busy[0], b: 2n, extraBalance: 0n, price: 1n, now: 0 }, P, RULES);
  assert.equal(again.ok, true);
});

test("hạn mức lớp X: từng kênh và tổng", () => {
  const x1 = chan("x1", { cls: "X", w: 0n, d: undefined, seen: false, bal: 10n, ch: 2n, chc: 2n });
  const x2 = chan("x2", { cls: "X", w: 0n, d: undefined, seen: false, bal: 10n, ch: 0n });
  const big = { ...RULES, counter: false };
  assert.deepEqual(admit([x1, x2], { c: x1, b: 3n, extraBalance: 0n, price: 1n, now: 0 }, P, big), { ok: false, reason: "class-x-cap" });
  assert.equal(admit([x1, x2], { c: x2, b: 1n, extraBalance: 0n, price: 1n, now: 0 }, P, big).ok, true);
  assert.deepEqual(admit([x1, { ...x2, ch: 1n, chc: 1n }], { c: { ...x2, ch: 1n, chc: 1n }, b: 2n, extraBalance: 0n, price: 1n, now: 0 }, P, big),
    { ok: false, reason: "class-x-gamma" });
});

test("XLOW: lô có hàng gấp không chứa hàng lớp X; E2 đặt hàng lớp X riêng khi không còn hàng F", () => {
  const urgent = chan("a", { ch: 1n, chc: 1n });
  const x = chan("b", { cls: "X", w: 0n, d: undefined, seen: false, ch: 1n, chc: 1n, bal: 5n });
  const calm = chan("c", { w: 0n, d: undefined, seen: false, ch: 1n, chc: 1n, bal: 5n });
  const pol = { keyMode: "exposed" as const, targetRule: "durable" as const, xPlacement: "xlow" as const, B: 3 };
  assert.deepEqual(selectBatch([urgent, x, calm], 0, P, pol).map(r => r.id), ["a", "c"]);
  assert.deepEqual(selectBatch([x, calm], 0, P, pol).map(r => r.id), ["b", "c"]);
  const e2 = { ...pol, xPlacement: "singleton" as const };
  assert.deepEqual(selectBatch([x, calm], 0, P, e2).map(r => r.id), ["c"]);
  assert.deepEqual(selectBatch([x], 0, P, e2).map(r => r.id), ["b"]);
});

test("ngưỡng hằng (issue #2901): từ chối khi now ≥ d − margin, kể cả phí an toàn", () => {
  const c = chan("c", { bal: 5n, w: 1n, ch: 1n, chc: 1n, d: 100 });
  const r = { amountMode: false, timeRule: "margin" as const, margin: 20, counter: false, xMode: "NONE" as const, cap: 0n, gammaX: 0n };
  assert.equal(admit([c], { c, b: 2n, extraBalance: 0n, price: 1n, now: 79 }, P, r).ok, true);
  assert.equal(admit([c], { c, b: 2n, extraBalance: 0n, price: 1n, now: 80 }, P, r).ok, false);
});
