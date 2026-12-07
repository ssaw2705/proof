// Một test cho mỗi dòng của bảng rule (docs/research/09_proofs.md mục 2): hành vi khi rule
// bật (CM), và hành vi đổi đúng như dự đoán khi bật công tắc ablation tương ứng. Dùng đúng đối tượng chính sách mà
// testbed chạy (mechanisms/policies.ts); công thức ở queue.ts, phần engine dùng chuỗi giả lập như protections.test.ts.
// Đơn vị của vector hàng đợi như mô hình: L = m = 1, D = 5, mỗi phí một đơn vị.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Channel, ChannelStorage } from "@x402/evm/batch-settlement/server";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

// Một suất theo 09 Bổ đề 5-Δ: (87 − 5 − 60 − 11)/11 = 1.
Object.assign(process.env, { XG_LMAX: "10", XG_M: "60", XG_TAU: "5", XG_D: "87", XG_B: "1" });
const { ChainWatch } = await import("../mechanisms/chain-watch.js");
const { countedRowFailures, Engine, signatureOnlyFor } = await import("../mechanisms/engine.js");
const { ablationsOf, policy } = await import("../mechanisms/policies.js");
const { admit, key, nMax, selectBatch, target } = await import("../mechanisms/queue.js");
const { RecoveryState } = await import("../mechanisms/recovery-state.js");
const { storageOptions } = await import("../merchant/configs/ENGINE.js");
type Chan = import("../mechanisms/queue.js").Chan;
type QueueParams = import("../mechanisms/queue.js").QueueParams;

const P: QueueParams = { L: 1, m: 1, B: 1, D: 5, tauObs: 0, rX: 0, keyMode: "exposed" };
const chan = (id: string, o: Partial<Chan> = {}): Chan => ({
  id, cls: "F", ch: 0n, chc: 0n, tc: 0n, bal: 3n, w: 3n, d: 5, seen: true, fl: 0n, quarantined: false, ...o,
});
const gate = (name: string) => policy(name).gate!;

test("5-Δ: capacity và fast dùng L + 1, W vẫn dùng L tại dấu bằng", () => {
  const q = policy("CM").queue;
  assert.equal(nMax({ ...q, L: 30, B: 1, D: 900, m: 60, tauObs: 5 }), 25);
  assert.equal(nMax({ ...q, L: 10, B: 25, D: 900, m: 60, tauObs: 5 }), 1850);
  const c = chan("a", { d: 100, bal: 8n, w: 4n, ch: 7n, chc: 7n });
  assert.equal(target(c, 30, { ...q, L: 10, m: 60 }, "durable"), 7n);
  assert.equal(target(c, 30.001, { ...q, L: 10, m: 60 }, "durable"), 4n);
});

test("khe DBF của hàng đứng sau dùng cùng cận phản ứng", () => {
  const a = chan("a", { d: 100 }), b = chan("b", { d: 101, ch: 1n, chc: 1n });
  const p = { ...policy("CM").queue, L: 10, m: 60, B: 1 };
  const r = admit([a, b], { c: a, b: 1n, price: 1n, extraBalance: 0n, now: 20 }, p, { ...gate("CM"), counter: false });
  assert.deepEqual(r, { ok: false, reason: "withdrawal-time", detail: { y: "b", lhs: 102, d: 101 } });
});

