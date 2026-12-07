import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ChainWatch } from "../mechanisms/chain-watch.js";
import { queueTiming } from "../harness/queue-timing.js";

test("phản ứng khi worker rảnh và hàng gấp chưa từng gửi tới chân trời", () => {
  const trace = [
    { event: "queue-monitor-start", atMs: 0 },
    { event: "queue-state", atMs: 0, urgent: [], occupied: true },
    { event: "queue-state", atMs: 10, urgent: ["a", "b"], occupied: true },
    { event: "queue-state", atMs: 2000, urgent: ["a", "b"], occupied: false },
    { event: "claim-mark", claimId: "m", sMarkMs: 2250, rows: [{ id: "a", urgent: true }] },
    { event: "queue-state", atMs: 2250, urgent: ["b"], occupied: true },
    { event: "submit", claimId: "m", rows: [{ id: "a", urgent: true }] },
    { event: "queue-state", atMs: 4000, urgent: ["b"], occupied: false },
  ];
  const result = queueTiming(trace, 5001);
  assert.equal(result.measured, true);
  assert.equal(result.maxMs, 1001);
  assert.equal(result.intervals, 2);
  assert.equal(result.neverMarked, 1);
  assert.deepEqual(result.neverSubmitted.map(e => e.channelId), ["b"]);
  assert.equal(queueTiming(trace, undefined).measured, false);
});

test("khoảng rảnh dừng ở mốc (W) hạ đích: hàng lỡ trong vòng Δ trước mốc không thành phản ứng chậm", () => {
  const start = [{ event: "queue-monitor-start", atMs: 0 }, { event: "queue-state", atMs: 0, urgent: [], sendByMs: [], occupied: false }];
  // Hàng ghi ở 1 000, mốc 1 200, worker không chọn kịp và hàng còn chờ tới chân trời: phản ứng đo được 200 ms.
  const missed = queueTiming([...start, { event: "queue-state", atMs: 1000, urgent: ["a"], sendByMs: [1200], occupied: false }], 60_000);
  assert.equal(missed.maxMs, 200);
  assert.equal(missed.neverMarked, 1);
  // Mốc còn xa thì worker rảnh 5 s vẫn là phản ứng chậm.
  const slow = queueTiming([...start, { event: "queue-state", atMs: 1000, urgent: ["a"], sendByMs: [90_000], occupied: false },
    { event: "claim-mark", claimId: "m", sMarkMs: 6000, rows: [{ id: "a", urgent: true }] }], 60_000);
  assert.equal(slow.maxMs, 5000);
  // Hàng thứ hai tới khi hàng đầu đã qua mốc: khoảng rảnh mới, không cộng dồn.
  const two = queueTiming([...start, { event: "queue-state", atMs: 1000, urgent: ["a"], sendByMs: [1200], occupied: false },
    { event: "queue-state", atMs: 9000, urgent: ["a", "b"], sendByMs: [1200, 50_000], occupied: false },
    { event: "claim-mark", claimId: "m", sMarkMs: 9300, rows: [{ id: "b", urgent: true }] }], 60_000);
  assert.equal(two.maxMs, 300);
  assert.equal(two.intervals, 2);
  // Hàng tới sau mốc của chính nó: không có khoảng rảnh nào.
  const late = queueTiming([...start, { event: "queue-state", atMs: 5000, urgent: ["a"], sendByMs: [1200], occupied: false }], 60_000);
  assert.equal(late.maxMs, 0);
  // Log không có mốc (đích không bị hạ) giữ cách tính cũ.
  assert.equal(queueTiming([...start, { event: "queue-state", atMs: 1000, urgent: ["a"], sendByMs: [null], occupied: false }], 4000).maxMs, 3000);
});

const tx = `0x${"12".repeat(32)}` as const;
const withdrawTx = `0x${"98".repeat(32)}` as const;
const channelId = `0x${"ab".repeat(32)}` as const;
const claimId = "claim-1";
const testbed = fileURLToPath(new URL("../", import.meta.url));

