// Kiểm hàm gán nhãn của oracle (testbed/oracle/label.ts) bằng các ví dụ tính tay của
// docs/research/03_metrics_and_mechanisms.md: NX-03 (mục 3.2.1) và T1 (mục 4.1), cùng vài ca biên.
import { test } from "node:test";
import assert from "node:assert/strict";
import { labelObligations, type BalanceEvent, type ClaimDelta, type LedgerEvent } from "../oracle/label.js";

const S = 1000; // giây → mili giây
const C = "0xc";

test("NX-03: lùi kho đóng epoch; delta thuộc epoch mới; o1 thành F, o2 thành C", () => {
  const ledger: LedgerEvent[] = [
    { kind: "commit", channelId: C, a: 0n, b: 20n, t: 0 },
    { kind: "commit", channelId: C, a: 20n, b: 30n, t: 1 * S },          // o1, epoch 1
    { kind: "baseline", channelId: C, beta: 20n, t: 2 * S, cause: "f3" }, // đóng e1, mở e2 từ 20
    { kind: "commit", channelId: C, a: 20n, b: 30n, t: 3 * S },          // o2, epoch 2
  ];
  const claims: ClaimDelta[] = [
    { channelId: C, x: 0n, y: 20n, t: 0.5 * S, tx: "0xa" },
    { channelId: C, x: 20n, y: 30n, t: 4 * S, tx: "0xb" },
  ];
  const balances: BalanceEvent[] = [{ channelId: C, t: 0, kind: "Deposited", balanceAfter: 100n, tx: "0xd" }];
  const r = labelObligations(ledger, claims, balances, [{ channelId: C, known: true, balance: 100n, totalClaimed: 30n }],
    { tStar: 10 * S, H: 20 * S, thetaLateMs: 60 * S });
  assert.equal(r.totals.C, 30n);
  assert.equal(r.totals.F, 10n);
  assert.equal(r.totalObligated, 40n);
  assert.ok(r.obligationSideOk);
  assert.ok(r.flowSideOk, JSON.stringify(r.flow, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
  const o1 = r.segments.filter(s => s.epoch === 1 && s.a >= 20n);
  assert.deepEqual(o1.map(s => [s.label, s.amount]), [["F", 10n]]);
  const o2 = r.segments.filter(s => s.epoch === 2);
  assert.deepEqual(o2.map(s => [s.label, s.amount, s.claimTx]), [["C", 10n, "0xb"]]);
});

test("T1 (03 mục 4.1): 91 request, claim tới 88 000, finalize rút về 88 000 → C = 88 000, L_rút = 3 000", () => {
  const ledger: LedgerEvent[] = Array.from({ length: 91 }, (_, i) => ({
    kind: "commit" as const, channelId: C, a: BigInt(i * 1000), b: BigInt((i + 1) * 1000), t: (10 + i * 9) * S,
  }));
  const claims: ClaimDelta[] = [{ channelId: C, x: 0n, y: 88_000n, t: 870 * S, tx: "0xclaim" }];
  const balances: BalanceEvent[] = [
    { channelId: C, t: 0, kind: "Deposited", balanceAfter: 100_000n, tx: "0xdep" },
    { channelId: C, t: 905 * S, kind: "WithdrawFinalized", balanceAfter: 88_000n, tx: "0xfin" },
  ];
  const r = labelObligations(ledger, claims, balances, [{ channelId: C, known: true, balance: 88_000n, totalClaimed: 88_000n }],
    { tStar: 900 * S, H: 1000 * S, thetaLateMs: 3600 * S });
  assert.equal(r.totalObligated, 91_000n);
  assert.equal(r.totals.C, 88_000n);
  assert.equal(r.totals["L_rút"], 3_000n);
  assert.equal(r.totals.Q, 0n);
  assert.equal(r.totals.Z, 0n);
  assert.ok(r.obligationSideOk);
  assert.ok(r.flowSideOk);
  assert.ok(r.segments.filter(s => s.label === "L_rút").every(s => s.cause === "WithdrawFinalized 0xfin"));
});

test("chưa claim, balance còn đủ: Q; chữ ký vô hiệu tại H: L_chứng_cứ; không đọc được chuỗi: Z", () => {
  const ledger: LedgerEvent[] = [{ kind: "commit", channelId: C, a: 0n, b: 5n, t: 1 * S }];
  const dep: BalanceEvent[] = [{ channelId: C, t: 0, kind: "Deposited", balanceAfter: 10n, tx: "0xd" }];
  const p = { tStar: 10 * S, H: 20 * S, thetaLateMs: 60 * S };
  const at = (extra: object) => [{ channelId: C, known: true, balance: 10n, totalClaimed: 0n, ...extra }];
  assert.equal(labelObligations(ledger, [], dep, at({}), p).totals.Q, 5n);
  assert.equal(labelObligations(ledger, [], dep, at({ sigValidAtH: false }), p).totals["L_chứng_cứ"], 5n);
  assert.equal(labelObligations(ledger, [], dep, at({ known: false }), p).totals.Z, 5n);
});

test("refund làm balance xuống dưới b: phần trên balance là L_hoàn, phần dưới vẫn Q", () => {
  const ledger: LedgerEvent[] = [{ kind: "commit", channelId: C, a: 0n, b: 8n, t: 1 * S }];
  const balances: BalanceEvent[] = [
    { channelId: C, t: 0, kind: "Deposited", balanceAfter: 10n, tx: "0xd" },
    { channelId: C, t: 5 * S, kind: "Refunded", balanceAfter: 6n, tx: "0xr" },
  ];
  const r = labelObligations(ledger, [], balances, [{ channelId: C, known: true, balance: 6n, totalClaimed: 0n }],
    { tStar: 10 * S, H: 20 * S, thetaLateMs: 60 * S });
  assert.equal(r.totals["L_hoàn"], 2n);
  assert.equal(r.totals.Q, 6n);
  assert.ok(r.obligationSideOk);
});

test("C_trễ theo ngưỡng θ_trễ; nghĩa vụ commit sau t* không vào mẫu số nhưng vẫn nhận phân bổ", () => {
  const ledger: LedgerEvent[] = [
    { kind: "commit", channelId: C, a: 0n, b: 1n, t: 1 * S },
    { kind: "commit", channelId: C, a: 1n, b: 2n, t: 50 * S },
    { kind: "commit", channelId: C, a: 2n, b: 3n, t: 200 * S },  // sau t*
  ];
  const claims: ClaimDelta[] = [{ channelId: C, x: 0n, y: 3n, t: 210 * S, tx: "0xc" }];
  const r = labelObligations(ledger, claims, [{ channelId: C, t: 0, kind: "Deposited", balanceAfter: 10n, tx: "0xd" }],
    [{ channelId: C, known: true, balance: 10n, totalClaimed: 3n }], { tStar: 100 * S, H: 300 * S, thetaLateMs: 180 * S });
  assert.equal(r.totalObligated, 2n);
  assert.equal(r.totals["C_trễ"], 1n); // commit lúc 1 s, claim lúc 210 s > 180 s
  assert.equal(r.totals.C, 1n);
  assert.ok(r.flowSideOk);
});

test("phép kiểm phía dòng tiền bắt được delta không có nghĩa vụ tương ứng", () => {
  const ledger: LedgerEvent[] = [{ kind: "commit", channelId: C, a: 0n, b: 5n, t: 1 * S }];
  const claims: ClaimDelta[] = [{ channelId: C, x: 0n, y: 7n, t: 2 * S, tx: "0xc" }];
  const r = labelObligations(ledger, claims, [{ channelId: C, t: 0, kind: "Deposited", balanceAfter: 10n, tx: "0xd" }],
    [{ channelId: C, known: true, balance: 10n, totalClaimed: 7n }], { tStar: 10 * S, H: 20 * S, thetaLateMs: 60 * S });
  assert.equal(r.totals.C, 5n);
  assert.equal(r.flowSideOk, false);
  assert.deepEqual(r.flow[0].unallocated.map(u => [u.x, u.y]), [[5n, 7n]]);
});

// PH-03: claim gửi ở epoch 1 (tới 11) vào khối sau khi kho lùi về 6. Quy tắc 2b phân bổ phần delta mà epoch 2 không
// phủ cho epoch 1. Tổn thất thật là năm vị trí bị dùng lại (6, 11]; phép kiểm phía dòng tiền phải đạt.
const ph03 = (): LedgerEvent[] => [
  ...Array.from({ length: 11 }, (_, i) => ({ kind: "commit" as const, channelId: C, a: BigInt(i), b: BigInt(i + 1), t: (i + 1) * S })),
  { kind: "baseline", channelId: C, beta: 6n, t: 20 * S, cause: "observed" },
];
const ph03State = (tc: bigint) => [{ channelId: C, known: true, balance: 100n, totalClaimed: tc }];
const ph03Bal: BalanceEvent[] = [{ channelId: C, t: 0, kind: "Deposited", balanceAfter: 100n, tx: "0xd" }];

test("PH-03, claim cũ vào khối sau các commit mới: delta phủ epoch 2 trước, phần còn lại về epoch 1; F = năm vị trí bị dùng lại", () => {
  const ledger = [...ph03(), ...Array.from({ length: 5 }, (_, i) => ({ kind: "commit" as const, channelId: C, a: BigInt(6 + i), b: BigInt(7 + i), t: (21 + i) * S }))];
  const r = labelObligations(ledger, [{ channelId: C, x: 0n, y: 11n, t: 30 * S, tx: "0xa" }], ph03Bal, ph03State(11n),
    { tStar: 40 * S, H: 50 * S, thetaLateMs: 600 * S });
  assert.equal(r.totalObligated, 16n);
  assert.equal(r.totals.C, 11n);
  assert.equal(r.totals.F, 5n);
  assert.ok(r.obligationSideOk);
  assert.ok(r.flowSideOk, JSON.stringify(r.flow, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
  assert.deepEqual(r.segments.filter(s => s.label === "F").map(s => [s.epoch, s.a, s.b]), [[1, 6n, 7n], [1, 7n, 8n], [1, 8n, 9n], [1, 9n, 10n], [1, 10n, 11n]]);
});

test("PH-03, claim cũ vào khối trước các commit mới: cả epoch 1 là C; commit mới ở vị trí ≤ tc(H) là F (dùng lại), phần trên là Q", () => {
  const ledger = [...ph03(), ...Array.from({ length: 6 }, (_, i) => ({ kind: "commit" as const, channelId: C, a: BigInt(6 + i), b: BigInt(7 + i), t: (31 + i) * S }))];
  const r = labelObligations(ledger, [{ channelId: C, x: 0n, y: 11n, t: 30 * S, tx: "0xa" }], ph03Bal, ph03State(11n),
    { tStar: 40 * S, H: 50 * S, thetaLateMs: 600 * S });
  assert.equal(r.totals.C, 11n);
  assert.equal(r.totals.F, 5n);
  assert.equal(r.totals.Q, 1n);
  assert.ok(r.flowSideOk);
  assert.ok(r.segments.filter(s => s.label === "F").every(s => s.epoch === 2 && s.cause === "position-reused"));
});

// Timestamp khối làm tròn xuống tới giây: claim vào khối lúc 10,8 s theo đồng hồ máy mang timestamp 10 s, còn phí nó trả
// commit lúc 10,3 s.
const dep100: BalanceEvent[] = [{ channelId: C, t: 0, kind: "Deposited", balanceAfter: 100n, tx: "0xd" }];

test("commit cùng giây với khối chứa claim: không dung sai thì delta mồ côi, có dung sai thì là C", () => {
  const ledger: LedgerEvent[] = [{ kind: "commit", channelId: C, a: 0n, b: 1n, t: 10_300 }];
  const claims: ClaimDelta[] = [{ channelId: C, x: 0n, y: 1n, t: 10 * S, tx: "0xa" }];
  const at = [{ channelId: C, known: true, balance: 100n, totalClaimed: 1n }];
  const p = { tStar: 20 * S, H: 30 * S, thetaLateMs: 600 * S };
  const strict = labelObligations(ledger, claims, dep100, at, p);
  assert.equal(strict.flowSideOk, false);
  assert.equal(strict.totals.Q, 1n);
  const slack = labelObligations(ledger, claims, dep100, at, { ...p, tsSlackMs: 2000 });
  assert.ok(slack.flowSideOk);
  assert.equal(slack.totals.C, 1n);
});

test("epoch của claim tính theo mốc muộn nhất: voucher epoch 2 vào khối có timestamp trước lúc kho lùi", () => {
  // Epoch 1: (0, 2]. Kho lùi về 0 lúc 10,1 s, epoch 2 commit ba phí rồi claim (0, 3] vào khối lúc 10,9 s (timestamp 10 s).
  const ledger: LedgerEvent[] = [
    { kind: "commit", channelId: C, a: 0n, b: 1n, t: 1 * S },
    { kind: "commit", channelId: C, a: 1n, b: 2n, t: 2 * S },
    { kind: "baseline", channelId: C, beta: 0n, t: 10_100, cause: "recreated" },
    { kind: "commit", channelId: C, a: 0n, b: 1n, t: 10_100 },
    { kind: "commit", channelId: C, a: 1n, b: 2n, t: 10_300 },
    { kind: "commit", channelId: C, a: 2n, b: 3n, t: 10_500 },
  ];
  const claims: ClaimDelta[] = [{ channelId: C, x: 0n, y: 3n, t: 10 * S, tx: "0xa" }];
  const at = [{ channelId: C, known: true, balance: 100n, totalClaimed: 3n }];
  const p = { tStar: 20 * S, H: 30 * S, thetaLateMs: 600 * S };
  assert.equal(labelObligations(ledger, claims, dep100, at, p).flowSideOk, false);
  const r = labelObligations(ledger, claims, dep100, at, { ...p, tsSlackMs: 2000 });
  assert.ok(r.flowSideOk, JSON.stringify(r.flow, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
  assert.equal(r.totals.C, 3n);
  assert.equal(r.totals.F, 2n);
  assert.ok(r.segments.filter(s => s.label === "C").every(s => s.epoch === 2));
});

test("PH-03 với dung sai: commit mới trong cửa sổ dung sai đổi nghĩa vụ nhận C, không đổi tổng C và F", () => {
  // Hai commit mới của epoch 2 rơi trong 2 s sau timestamp của khối chứa claim cũ, ba commit sau đó.
  const ledger = [...ph03(), ...[30_500, 31_500, 32_500, 33_500, 34_500].map((t, i) => ({ kind: "commit" as const, channelId: C, a: BigInt(6 + i), b: BigInt(7 + i), t }))];
  const claims: ClaimDelta[] = [{ channelId: C, x: 0n, y: 11n, t: 30 * S, tx: "0xa" }];
  const p = { tStar: 40 * S, H: 50 * S, thetaLateMs: 600 * S };
  const strict = labelObligations(ledger, claims, ph03Bal, ph03State(11n), p);
  const slack = labelObligations(ledger, claims, ph03Bal, ph03State(11n), { ...p, tsSlackMs: 2000 });
  for (const r of [strict, slack]) {
    assert.ok(r.flowSideOk);
    assert.ok(r.obligationSideOk);
    assert.equal(r.totals.C, 11n);
    assert.equal(r.totals.F, 5n);
  }
  assert.deepEqual(slack.segments.filter(s => s.label === "C" && s.epoch === 2).map(s => [s.a, s.b]), [[6n, 7n], [7n, 8n]]);
});

test("không có lần đặt lại baseline: phần chưa claim dưới tc(H) không bị gắn F", () => {
  const ledger: LedgerEvent[] = [{ kind: "commit", channelId: C, a: 0n, b: 5n, t: 1 * S }];
  const r = labelObligations(ledger, [], ph03Bal, ph03State(5n), { tStar: 10 * S, H: 20 * S, thetaLateMs: 600 * S });
  assert.equal(r.totals.F, 0n);
  assert.equal(r.totals.Q, 5n);
});