test("baseline engine v3: quyết định cổng và các hàng của lô", () => {
  const a = chan("a", { cls: "X", ch: 2n, chc: 2n, bal: 2n, w: 0n, d: undefined, seen: false });
  const b = chan("b", { ch: 4n, chc: 4n, bal: 3n, w: 1n, d: 200 });
  const c = chan("c", { ch: 1n, chc: 1n, bal: 4n, w: 2n, d: 180 });
  for (const [name, expected] of Object.entries({
    B2: ["c:1", "b:4"], B3b: ["a:2"], B4: ["a:2", "b:4"], B4q: ["a:2", "b:4"], B5: ["c:1", "b:3"],
  })) {
    const p = policy(name);
    assert.equal(p.protections, undefined, name);
    const all = [a, b, c];
    const decisions = [0, 170].map(now => p.gate ? admit(all, { c, b: 2n, extraBalance: 0n, price: 1n, now }, p.queue, p.gate).ok : true);
    assert.deepEqual(decisions, name === "B2" || name === "B5" ? [true, false] : [true, true], name);
    const rows = selectBatch(all, 170, p.queue, { ...p.worker, B: name === "B3b" ? 1 : 2 });
    assert.deepEqual(rows.map(r => `${r.id}:${r.target}`), expected, name);
  }
});

test("mã ablation của từng cấu hình: CM không tắt gì, mỗi ablation tắt đúng một mệnh đề", () => {
  assert.deepEqual(ablationsOf(policy("CM")), []);
  assert.deepEqual(ablationsOf(policy("CM-E2")), []);
  const one: Record<string, string> = { "CM-per": "T-time:per", "CM-perM60": "T-time:per+60", "CM-noamt": "T-amount", "CM-nocnt": "N",
    "CM-edf": "W-key:edf-all", "CM-nosr16": "W-target:cap-bal", "CM-noE": "E", "CM-noK": "K", "CM-noV": "V:NONE", "CM-noA": "A",
    "CM-noSprime": "S'", "CM-noR": "R", "CM-noBind": "T-bind", "CM-noDelta": "Delta" };
  for (const [name, off] of Object.entries(one)) assert.deepEqual(ablationsOf(policy(name)), [off], name);
  assert.equal(ablationsOf(policy("B5")), null);
  for (const name of ["CM", "CM-E2", "CM-noDelta", "CM-noBind", "CM-perM60"]) assert.equal(policy(name).reactionBoundS, 1, name);
  assert.equal(policy("B5").reactionBoundS, undefined);
});

test("CM-noDelta: khe bằng L ở DBF và (N), nhận tới T = d − m − L; CM dừng trước đó 1 s", () => {
  const q = { L: 10, B: 25, D: 900, m: 60, tauObs: 5 };
  const c = chan("a", { d: 1000, bal: 5n, w: 5n });
  const ok = (name: string, now: number) => admit([c], { c, b: 1n, extraBalance: 0n, price: 1n, now }, { ...policy(name).queue, ...q }, gate(name)).ok;
  assert.equal(nMax({ ...policy("CM-noDelta").queue, ...q }), 2050);
  assert.deepEqual([928.9, 929, 929.9, 930].map(now => ok("CM", now)), [true, false, false, false]);
  assert.deepEqual([928.9, 929, 929.9, 930].map(now => ok("CM-noDelta", now)), [true, true, true, false]);
});

test("giữ chỗ của kênh khác: DBF của CM không tính, DBF của CM-noBind có tính", () => {
  const a = chan("a", { d: 100, bal: 5n, w: 5n }), b = chan("b", { d: 101, bal: 5n, w: 5n, ch: 1n, chc: 0n });
  const p = { ...policy("CM").queue, L: 10, m: 60, B: 1 };
  const ok = (name: string) => admit([a, b], { c: a, b: 1n, price: 1n, extraBalance: 0n, now: 20 }, p, { ...gate(name), counter: false }).ok;
  assert.equal(ok("CM"), true);
  assert.equal(ok("CM-noBind"), false);
});

// ---------- (E) ----------
test("(E): CM ghi kho có fsync trước phản hồi; CM-noE ghi trễ; baseline engine giữ kho SDK", () => {
  assert.deepEqual(storageOptions(policy("CM")), { durable: true, deferWriteMs: 0 });
  assert.deepEqual(storageOptions(policy("CM-noE")), { durable: true, deferWriteMs: 3000 });
  assert.deepEqual(storageOptions(policy("B5")), { durable: false, deferWriteMs: 0 });
});