function verdictFor(t: TestContext, options: { config?: string; sSendMs?: number; oMs?: number; h?: string; pending?: boolean; withdraw?: boolean;
  noGasInSnapshot?: boolean; facilitatorReceipt?: boolean; archived?: boolean; reactionMs?: number; extraHeldClaim?: boolean;
  sendByMs?: number; gateDelta?: number; outage?: boolean; clearedAfter?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), "x402guard-timing-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const json = (name: string, value: object) => writeFileSync(join(dir, name), JSON.stringify(value));
  const jsonl = (name: string, rows: object[]) => writeFileSync(join(dir, name), rows.map(row => JSON.stringify(row)).join("\n"));
  json("manifest.json", { id: "test", status: "completed", ports: { merchant: 3100, facilitator: 3301, proxy: 3300 },
    policy: options.reactionMs === undefined ? undefined : { protections: {}, queue: { delta: options.gateDelta ?? 1 }, reactionBoundS: 1 },
    env: { XG_LMAX: "2", XG_TAU: "5", XG_M: "60" } });
  json("spec.json", { scenario: "benign", config: options.config ?? "ENGINE:CM", profile: "fast", seed: 1 });
  json("oracle-params.json", { startBlock: 6, endBlock: 8 });
  const events = options.pending ? [] : [{ eventName: "Claimed", blockNumber: "7", logIndex: 0, transactionHash: tx, ts: 3,
    args: { channelId, newTotalClaimed: "1" } }];
  jsonl("chain-events.jsonl", options.withdraw ? [...events, { eventName: "WithdrawInitiated", blockNumber: "7", logIndex: 1,
    transactionHash: withdrawTx, ts: 3, args: { channelId, amount: "1", finalizeAfter: "903" } }] : events);
  jsonl("txs.jsonl", options.pending ? [] : [{ hash: tx, block: "7", gasUsed: options.noGasInSnapshot ? null : "21000",
    effectiveGasPrice: options.noGasInSnapshot ? null : "1", status: "success" }]);
  if (!options.config) jsonl("engine-3100.jsonl", [
    ...(options.reactionMs === undefined ? [] : [
      { event: "queue-monitor-start", atMs: 0 },
      { event: "queue-state", atMs: 0, urgent: [channelId], ...(options.sendByMs === undefined ? {} : { sendByMs: [options.sendByMs] }), occupied: false },
      { event: "queue-state", atMs: options.reactionMs, urgent: [], occupied: false },
    ]),
    { event: "claim-mark", claimId, sMarkMs: 1000, h: "6" },
    { event: "claim-observed", claimId, tx, oMs: options.oMs, h: options.h ?? "7", block: "7", blockTs: 3 },
  ]);
  jsonl("facilitator-3301.jsonl", [
    { event: "claim-send", claimId, tx, sSendMs: options.sSendMs },
    { event: "claim-broadcast", claimId, tx },
    { event: "settle", type: "claim", transaction: tx, errorReason: options.pending ? "settlement_pending" : undefined },
    ...(options.facilitatorReceipt ? [{ event: "claim-receipt", claimId, tx, block: "7", status: "success", gasUsed: "25000", effectiveGasPrice: "3" }] : []),
  ]);
  // Proxy ghi "received" lúc nhận request của worker, "forward" sau khi chuyển tiếp; hai sự kiện cùng idx.
  jsonl("proxy-facilitator-3300.jsonl", [
    ...(options.extraHeldClaim ? [{ event: "withheld", op: "settle", type: "claim", idx: 0, claimId: "held-claim" }] : []),
    ...(options.sSendMs === undefined ? [] : [{ event: "received", op: "settle", type: "claim", idx: 0, ts: options.sSendMs }]),
    { event: "forward", op: "settle", type: "claim", idx: 0, tx, success: !options.pending, ms: 20,
      ...(options.clearedAfter ? { ts: (options.sSendMs ?? 0) + 20 } : {}) },
    // Lệnh clear của proxy đặt lại idx: một request sau đó cũng mang idx 0 nhưng tới sau lần forward này.
    ...(options.clearedAfter ? [{ event: "received", op: "settle", type: "claim", idx: 0, ts: 9000 }] : []),
    ...(options.outage ? [{ event: "forward", op: "settle", type: "claim", idx: 1, status: 502, fault: "error502" }] : []),
  ]);
  if (options.outage) json("scenario.json", { outage: { startMs: 0, endMs: 1 } });
  if (options.archived) json("verdict.json", { legacy: true });
  execFileSync(process.execPath, ["--import", "tsx", "harness/verdict.ts", dir], { cwd: testbed });
  if (options.archived) assert.deepEqual(JSON.parse(readFileSync(join(dir, "verdict.json"), "utf8")), { legacy: true });
  return JSON.parse(readFileSync(join(dir, options.archived ? "verdict-v3.json" : "verdict.json"), "utf8"));
}

test("verdict xét biên Δ và claim bị giữ chưa có hash", t => {
  const options = { oMs: 2500, sSendMs: 1300 };
  assert.equal(verdictFor(t, { ...options, reactionMs: 1000 }).classification, "in-assumption");
  assert.equal(verdictFor(t, { ...options, reactionMs: 1001 }).classification, "out-of-assumption");
  // Hàng lỡ mốc (W) trong vòng Δ: lượt vẫn trong giả định, nên P2 > 0 ở đó là phản ví dụ.
  assert.equal(verdictFor(t, { ...options, reactionMs: 40_000, sendByMs: 300 }).classification, "in-assumption");
  // CM-noDelta: khe của cổng là L, cận phản ứng của môi trường vẫn là 1 s.
  assert.equal(verdictFor(t, { ...options, reactionMs: 900, gateDelta: 0 }).classification, "in-assumption");
  assert.equal(verdictFor(t, { ...options, outage: true, reactionMs: 900 }).classification, "out-of-assumption");
  const held = verdictFor(t, { ...options, reactionMs: 1000, extraHeldClaim: true });
  assert.equal(held.classification, "inconclusive");
  assert.equal(held.assumptions.g4Holds, null);
});

