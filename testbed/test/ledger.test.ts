// Kiểm harness/ledger.ts trên chuỗi quan sát thật của results/manual/2026-10-29-observe-B0/truth-observe.jsonl
// (B0: hai request, merchant khởi động lại, hai request nữa) và trên ca lùi kho do harness ghi.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLedger, type Observation } from "../harness/ledger.js";
import { labelObligations } from "../oracle/label.js";

const C = "0x8c50";
const obs = (t: number, prev: string | null, next: string | null): Observation => ({ t, channelId: C, prev, next, status: "updated" });

// Chép từ truth-observe.jsonl của lượt quan sát (t rút gọn).
const OBSERVED: Observation[] = [
  obs(100, null, "0"), obs(102, "0", "1000"), obs(103, "1000", "1000"), obs(104, "1000", "2000"),
  // merchant B0 khởi động lại: kho mất, SDK tạo lại bản ghi từ totalClaimed = 0 trên chuỗi
  obs(200, null, "0"), obs(201, "0", "1000"), obs(202, "1000", "1000"), obs(203, "1000", "2000"),
];

test("B0 khởi động lại: tạo lại bản ghi từ 0 đóng epoch 1; đoạn (0, 2000] được dùng lại ở epoch 2", () => {
  const ledger = buildLedger(OBSERVED);
  assert.deepEqual(ledger.map(e => e.kind === "commit" ? ["commit", e.a, e.b] : ["baseline", e.beta, e.cause]), [
    ["commit", 0n, 1000n], ["commit", 1000n, 2000n],
    ["baseline", 0n, "recreated"],
    ["commit", 0n, 1000n], ["commit", 1000n, 2000n],
  ]);
  // Claim (0, 2000] sau khi khởi động lại thuộc epoch 2; phần của epoch 1 thành F.
  const r = labelObligations(ledger, [{ channelId: C, x: 0n, y: 2000n, t: 300, tx: "0xc" }],
    [{ channelId: C, t: 0, kind: "Deposited", balanceAfter: 10_000n, tx: "0xd" }],
    [{ channelId: C, known: true, balance: 10_000n, totalClaimed: 2000n }], { tStar: 250, H: 400, thetaLateMs: 1000 });
  assert.equal(r.totals.F, 2000n);
  assert.equal(r.totals.C, 2000n);
  assert.ok(r.obligationSideOk);
  assert.ok(r.flowSideOk);
});

test("lần ghi giữ chỗ (prev = next) và lần tạo bản ghi đầu tiên không sinh sự kiện", () => {
  assert.deepEqual(buildLedger([obs(1, null, "0"), obs(2, "0", "0")]), []);
});

test("SDK 2.32: lần ghi tạo bản ghi mang luôn phí đầu tiên (prev = null, next = 1000) là commit (0, 1000]", () => {
  const ledger = buildLedger([obs(1, null, "1000"), obs(2, "1000", "2000")]);
  assert.deepEqual(ledger.map(e => e.kind === "commit" ? ["commit", e.a, e.b, e.t] : ["baseline", e.beta]), [
    ["commit", 0n, 1000n, 1], ["commit", 1000n, 2000n, 2],
  ]);
});

test("bản ghi bị tạo lại sau khi kênh đã có commit vẫn là baseline, kể cả khi next > 0", () => {
  const ledger = buildLedger([obs(1, null, "1000"), obs(2, "1000", "2000"), obs(5, null, "1000"), obs(6, "1000", "2000")]);
  assert.deepEqual(ledger.map(e => e.kind === "commit" ? ["commit", e.a, e.b] : ["baseline", e.beta, e.cause]), [
    ["commit", 0n, 1000n], ["commit", 1000n, 2000n], ["baseline", 1000n, "recreated"], ["commit", 1000n, 2000n],
  ]);
});

test("lùi kho do harness ghi: baseline đúng lúc lùi, không ghi trùng khi quan sát sau đó thấy prev thấp", () => {
  const ledger = buildLedger(
    [obs(1, null, "0"), obs(2, "0", "1000"), obs(3, "1000", "2000"), obs(10, "1000", "1500")],
    [{ t: 5, channelId: C, beta: 1000n, cause: "f3" }],
  );
  assert.deepEqual(ledger.map(e => e.kind === "commit" ? ["commit", e.a, e.b, e.t] : ["baseline", e.beta, e.cause, e.t]), [
    ["commit", 0n, 1000n, 2], ["commit", 1000n, 2000n, 3], ["baseline", 1000n, "f3", 5], ["commit", 1000n, 1500n, 10],
  ]);
});

test("lùi kho không qua harness: baseline 'observed' ở lần quan sát đầu tiên thấy prev thấp hơn mốc đã commit", () => {
  const ledger = buildLedger([obs(1, null, "0"), obs(2, "0", "1000"), obs(3, "1000", "2000"), obs(9, "1000", "1500")]);
  assert.deepEqual(ledger.filter(e => e.kind === "baseline").map(e => [e.t, (e as { beta: bigint }).beta, (e as { cause: string }).cause]),
    [[9, 1000n, "observed"]]);
});