// ---------- (K) ----------
// Phần bước ghi của (K) với request nạp (phí chỉ ghi khi h thấy khoản nạp; CM-noK bỏ bước này) ở protections.test.ts.
test("(K) ở cổng nhận: CM chỉ nhận phí trong số dư đã xác nhận cộng khoản nạp đi kèm request", () => {
  const c = chan("c", { bal: 3n, w: 0n, d: undefined, seen: false, ch: 3n, chc: 3n });
  assert.deepEqual(admit([c], { c, b: 4n, extraBalance: 0n, price: 1n, now: 0 }, P, gate("CM")), { ok: false, reason: "exceeds-balance" });
  assert.equal(admit([c], { c, b: 4n, extraBalance: 1n, price: 1n, now: 0 }, P, gate("CM")).ok, true);
});

// ---------- (T) ----------
test("(T) chế độ thời gian: CM (DBF) chỉ nhận kênh đầu của họ (b1); CM-per nhận cả ba", () => {
  const run = (name: string) => {
    let all = [chan("c1"), chan("c2"), chan("c3")];
    const accepted: string[] = [];
    for (const id of ["c3", "c2", "c1"]) {
      const c = all.find(x => x.id === id)!;
      if (admit(all, { c, b: c.ch + 1n, extraBalance: 0n, price: 1n, now: 2 }, P, gate(name)).ok) {
        accepted.push(id);
        all = all.map(x => (x.id === id ? { ...x, ch: x.ch + 1n, chc: x.chc + 1n } : x));
      }
    }
    return accepted;
  };
  assert.deepEqual(run("CM"), ["c3"]);
  assert.deepEqual(run("CM-per"), ["c3", "c2", "c1"]);
});

test("(T) chế độ lượng: CM nhận phí an toàn sát hạn; CM-noamt đòi phép kiểm thời gian và từ chối", () => {
  const c = chan("c", { bal: 5n, w: 1n, ch: 2n, chc: 2n });
  assert.deepEqual(admit([c], { c, b: 3n, extraBalance: 0n, price: 1n, now: 4.5 }, P, gate("CM")), { ok: true, mode: "amount" });
  const r = admit([c], { c, b: 3n, extraBalance: 0n, price: 1n, now: 4.5 }, P, gate("CM-noamt"));
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.reason, "withdrawal-time", "nhãn theo phép kiểm thời gian, không trùng nhãn ngưỡng hằng của B2/B5");
  assert.equal((admit([c], { c, b: 3n, extraBalance: 0n, price: 1n, now: 4.5 }, P, gate("B5")) as { reason?: string }).reason, "withdrawal-margin");
});

// ---------- (N) ----------
test("(N): n đếm mọi kênh có U_fin > 0, kể cả kênh đã cách ly (09 mục 2)", () => {
  const busy = [1, 2].map(i => chan(`b${i}`, { w: 0n, d: undefined, seen: false, ch: 1n, chc: 1n }));
  const quarantined = chan("q", { w: 0n, d: undefined, seen: false, ch: 1n, chc: 1n, quarantined: true });
  const fresh = chan("n", { w: 0n, d: undefined, seen: false });
  assert.deepEqual(admit([...busy, quarantined, fresh], { c: fresh, b: 1n, extraBalance: 0n, price: 1n, now: 0 }, P, gate("CM")), { ok: false, reason: "capacity" });
});

test("(N): CM chặn kênh mới thứ N_max + 1; CM-nocnt nhận", () => {
  const busy = [1, 2, 3].map(i => chan(`b${i}`, { w: 0n, d: undefined, seen: false, ch: 1n, chc: 1n }));
  const fresh = chan("n", { w: 0n, d: undefined, seen: false });
  const req = { c: fresh, b: 1n, extraBalance: 0n, price: 1n, now: 0 };
  assert.deepEqual(admit([...busy, fresh], req, P, gate("CM")), { ok: false, reason: "capacity" });
  assert.equal(admit([...busy, fresh], req, P, gate("CM-nocnt")).ok, true);
});