for (const { name, oMs, h, expected } of [
  { name: "tại cận", oMs: 3000, expected: "in-assumption" },
  { name: "quá cận", oMs: 3001, expected: "out-of-assumption" },
  { name: "thiếu o", expected: "inconclusive" },
  { name: "lát cắt cũ", oMs: 2500, h: "6", expected: "inconclusive" },
]) {
  test(`L_eff của Engine khi ${name}`, t => {
    const verdict = verdictFor(t, { oMs, h, sSendMs: 1300 });
    assert.equal(verdict.classification, expected);
    assert.equal(verdict.assumptions.g4Definition, "L_eff");
    assert.equal(verdict.assumptions.tauMaxMs, "not-applicable");
    assert.equal(verdict.claimTiming[0].sSendMs, 1300);
    assert.equal(verdict.claimTiming[0].blockTs, 3);
    assert.equal(verdict.claimTiming[0].lEffMs, oMs === undefined || h === "6" ? null : oMs - 1000);
  });
}

for (const { config, sSendMs, pending, name, expected } of [
  { config: "B1", sSendMs: 1000, name: "tại cận", expected: "in-assumption" },
  { config: "B3a", sSendMs: 999, name: "quá cận", expected: "out-of-assumption" },
  { config: "B3a", pending: true, name: "chưa vào khối", expected: "out-of-assumption" },
  { config: "B1", name: "thiếu mốc phát", expected: "inconclusive" },
]) {
  test(`G4_env của ${config} khi ${name}`, t => {
    const verdict = verdictFor(t, { config, sSendMs, pending, withdraw: true });
    assert.equal(verdict.classification, expected);
    assert.equal(verdict.assumptions.g4Definition, "G4_env");
    assert.equal(verdict.assumptions.tauHolds, "not-applicable");
    assert.equal(verdict.claimTiming[0].sMarkMs, null);
    assert.equal(verdict.claimTiming[0].lEffMs, null);
    assert.equal(verdict.claimTiming[0].g4EnvMs, sSendMs === undefined ? null : 3000 - sSendMs);
    assert.equal(verdict.claimTiming[0].landing, pending ? "not-landed" : "landed");
  });
}

test("G4_env ghép received với forward theo thời gian khi idx của proxy lặp lại sau lệnh clear", t => {
  const verdict = verdictFor(t, { config: "B1", sSendMs: 1000, withdraw: true, clearedAfter: true });
  assert.equal(verdict.claimTiming[0].g4EnvMs, 2000);
  assert.equal(verdict.classification, "in-assumption");
});

test("watcher đợi h bao phủ receipt và ghi τ_obs từ khối của lệnh rút", async t => {
  const log: Record<string, unknown>[] = [];
  let head = 6n;
  const watch = new ChainWatch("http://127.0.0.1:1", 60_000, e => log.push(e));
  t.after(() => watch.stop());
  Object.assign(watch.client, {
    getBlockNumber: async () => head,
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: blockNumber + 1000n }),
    getTransactionReceipt: async () => ({ blockNumber: 7n, status: "success" }),
    getLogs: async ({ fromBlock }: { fromBlock: bigint }) => fromBlock <= 7n && head === 7n ? [
      { eventName: "WithdrawInitiated", transactionHash: withdrawTx, blockNumber: 7n, logIndex: 1,
        args: { channelId, amount: 1n, finalizeAfter: 1907n } },
      { eventName: "Claimed", transactionHash: tx, blockNumber: 7n, logIndex: 0, args: { channelId, newTotalClaimed: 42n } },
    ] : [],
  });
  await watch.start(6n);
  let observed = false;
  const receipt = watch.observeClaim(tx).then(value => { observed = true; return value; });
  await setImmediate();
  assert.equal(observed, false);
  assert.equal(watch.get(channelId).tc, 0n);
  head = 7n;
  await watch.poll();
  assert.deepEqual(await receipt, { block: 7n, blockTs: 1007, status: "success" });
  assert.equal(watch.get(channelId).tc, 42n);
  const withdraw = log.find(e => e.event === "withdraw-seen");
  assert.ok(withdraw);
  assert.equal(withdraw.h, 7n);
  assert.equal(withdraw.tx, withdrawTx);
  assert.equal(withdraw.logIndex, 1);
  assert.equal(withdraw.tauObsMs, Number(withdraw.seenAtMs) - Number(withdraw.blockTs) * 1000);
});

test("phân tích lại lấy gas từ receipt của facilitator khi snapshot thiếu gas", t => {
  const verdict = verdictFor(t, { noGasInSnapshot: true, facilitatorReceipt: true, archived: true });
  assert.equal(verdict.claims.gasUsed, "25000");
  assert.equal(verdict.claims.gasWei, "75000");
  assert.equal(verdict.claims.missingReceipts, 0);
});

test("thiếu receipt vẫn giữ gas null và ghi lý do theo giao dịch", t => {
  const verdict = verdictFor(t, { noGasInSnapshot: true });
  assert.equal(verdict.claims.gasUsed, null);
  assert.equal(verdict.claims.gasWei, null);
  assert.equal(verdict.claims.missingReceipts, 1);
  assert.deepEqual(verdict.claims.receiptIssues, [{ tx, reason: "receipt-not-recorded" }]);
});
