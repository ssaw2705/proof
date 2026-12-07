// Cấu hình của campaign v5 (review vòng 2): CM-amt (R1), CM-lambda (R2, Corollary tight), bản sửa "skipped rows" của
// worker CM và đối chứng CM-skipAll (R4). Đơn vị như rules.test.ts: L = m = 1, mỗi phí một đơn vị.
import assert from "node:assert/strict";
import { test } from "node:test";

Object.assign(process.env, { XG_LMAX: "10", XG_M: "60", XG_TAU: "5", XG_D: "900", XG_B: "1" });
const { ablationsOf, policy } = await import("../mechanisms/policies.js");
const { admit, dbfOK, skippedAfterFailure } = await import("../mechanisms/queue.js");
type Chan = import("../mechanisms/queue.js").Chan;
type QueueParams = import("../mechanisms/queue.js").QueueParams;

const P: QueueParams = { L: 10, delta: 1, m: 60, B: 1, D: 900, tauObs: 5, rX: 0, keyMode: "exposed" };
const chan = (id: string, o: Partial<Chan> = {}): Chan => ({
  id, cls: "F", ch: 0n, chc: 0n, tc: 0n, bal: 3n, w: 3n, d: 200, seen: true, fl: 0n, quarantined: false, ...o,
});

test("CM-amt: phí an toàn được nhận, phí lộ bị từ chối dù DBF còn chỗ", () => {
  const g = policy("CM-amt").gate!;
  const c = chan("a", { bal: 5n, w: 2n, d: 10_000 });
  assert.deepEqual(admit([c], { c, b: 3n, extraBalance: 0n, price: 1n, now: 0 }, P, g), { ok: true, mode: "amount" });
  const r = admit([c], { c, b: 4n, extraBalance: 0n, price: 1n, now: 0 }, P, g);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.reason, "withdrawal-time");
  assert.equal(admit([c], { c, b: 4n, extraBalance: 0n, price: 1n, now: 0 }, P, policy("CM").gate!).ok, true);
  assert.deepEqual(ablationsOf(policy("CM-amt")), ["T-time:none"]);
});

test("CM-lambda: λ̂ = s + L thay cho now + slot khi có giao dịch đang bay", () => {
  // Kênh b đang bay (fl > 0, không còn hàng chờ); a là kênh mới có phí lộ, một hàng.
  const b = chan("b", { ch: 1n, chc: 1n, fl: 1n, d: 10_000 });
  const a = chan("a", { ch: 1n, chc: 0n, d: 100 });
  // Mặc định: now + 11·(1 + 1) + 60 = 25 + 82 = 107 ≥ 100: từ chối.
  assert.equal(dbfOK([a, b], a, 25, P).ok, false);
  assert.equal(dbfOK([a, b], a, 25, P).worst?.lhs, 107);
  // λ̂ với mark lúc 20: 20 + 10 + 11 + 60 = 101 ≥ 100, vẫn từ chối; mark lúc 18: 99 < 100, nhận.
  assert.equal(dbfOK([a, b], a, 25, P, 20).worst?.lhs, 101);
  assert.equal(dbfOK([a, b], a, 25, P, 18).ok, true);
  // Vượt cận L (now > s + L): quay về dạng mặc định.
  assert.equal(dbfOK([a, b], a, 25, P, 10).worst?.lhs, 107);
  // Worker rảnh: markS không có tác dụng.
  const b0 = { ...b, fl: 0n, ch: 0n, chc: 0n };
  assert.equal(dbfOK([a, b0], a, 25, P, 18).worst?.lhs, dbfOK([a, b0], a, 25, P).worst?.lhs);
  // Test chặt hơn nhận mọi thứ mà test mặc định nhận.
  for (let now = 0; now < 60; now++) for (const s of [now - 10, now - 3, now]) {
    if (dbfOK([a, b], a, now, P).ok) assert.equal(dbfOK([a, b], a, now, P, s).ok, true, `now ${now}, s ${s}`);
  }
  const g = policy("CM-lambda").gate!;
  assert.equal(g.lambda, true);
  assert.equal(admit([a, b], { c: a, b: 1n, extraBalance: 0n, price: 1n, now: 25, inflightMarkS: 18 }, P, { ...g, counter: false }).ok, true);
  assert.equal(admit([a, b], { c: a, b: 1n, extraBalance: 0n, price: 1n, now: 25, inflightMarkS: 18 }, P, { ...policy("CM").gate!, counter: false }).ok, false);
  assert.deepEqual(ablationsOf(policy("CM-lambda")), ["T-lambda"]);
});

test("skipped rows: CM chọn lại hàng lớp F đang gấp sau lô thất bại, CM-skipAll thì không", () => {
  const skip = new Set(["u", "n", "x"]);
  const u = chan("u", { ch: 3n, chc: 3n, bal: 3n, w: 3n });         // gấp: lệnh rút đã thấy, phí lộ đã ghi
  const n = chan("n", { ch: 1n, chc: 1n, w: 0n, d: undefined, seen: false }); // không gấp
  const x = chan("x", { cls: "X", ch: 1n, chc: 1n, w: 0n, d: undefined, seen: false });
  const cm = policy("CM").worker.retryUrgentAfterFailure === true;
  const old = policy("CM-skipAll").worker.retryUrgentAfterFailure === true;
  assert.equal(cm, true);
  assert.equal(old, false);
  assert.deepEqual([u, n, x].map(c => skippedAfterFailure(c, skip, cm)), [false, true, true]);
  assert.deepEqual([u, n, x].map(c => skippedAfterFailure(c, skip, old)), [true, true, true]);
  assert.equal(skippedAfterFailure({ ...u, quarantined: true }, skip, cm), true);
  assert.equal(skippedAfterFailure(chan("v"), skip, cm), false);
  // Hàng lớp X của lô thất bại vẫn bị bỏ qua, kể cả khi đang có lệnh rút và hạn gần (bản sửa chỉ chọn lại lớp F).
  const xu = chan("xu", { cls: "X", ch: 3n, chc: 3n, bal: 3n, w: 3n });
  assert.equal(skippedAfterFailure(xu, new Set(["xu"]), cm), true);
  assert.deepEqual(ablationsOf(policy("CM-skipAll")), ["W-skipAll"]);
  assert.deepEqual(ablationsOf(policy("CM")), []);
  // Baseline không đổi hành vi.
  for (const b of ["B2", "B4q", "B5"]) assert.notEqual(policy(b).worker.retryUrgentAfterFailure, true);
});