// ---------- (W) ----------
test("(W) khóa: CM ưu tiên kênh còn phí lộ; CM-edf ưu tiên kênh đang rút có hạn sớm dù phí đã an toàn", () => {
  const safe = chan("a1", { bal: 5n, w: 1n, ch: 2n, chc: 2n });
  const victim = chan("c2", { bal: 1n, w: 1n, ch: 1n, chc: 1n });
  const pick = (name: string) => {
    const w = policy(name).worker;
    return selectBatch([safe, victim], 0, { ...P, keyMode: w.keyMode }, { ...w, B: 1 })[0].id;
  };
  assert.equal(key(safe, policy("CM").worker.keyMode), Infinity);
  assert.equal(pick("CM"), "c2");
  assert.equal(pick("CM-edf"), "a1");
});

test("(W) đích: CM hạ đích về bal − w khi s_mark + L > d − m; CM-nosr16 giữ min(ch, bal)", () => {
  const c = chan("c", { bal: 10n, w: 4n, ch: 9n, chc: 9n, d: 100 });
  const p = { ...P, L: 10, m: 5 };
  assert.equal(target(c, 86, p, policy("CM").worker.targetRule), 6n);
  assert.equal(target(c, 86, p, policy("CM-nosr16").worker.targetRule), 9n);
  assert.equal(target(c, 80, p, policy("CM").worker.targetRule), 9n);
});

test("(W) XLOW: giao dịch có hàng gấp không chứa hàng lớp X, kể cả với khóa EDF của CM-edf", () => {
  const urgent = chan("a", { ch: 1n, chc: 1n });
  const x = chan("b", { cls: "X", w: 0n, d: undefined, seen: false, ch: 1n, chc: 1n, bal: 5n });
  for (const name of ["CM", "CM-edf"]) {
    const w = policy(name).worker;
    const rows = selectBatch([urgent, x], 0, { ...P, keyMode: w.keyMode }, { ...w, B: 3 });
    assert.deepEqual(rows.map(r => r.id), ["a"], name);
  }
});

// ---------- (V) ----------
test("(V): CM giới hạn U_fin lớp X theo cap và Γ_X; CM-noV không giới hạn", () => {
  const g = { ...gate("CM"), cap: 2n, gammaX: 3n };
  const x1 = chan("x1", { cls: "X", w: 0n, d: undefined, seen: false, ch: 2n, chc: 2n, bal: 10n });
  const x2 = chan("x2", { cls: "X", w: 0n, d: undefined, seen: false, bal: 10n });
  assert.deepEqual(admit([x1, x2], { c: x1, b: 3n, extraBalance: 0n, price: 1n, now: 0 }, P, g), { ok: false, reason: "class-x-cap" });
  assert.deepEqual(admit([x1, x2], { c: x2, b: 2n, extraBalance: 0n, price: 1n, now: 0 }, P, g), { ok: false, reason: "class-x-gamma" });
  assert.equal(admit([x1, x2], { c: x2, b: 1n, extraBalance: 0n, price: 1n, now: 0 }, P, g).ok, true);
  const off = { ...gate("CM-noV"), cap: 2n, gammaX: 3n };
  assert.equal(admit([x1, x2], { c: x1, b: 3n, extraBalance: 0n, price: 1n, now: 0 }, P, off).ok, true);
});

// ---------- (A) ----------
test("(A): CM chỉ tính lỗi chữ ký vào k_q; CM-noA và baseline B4q tính mọi lỗi hàng", () => {
  const failed = [{ id: "s", kind: "signature" as const }, { id: "b", kind: "balance" as const }];
  assert.deepEqual(countedRowFailures(failed, signatureOnlyFor(policy("CM"))), ["s"]);
  assert.deepEqual(countedRowFailures(failed, signatureOnlyFor(policy("CM-noA"))), ["s", "b"]);
  assert.deepEqual(countedRowFailures(failed, signatureOnlyFor(policy("B4q"))), ["s", "b"]);
});

// ---------- phần engine: (S), đọc cũ, lùi kho và refund cũ ----------
const ID = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const ADDR = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Hex;
const record = (id: Hex, o: Partial<Channel> = {}): Channel => ({
  channelId: id,
  channelConfig: { payer: ADDR(1), payerAuthorizer: ADDR(2), receiver: ADDR(3), receiverAuthorizer: ADDR(4), token: ADDR(5), withdrawDelay: 87, salt: `0x${"00".repeat(32)}` },
  chargedCumulativeAmount: "0", signedMaxClaimable: "0", signature: "0x", balance: "0", totalClaimed: "0",
  withdrawRequestedAt: 0, refundNonce: 0, lastRequestTimestamp: 0, ...o,
} as Channel);

function memoryStorage(initial: Channel[] = []): ChannelStorage {
  const m = new Map(initial.map(c => [c.channelId.toLowerCase(), c]));
  return {
    get: async id => m.get(id.toLowerCase()),
    list: async () => [...m.values()],
    updateChannel: async (id, update) => {
      const k = id.toLowerCase(), cur = m.get(k), next = update(cur);
      if (next === cur) return { channel: cur, status: "unchanged" };
      if (!next) { m.delete(k); return { channel: undefined, status: cur ? "deleted" : "unchanged" }; }
      m.set(k, next);
      return { channel: next, status: "updated" };
    },
  };
}

type Ev = { block: bigint; eventName: string; channelId: Hex; args: Record<string, unknown> };
function fakeWatch(t: TestContext, events: Ev[], checkpoint?: string) {
  const chain = { head: 6n, events };
  const watch = new ChainWatch("http://127.0.0.1:1", 60_000, () => {}, checkpoint);
  t.after(() => watch.stop());
  Object.assign(watch.client, {
    getBlockNumber: async () => chain.head,
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: blockNumber + 1000n }),
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => chain.events
      .filter(e => e.block >= fromBlock && e.block <= toBlock)
      .map((e, i) => ({ eventName: e.eventName, blockNumber: e.block, logIndex: i, transactionHash: `0x${"ee".repeat(32)}`, args: { channelId: e.channelId, ...e.args } })),
    readContract: async () => 0n,
  });
  return { chain, watch };
}

function tempDir(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "xg-rules-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function hooksOf(engine: InstanceType<typeof Engine>) {
  const hooks: Record<string, (ctx: Record<string, unknown>) => Promise<unknown>> = {};
  const rs: Record<string, unknown> = new Proxy({}, { get: (_, n: string) => (fn: (ctx: Record<string, unknown>) => Promise<unknown>) => { hooks[n] = fn; return rs; } });
  engine.install(rs as never);
  return hooks;
}

const REQ = { scheme: "batch-settlement", network: "eip155:31337", asset: ADDR(5), amount: "1", payTo: ADDR(3), maxTimeoutSeconds: 0, extra: {} };
const voucher = (id: Hex, b: string) => ({ x402Version: 2, payload: { type: "voucher", channelConfig: record(id).channelConfig, voucher: { channelId: id, maxClaimableAmount: b, signature: "0x" } } });

test("(S): request đã qua cổng mà chưa ghi vẫn tính vào n của (N); quyết định thứ hai thấy giữ chỗ của quyết định đầu", async t => {
  const a = ID(1), b = ID(2);
  const deposits = [a, b].map(id => ({ block: 5n, eventName: "Deposited", channelId: id, args: { amount: 10n, newBalance: 10n } }));
  const { watch } = fakeWatch(t, deposits);
  await watch.start(5n);
  const engine = new Engine(policy("CM"), memoryStorage([record(a, { balance: "10" }), record(b, { balance: "10" })]), "http://127.0.0.1:1",
    privateKeyToAccount(`0x${"22".repeat(32)}`), watch, ADDR(9), ADDR(3), () => {});
  t.after(() => engine.stop());
  await engine.loadCache();
  const hooks = hooksOf(engine);
  const firstPayment = voucher(a, "1");
  const [first, second] = await Promise.all([
    hooks.onBeforeVerify({ paymentPayload: firstPayment, requirements: REQ }),
    hooks.onBeforeVerify({ paymentPayload: voucher(b, "1"), requirements: REQ }),
  ]);
  assert.equal(first, undefined);
  assert.equal((second as { reason?: string } | undefined)?.reason, "x402guard_capacity");
  // Request đầu kết thúc mà không ghi (verify thất bại): giữ chỗ được trả, kênh thứ hai nhận được.
  const competingPayment = voucher(a, "1");
  assert.equal((await hooks.onBeforeVerify({ paymentPayload: competingPayment, requirements: REQ }) as { reason: string }).reason, "x402guard_channel-busy");
  await hooks.onVerifyFailure({ paymentPayload: competingPayment });
  assert.equal(engine.snapshot().find(c => c.id === a)?.ch, 1n);
  await hooks.onVerifyFailure({ paymentPayload: firstPayment });
  assert.equal(await hooks.onBeforeVerify({ paymentPayload: voucher(b, "1"), requirements: REQ }), undefined);
});

test("đọc cũ: lát cắt h và lệnh rút đã thấy sống qua khởi động lại (checkpoint), h không lùi", async t => {
  const dir = tempDir(t);
  const cp = join(dir, "watch.json");
  const id = ID(3);
  const events: Ev[] = [{ block: 7n, eventName: "WithdrawInitiated", channelId: id, args: { amount: 4n, finalizeAfter: 1092n } }];
  const one = fakeWatch(t, events, cp);
  await one.watch.start(5n);
  one.chain.head = 7n;
  await one.watch.poll();
  one.watch.stop();
  const two = fakeWatch(t, [], cp);
  two.chain.head = 6n;
  await two.watch.start(2n);
  assert.equal(two.watch.lastBlock, 7n, "checkpoint thắng fromBlock cũ hơn");
  assert.equal(two.watch.get(id).w, 4n);
  assert.equal(two.watch.get(id).d, 1092);
  assert.ok(two.watch.get(id).seenAtMs !== undefined, "lệnh rút đã thấy không bị quên");
});

test("lùi kho và refund cũ: sổ refund ở phần kho không lùi, nên sau khi kho lùi và engine khởi động lại, bal_s vẫn trừ refund đã ký", async t => {
  const dir = tempDir(t);
  const id = ID(4);
  const { watch } = fakeWatch(t, [{ block: 5n, eventName: "Deposited", channelId: id, args: { amount: 10n, newBalance: 10n } }]);
  await watch.start(5n);
  const before = new RecoveryState(join(dir, "recovery.json"), join(dir, "relay.jsonl"));
  await before.start();
  await before.setRefund(id, { id, config: record(id).channelConfig, nonce: "0", amount: "4" });
  // Kho đã lùi về ảnh chụp cũ (ch = 2), engine mới đọc lại sổ từ đĩa.
  const recovery = new RecoveryState(join(dir, "recovery.json"), join(dir, "relay.jsonl"));
  assert.equal(await recovery.start(), true);
  const engine = new Engine(policy("CM"), memoryStorage([record(id, { chargedCumulativeAmount: "2", balance: "10" })]), "http://127.0.0.1:1",
    privateKeyToAccount(`0x${"33".repeat(32)}`), watch, ADDR(9), ADDR(3), () => {}, recovery);
  t.after(() => engine.stop());
  await engine.loadCache();
  assert.equal(engine.snapshot().find(c => c.id === id)?.bal, 6n);
  assert.equal((await engine.storage.get(id))?.balance, "6");
});
