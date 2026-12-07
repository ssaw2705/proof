// Test cho phần bước 4 của testbed v3 (docs/reports/protocol_v2_3.md): (E) ghi bền, (K) kiểm lại phí
// của request nạp tại bước ghi, (A) chỉ lỗi chữ ký tính vào k_q, (S′) cổng refund và sổ refund, (R) khoảng tĩnh lặng
// sau khôi phục và CM-noR. Chuỗi được giả lập bằng client giả của ChainWatch; không cần Anvil.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Channel, ChannelStorage } from "@x402/evm/batch-settlement/server";
import { BaseError, encodeErrorResult, parseAbi, TransactionReceiptNotFoundError, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

process.env.XG_DEPOSIT_WAIT_MS = "300";
process.env.XG_RECOVERY_WAIT_MS = "1500";
const { ChainWatch } = await import("../mechanisms/chain-watch.js");
const { claimRowError, countedRowFailures, Engine, rowErrorKind } = await import("../mechanisms/engine.js");
const { policy } = await import("../mechanisms/policies.js");
const { RecoveryState, refundCeiling } = await import("../mechanisms/recovery-state.js");
const { durableFileStorage, recordPath } = await import("../merchant/configs/storage.js");

const ID = `0x${"ab".repeat(32)}` as Hex;
const ADDR = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Hex;
const TX = `0x${"cd".repeat(32)}` as Hex;

function tempDir(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "xg-protections-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function channel(o: Partial<Channel> = {}): Channel {
  return {
    channelId: ID,
    channelConfig: { payer: ADDR(1), payerAuthorizer: ADDR(2), receiver: ADDR(3), receiverAuthorizer: ADDR(4), token: ADDR(5), withdrawDelay: 900, salt: `0x${"00".repeat(32)}` },
    chargedCumulativeAmount: "0", signedMaxClaimable: "0", signature: "0x", balance: "0", totalClaimed: "0",
    withdrawRequestedAt: 0, refundNonce: 0, lastRequestTimestamp: 0, ...o,
  } as Channel;
}

function memoryStorage(initial: Channel[] = []): ChannelStorage {
  const m = new Map(initial.map(c => [c.channelId.toLowerCase(), c]));
  return {
    get: async id => m.get(id.toLowerCase()),
    list: async () => [...m.values()],
    updateChannel: async (id, update) => {
      const k = id.toLowerCase();
      const cur = m.get(k);
      const next = update(cur);
      if (next === cur) return { channel: cur, status: "unchanged" };
      if (!next) { m.delete(k); return { channel: undefined, status: cur ? "deleted" : "unchanged" }; }
      m.set(k, next);
      return { channel: next, status: "updated" };
    },
  };
}

type Ev = { block: bigint; eventName: string; args: Record<string, unknown> };

// ChainWatch với client giả: head đổi bằng chain.head, sự kiện lấy từ chain.events theo khối.
function fakeChain(t: TestContext, events: Ev[] = []) {
  const chain = { head: 6n, events, refundNonce: 0n, receiptAt: undefined as bigint | undefined };
  const watch = new ChainWatch("http://127.0.0.1:1", 60_000);
  t.after(() => watch.stop());
  Object.assign(watch.client, {
    getBlockNumber: async () => chain.head,
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: blockNumber + 1000n }),
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => chain.events
      .filter(e => e.block >= fromBlock && e.block <= toBlock)
      .map((e, i) => ({ eventName: e.eventName, blockNumber: e.block, logIndex: i, transactionHash: TX, args: { channelId: ID, ...e.args } })),
    readContract: async () => chain.refundNonce,
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
      if (chain.receiptAt === undefined || chain.head < chain.receiptAt) throw new TransactionReceiptNotFoundError({ hash });
      return { blockNumber: chain.receiptAt, status: "success" };
    },
  });
  return { chain, watch };
}

type Hook = (ctx: { paymentPayload: unknown; requirements?: unknown }) => Promise<unknown>;
function fakeResourceServer() {
  const hooks: Record<string, Hook> = {};
  const rs = new Proxy({}, { get: (_, name: string) => (fn: Hook) => { hooks[name] = fn; return rs; } });
  return { rs, hooks };
}

async function engineFor(t: TestContext, name: string, inner: ChannelStorage, watch: InstanceType<typeof ChainWatch>, recovery?: InstanceType<typeof RecoveryState>) {
  const log: Record<string, unknown>[] = [];
  const engine = new Engine(policy(name), inner, "http://127.0.0.1:1", privateKeyToAccount(`0x${"11".repeat(32)}`), watch, ADDR(9), ADDR(3), e => log.push(e), recovery);
  t.after(() => engine.stop());
  const { rs, hooks } = fakeResourceServer();
  engine.install(rs as never);
  await engine.loadCache();
  return { engine, log, hooks };
}

const REQ = { scheme: "batch-settlement", network: "eip155:31337", asset: ADDR(5), amount: "1000", payTo: ADDR(3), maxTimeoutSeconds: 0, extra: {} };
const refundPayload = (amount?: string) => ({ x402Version: 2, payload: { type: "refund", channelConfig: channel().channelConfig, voucher: { channelId: ID, maxClaimableAmount: "5000", signature: "0x" }, ...(amount ? { amount } : {}) } });
const voucherPayload = (b: string) => ({ x402Version: 2, payload: { type: "voucher", channelConfig: channel().channelConfig, voucher: { channelId: ID, maxClaimableAmount: b, signature: "0x" } } });

// 09 §7.4. Dùng hai lát cắt giả của watcher và cùng một request đang giữ chỗ.
for (const sample of [
  { name: "phí sát ngưỡng W", remaining: 10.125, seen: true, busy: false, accept: false },
  { name: "giữ chỗ khi worker rảnh, commit khi worker bận", remaining: 21, seen: true, busy: true, accept: false },
  { name: "hai khe còn đủ thời gian", remaining: 23, seen: true, busy: true, accept: true },
  { name: "handler 3 s, lệnh rút mới thấy", remaining: 10, seen: false, busy: false, accept: false },
]) {
  test(`voucher commit kiểm hàng đợi hiện tại: ${sample.name}`, async t => {
    const { watch } = fakeChain(t);
    const p = policy("CM");
    p.queue = { ...p.queue, L: 10, m: 60, B: 1 };
    const deadline = 500;
    let clock = (deadline - 60 - sample.remaining - 3) * 1000;
    t.mock.method(Date, "now", () => clock);
    let seen = sample.seen;
    t.mock.method(watch, "get", () => ({
      tc: 0n, bal: 2000n, w: seen ? 2000n : 0n, d: seen ? deadline : undefined, seenAtMs: seen ? clock : undefined,
    }));
    const inner = memoryStorage([channel({ chargedCumulativeAmount: "1000", signedMaxClaimable: "1000" })]);
    const engine = new Engine(p, inner, "http://127.0.0.1:1", privateKeyToAccount(`0x${"11".repeat(32)}`), watch, ADDR(9), ADDR(3), () => {});
    t.after(() => engine.stop());
    await engine.loadCache();
    const { rs, hooks } = fakeResourceServer();
    engine.install(rs as never);
    const payment = voucherPayload("2000");
    assert.equal(await hooks.onBeforeVerify({ paymentPayload: payment, requirements: REQ }), undefined);
    await engine.storage.updateChannel(ID, cur => ({ ...cur!, pendingRequest: { pendingId: "fixture", signedMaxClaimable: "2000", expiresAt: 100 } }));
    seen = true;
    clock += 3000;
    if (sample.busy) (engine as unknown as { inflight: Map<string, bigint> }).inflight.set(ID, 1000n);
    const result = await engine.storage.updateChannel(ID, cur => ({ ...cur!, pendingRequest: undefined,
      chargedCumulativeAmount: "2000", signedMaxClaimable: "2000", signature: "0xaa" }));
    assert.equal(result.status, sample.accept ? "updated" : "unchanged");
    assert.equal((await inner.get(ID))?.chargedCumulativeAmount, sample.accept ? "2000" : "1000");
    assert.equal((await inner.get(ID))?.pendingRequest, undefined);
    assert.equal(engine.snapshot()[0].ch, sample.accept ? 2000n : 1000n);
  });
}

// Hai request liền nhau trên một kênh; worker gửi phí 1 giữa lúc nhận và lúc ghi phí 2. Còn 33 s tới d − m, L = 10, B = 1:
// một khe đủ (11 s), hai khe cũng đủ; ở 20 s thì chỉ một khe đủ. Chỉ CM-noBind ghi phí 2.
for (const { name, accept } of [{ name: "CM", accept: false }, { name: "CM-noDelta", accept: false }, { name: "CM-noBind", accept: true }]) {
  test(`(T) lúc ghi: worker bận giữa cổng và bước ghi, ${name} ${accept ? "vẫn ghi phí" : "từ chối"}`, async t => {
    const { watch } = fakeChain(t);
    const p = policy(name);
    p.queue = { ...p.queue, L: 10, m: 60, B: 1 };
    const clock = (500 - 60 - 19) * 1000;
    t.mock.method(Date, "now", () => clock);
    t.mock.method(watch, "get", () => ({ tc: 0n, bal: 2000n, w: 2000n, d: 500, seenAtMs: clock }));
    const inner = memoryStorage([channel({ chargedCumulativeAmount: "1000", signedMaxClaimable: "1000" })]);
    const engine = new Engine(p, inner, "http://127.0.0.1:1", privateKeyToAccount(`0x${"11".repeat(32)}`), watch, ADDR(9), ADDR(3), () => {});
    t.after(() => engine.stop());
    await engine.loadCache();
    const { rs, hooks } = fakeResourceServer();
    engine.install(rs as never);
    assert.equal(await hooks.onBeforeVerify({ paymentPayload: voucherPayload("2000"), requirements: REQ }), undefined);
    await engine.storage.updateChannel(ID, cur => ({ ...cur!, pendingRequest: { pendingId: "fixture", signedMaxClaimable: "2000", expiresAt: 100 } }));
    (engine as unknown as { inflight: Map<string, bigint> }).inflight.set(ID, 1000n);
    const r = await engine.storage.updateChannel(ID, cur => ({ ...cur!, pendingRequest: undefined, chargedCumulativeAmount: "2000", signedMaxClaimable: "2000", signature: "0xaa" }));
    assert.equal(r.status, accept ? "updated" : "unchanged");
    assert.equal((await inner.get(ID))?.chargedCumulativeAmount, accept ? "2000" : "1000");
  });
}

// (T) nguyên tử: kiểm và ghi là một bước, kể cả khi lần ghi kho chậm. Hai kênh cùng hạn, B = 1, chỉ còn một khe; hai lần
// ghi được gọi đồng thời thì lần sau phải thấy phí của lần trước.
test("(T), (S): hai lần ghi phí đồng thời trên hai kênh cùng hạn, chỉ còn một khe: đúng một lần được ghi", async t => {
  const other = `0x${"cd".repeat(32)}` as Hex;
  const { watch } = fakeChain(t);
  const p = policy("CM");
  p.queue = { ...p.queue, L: 10, m: 60, B: 1 };
  const clock = (500 - 60 - 19) * 1000;
  t.mock.method(Date, "now", () => clock);
  t.mock.method(watch, "get", () => ({ tc: 0n, bal: 2000n, w: 2000n, d: 500, seenAtMs: clock }));
  const fast = memoryStorage([channel(), channel({ channelId: other })]);
  const inner: ChannelStorage = { ...fast, updateChannel: async (id, update) => { const r = await fast.updateChannel(id, update); await sleep(20); return r; } };
  const engine = new Engine(p, inner, "http://127.0.0.1:1", privateKeyToAccount(`0x${"11".repeat(32)}`), watch, ADDR(9), ADDR(3), () => {});
  t.after(() => engine.stop());
  await engine.loadCache();
  const { rs, hooks } = fakeResourceServer();
  engine.install(rs as never);
  for (const id of [ID, other]) {
    const payment = voucherPayload("1000");
    payment.payload.voucher.channelId = id;
    assert.equal(await hooks.onBeforeVerify({ paymentPayload: payment, requirements: REQ }), undefined, "cổng không tính giữ chỗ của kênh khác");
    await engine.storage.updateChannel(id, cur => ({ ...cur!, pendingRequest: { pendingId: id, signedMaxClaimable: "1000", expiresAt: 100 } }));
  }
  const results = await Promise.all([ID, other].map(id => engine.storage.updateChannel(id, cur => ({ ...cur!, pendingRequest: undefined,
    chargedCumulativeAmount: "1000", signedMaxClaimable: "1000", signature: "0xaa" }))));
  assert.deepEqual(results.map(r => r.status).sort(), ["unchanged", "updated"]);
});

test("voucher tính phí thấp hơn mức giữ chỗ vẫn trả chỗ cho request sau", async t => {
  const { watch } = fakeChain(t);
  t.mock.method(watch, "get", () => ({ tc: 0n, bal: 3000n, w: 0n }));
  const { engine, hooks } = await engineFor(t, "CM", memoryStorage([channel()]), watch);
  const paymentPayload = voucherPayload("1000");
  assert.equal(await hooks.onBeforeVerify({ paymentPayload, requirements: REQ }), undefined);
  await engine.storage.updateChannel(ID, cur => ({ ...cur!, pendingRequest: { pendingId: "partial", expiresAt: 1, signedMaxClaimable: "1000" } }));
  const r = await engine.storage.updateChannel(ID, cur => ({ ...cur!, pendingRequest: undefined, chargedCumulativeAmount: "500", signedMaxClaimable: "1000" }));
  assert.equal(r.status, "updated");
  assert.equal(engine.snapshot()[0].ch, 500n);
  assert.equal(await hooks.onBeforeVerify({ paymentPayload: voucherPayload("1500"), requirements: REQ }), undefined);
});

test("(K): số dư voucher được đọc lại ở bước ghi", async t => {
  const { watch } = fakeChain(t);
  let bal = 3000n;
  t.mock.method(watch, "get", () => ({ tc: 0n, bal, w: 0n }));
  const inner = memoryStorage([channel()]);
  const { engine, hooks } = await engineFor(t, "CM", inner, watch);
  const paymentPayload = voucherPayload("1000");
  assert.equal(await hooks.onBeforeVerify({ paymentPayload, requirements: REQ }), undefined);
  await engine.storage.updateChannel(ID, cur => ({ ...cur!, pendingRequest: { pendingId: "balance", expiresAt: 1, signedMaxClaimable: "1000" } }));
  bal = 999n;
  const result = await engine.storage.updateChannel(ID, cur => ({ ...cur!, pendingRequest: undefined, chargedCumulativeAmount: "1000", signature: "0xcc" }));
  assert.equal(result.status, "unchanged");
  assert.equal((await inner.get(ID))?.pendingRequest, undefined);
  assert.equal(engine.takeRefusedCommit(ID, "0xcc"), undefined);
});

test("(A): ngưỡng cách ly chỉ áp cho hàng được quy lỗi", async t => {
  const { watch } = fakeChain(t);
  const { engine } = await engineFor(t, "CM", memoryStorage([channel()]), watch);
  const internal = engine as unknown as {
    simulateRow: (r: { id: string }) => Promise<{ ok: boolean; kind?: string }>;
    attribute: (rows: { id: string }[], result: object) => Promise<void>;
  };
  t.mock.method(internal, "simulateRow", async (row: { id: string }) => row.id === ID ? { ok: false, kind: "signature" } : { ok: true });
  const rows = [{ id: ID }, { id: "healthy" }];
  const limit = engine.policy.worker.quarantineKq!;
  for (let i = 1; i <= limit; i++) {
    await internal.attribute(rows, {});
    assert.equal(engine.snapshot()[0].quarantined, i === limit);
  }
  assert.equal(engine.stats.quarantined, 1);
});

test("(A): CM và B4q-ctx quy lỗi trong ngữ cảnh khối của lần thực thi; B4q giữ ngữ cảnh latest", async t => {
  for (const [name, expected] of [["CM", [{ blockNumber: 7n }, { blockTag: "pending" }]], ["B4q-ctx", [{ blockNumber: 7n }, { blockTag: "pending" }]],
    ["B4q", [{}, {}]], ["B5", [{}, {}]]] as const) {
    const { watch } = fakeChain(t);
    const { engine } = await engineFor(t, name, memoryStorage([channel()]), watch);
    const internal = engine as unknown as { simulateRow: (r: { id: string }, at: object) => Promise<{ ok: boolean }>; attribute: (rows: { id: string }[], result: object) => Promise<void> };
    const seen: object[] = [];
    t.mock.method(internal, "simulateRow", async (_r: { id: string }, at: object) => { seen.push(at); return { ok: true }; });
    await internal.attribute([{ id: ID }], { block: 7n });
    await internal.attribute([{ id: ID }], {});
    assert.deepEqual(seen, expected, name);
  }
});

test("(A): CM chỉ tính lỗi chữ ký vào k_q; CM-noA và baseline tính mọi lỗi", () => {
  const failed = [{ id: "a", kind: "signature" as const }, { id: "b", kind: "balance" as const }, { id: "c", kind: "rpc" as const }];
  assert.deepEqual(countedRowFailures(failed, true), ["a"]);
  assert.deepEqual(countedRowFailures(failed, false), ["a", "b", "c"]);
});

test("(A): phân loại lỗi hàng theo dữ liệu revert", () => {
  const abi = parseAbi(["error ClaimExceedsBalance()", "error InvalidSignature()", "error Other()"]);
  const revert = (errorName: "ClaimExceedsBalance" | "InvalidSignature" | "Other") =>
    new BaseError("reverted", { cause: Object.assign(new Error("execution reverted"), { data: encodeErrorResult({ abi, errorName }) }) });
  assert.equal(encodeErrorResult({ abi, errorName: "ClaimExceedsBalance" }), "0x7d8242b6");
  assert.equal(claimRowError(revert("ClaimExceedsBalance")), "balance");
  assert.equal(claimRowError(revert("InvalidSignature")), "signature");
  assert.equal(claimRowError(revert("Other")), "other");
  assert.equal(claimRowError(new BaseError("fetch failed")), "rpc");
});

test("(A): lỗi chữ ký khi receiverAuthorizer của kênh khác khóa ký của engine là lỗi cấu hình, không tính vào k_q", () => {
  assert.equal(rowErrorKind("signature", ADDR(4), ADDR(4)), "signature");
  assert.equal(rowErrorKind("signature", ADDR(4), ADDR(7)), "config");
  assert.equal(rowErrorKind("balance", ADDR(4), ADDR(7)), "balance");
  assert.deepEqual(countedRowFailures([{ id: "a", kind: "config" }], true), []);
});

// ---------- (E) ----------
test("(E): kho không xác nhận cập nhật nếu fsync bản ghi trượt", async t => {
  const dir = tempDir(t);
  const handle = await open(join(dir, "probe"), "w");
  const proto = Object.getPrototypeOf(handle) as typeof handle;
  const sync = proto.sync;
  await handle.close();
  t.mock.method(proto, "sync", async function(this: typeof handle) {
    if ((await this.stat()).isFile()) throw new Error("fixture-file-sync-failed");
    return sync.call(this);
  });
  await assert.rejects(durableFileStorage(dir).updateChannel(ID, () => channel()), /fixture-file-sync-failed/);
});

test("(E): kho CM ghi bản ghi xuống đĩa trước khi bước ghi trả về", async t => {
  const dir = tempDir(t);
  const store = durableFileStorage(dir);
  const r = await store.updateChannel(ID, () => channel({ chargedCumulativeAmount: "1000" }));
  assert.equal(r.status, "updated");
  assert.ok(existsSync(recordPath(dir, ID)));
  assert.equal((await durableFileStorage(dir).get(ID))?.chargedCumulativeAmount, "1000");
});

test("(E) tắt, CM-noE: bước ghi trả về ngay, crash trước khi ghi trễ làm mất voucher", async t => {
  const dir = tempDir(t);
  const store = durableFileStorage(dir, 400);
  await store.updateChannel(ID, () => channel({ chargedCumulativeAmount: "1000" }));
  assert.equal((await store.get(ID))?.chargedCumulativeAmount, "1000", "tiến trình đang chạy thấy bản ghi mới");
  assert.equal((await store.list()).length, 1);
  assert.equal(existsSync(recordPath(dir, ID)), false);
  assert.equal(await durableFileStorage(dir).get(ID), undefined, "tiến trình khởi động lại không thấy voucher");
  for (let i = 0; i < 100 && !existsSync(recordPath(dir, ID)); i++) await sleep(100);
  assert.equal((await durableFileStorage(dir).get(ID))?.chargedCumulativeAmount, "1000", "sau thời gian trễ, bản ghi đã xuống đĩa");
});

// ---------- lát cắt h ----------
test("ChainWatch.waitUntil: đúng khi một vòng thăm dò làm điều kiện đúng; sai khi hết thời gian", async t => {
  const { chain, watch } = fakeChain(t);
  await watch.start(6n);
  assert.equal(await watch.waitUntil(() => watch.get(ID).bal >= 5n, 50), false);
  const waiting = watch.waitUntil(() => watch.get(ID).bal >= 5n, 5_000);
  chain.events.push({ block: 7n, eventName: "Deposited", args: { amount: 5n, newBalance: 5n } });
  chain.head = 7n;
  await watch.poll();
  assert.equal(await waiting, true);
  watch.stop();
  assert.equal(await watch.waitUntil(() => false, 5_000), false, "bộ theo dõi đã dừng thì trả về ngay");
});

// ---------- (K) với request nạp ----------
test("(K): phí của request nạp chỉ được ghi khi lát cắt h đã thấy khoản nạp; từ chối ở bước ghi bỏ khóa và giữ chỗ", async t => {
  const { chain, watch } = fakeChain(t);
  await watch.start(6n);
  const inner = memoryStorage();
  const { engine, log, hooks } = await engineFor(t, "CM", inner, watch);
  const deposit = (signature: Hex) => ({ x402Version: 2, payload: { type: "deposit", channelConfig: channel().channelConfig, voucher: { channelId: ID, maxClaimableAmount: "1000", signature }, deposit: { amount: "5000" } } });
  // Một request nạp như SDK chạy: qua cổng (khoản nạp chưa xác nhận), ghi khóa pendingRequest sau verify, ghi phí sau settle.
  const reserve = async (signature: Hex, pendingId: string) => {
    assert.equal(await hooks.onBeforeVerify({ paymentPayload: deposit(signature), requirements: REQ }), undefined, "qua cổng với khoản nạp chưa xác nhận");
    await engine.storage.updateChannel(ID, cur => ({ ...(cur ?? channel()), signature, pendingRequest: { pendingId, signedMaxClaimable: "1000", expiresAt: 0 } }));
  };
  const commit = (cur?: Channel) => ({ ...cur!, chargedCumulativeAmount: "1000", signedMaxClaimable: "1000", pendingRequest: undefined });

  await reserve("0xaa", "p1");
  const refused = await engine.storage.updateChannel(ID, commit);
  assert.equal(refused.status, "unchanged", "bước ghi của SDK thấy bản ghi không đổi");
  const after = await inner.get(ID);
  assert.equal(after?.chargedCumulativeAmount, "0", "phí không được ghi");
  assert.equal(after?.pendingRequest, undefined, "khóa của request bị từ chối được bỏ, như clearPendingRequest khi settle thất bại");
  assert.ok(log.some(e => e.event === "deposit-not-observed"));
  assert.ok(log.some(e => e.event === "gate" && e.payload === "deposit-commit" && e.ok === false));
  assert.ok(log.some(e => e.event === "deposit-commit-refused" && e.lockCleared === true));
  assert.equal(engine.takeRefusedCommit(ID, "0xbb"), undefined, "chữ ký khác: không phải voucher bị từ chối");
  assert.equal(engine.takeRefusedCommit(ID.toUpperCase().replace("0X", "0x"), "0xAA"), "exceeds-balance");
  assert.equal(engine.takeRefusedCommit(ID, "0xaa"), undefined, "lần từ chối chỉ được lấy ra một lần");

  // Request nạp kế tiếp trên cùng kênh: khóa đã bỏ nên SDK giữ chỗ được; lần này h thấy khoản nạp trước bước ghi.
  await reserve("0xcc", "p2");
  const accepted = engine.storage.updateChannel(ID, commit);
  chain.events.push({ block: 7n, eventName: "Deposited", args: { amount: 5000n, newBalance: 5000n } });
  chain.head = 7n;
  await watch.poll();
  assert.equal((await accepted).status, "updated");
  assert.equal((await inner.get(ID))?.chargedCumulativeAmount, "1000");
  assert.ok(log.some(e => e.event === "gate" && e.payload === "deposit-commit" && e.ok === true));
  assert.equal(engine.takeRefusedCommit(ID, "0xcc"), undefined);
});

test("(K) tắt, CM-noK: phí của request nạp được ghi dù lát cắt h chưa thấy khoản nạp", async t => {
  const { watch } = fakeChain(t);
  await watch.start(6n);
  const inner = memoryStorage();
  const { engine, log, hooks } = await engineFor(t, "CM-noK", inner, watch);
  const deposit = { x402Version: 2, payload: { type: "deposit", channelConfig: channel().channelConfig, voucher: { channelId: ID, maxClaimableAmount: "1000", signature: "0x" }, deposit: { amount: "5000" } } };
  assert.equal(await hooks.onBeforeVerify({ paymentPayload: deposit, requirements: REQ }), undefined);
  await engine.storage.updateChannel(ID, () => channel({ pendingRequest: { pendingId: "p1", signedMaxClaimable: "1000", expiresAt: 0 } }));
  const r = await engine.storage.updateChannel(ID, cur => ({ ...cur!, chargedCumulativeAmount: "1000", signedMaxClaimable: "1000", pendingRequest: undefined }));
  assert.equal(r.status, "updated");
  assert.equal((await inner.get(ID))?.chargedCumulativeAmount, "1000");
  assert.equal(log.some(e => e.event === "deposit-not-observed"), false);
  assert.ok(log.some(e => e.payload === "deposit-commit" && e.ok));
});

test("CM-noK vẫn kiểm T khi khoản nạp đã có receipt", async t => {
  const { watch } = fakeChain(t);
  let seen = false;
  t.mock.method(watch, "get", () => ({ tc: 0n, bal: 5000n, w: seen ? 5000n : 0n,
    d: seen ? Date.now() / 1000 + 1 : undefined, seenAtMs: seen ? Date.now() : undefined }));
  const { engine, hooks } = await engineFor(t, "CM-noK", memoryStorage([channel()]), watch);
  const paymentPayload = { ...voucherPayload("1000"), payload: { ...voucherPayload("1000").payload, type: "deposit", deposit: { amount: "5000" } } };
  assert.equal(await hooks.onBeforeVerify({ paymentPayload, requirements: REQ }), undefined);
  await engine.storage.updateChannel(ID, cur => ({ ...cur!, pendingRequest: { pendingId: "p", signedMaxClaimable: "1000", expiresAt: 0 } }));
  seen = true;
  const r = await engine.storage.updateChannel(ID, cur => ({ ...cur!, pendingRequest: undefined, chargedCumulativeAmount: "1000" }));
  assert.equal(r.status, "unchanged");
  assert.equal((await engine.storage.get(ID))?.pendingRequest, undefined);
});

test("đọc cũ: khi lời gọi relay lỗi, đích đang bay được giữ tới khi biết kết cục rồi mới xóa", async t => {
  const dir = tempDir(t);
  const { watch } = fakeChain(t, [{ block: 5n, eventName: "Deposited", args: { amount: 10_000n, newBalance: 10_000n } }]);
  Object.assign(watch.client, {
    call: async () => ({ data: "0x" }),
    getBlock: async (args?: { blockNumber?: bigint }) => ({ timestamp: (args?.blockNumber ?? 6n) + 1000n }),
  });
  await watch.start(5n);
  const recovery = new RecoveryState(join(dir, "recovery.json"), join(dir, "relay.jsonl"));
  await recovery.start();
  const { engine, log } = await engineFor(t, "CM", memoryStorage([channel({ chargedCumulativeAmount: "5000", signedMaxClaimable: "5000", balance: "10000" })]), watch, recovery);
  const internal = engine as unknown as { wantPeriodic: boolean; inflight: Map<string, bigint> };
  internal.wantPeriodic = true;
  const ticking = engine.tick("test");
  for (let i = 0; i < 100 && !log.some(e => e.event === "submit"); i++) await sleep(20);
  assert.ok(log.some(e => e.event === "submit"), "worker đã gửi");
  await sleep(300);
  assert.equal(internal.inflight.get(ID), 5000n, "relay lỗi, chưa biết kết cục: f vẫn giữ");
  assert.equal(recovery.claims.length, 1);
  await ticking;
  assert.equal(internal.inflight.has(ID), false);
  assert.equal(recovery.claims.length, 0);
  assert.equal(log.find(e => e.event === "claim-unknown-resolved")?.status, "no-trace");
});

test("nhận nguyên tử toàn cục: f và mốc s của lô đã đặt khi worker rời vùng tuần tự chọn lô, trước bước ký", async t => {
  const { watch } = fakeChain(t, [{ block: 5n, eventName: "Deposited", args: { amount: 10_000n, newBalance: 10_000n } }]);
  await watch.start(5n);
  const { engine, log } = await engineFor(t, "CM", memoryStorage([channel({ chargedCumulativeAmount: "5000", signedMaxClaimable: "5000", balance: "10000" })]), watch);
  const internal = engine as unknown as { wantPeriodic: boolean; inflight: Map<string, bigint>; markS?: number; sign: () => Promise<Hex> };
  let atSign: { f?: bigint; markS?: number } | undefined;
  t.mock.method(internal, "sign", async () => {
    atSign = { f: internal.inflight.get(ID), markS: internal.markS };
    throw new Error("dừng ở bước ký");
  });
  internal.wantPeriodic = true;
  await engine.tick("test");
  const mark = log.find(e => e.event === "claim-mark");
  assert.ok(mark && atSign, "worker đã chọn lô và gọi ký");
  assert.equal(atSign.f, 5000n);
  assert.equal(atSign.markS, (mark.sMarkMs as number) / 1000);
});

// ---------- (S′) ----------
const withdrawing = (): Ev[] => [
  { block: 5n, eventName: "Deposited", args: { amount: 10_000n, newBalance: 10_000n } },
  { block: 5n, eventName: "WithdrawInitiated", args: { amount: 5_000n, finalizeAfter: BigInt(Math.floor(Date.now() / 1000) + 900) } },
];
const charged = () => channel({ chargedCumulativeAmount: "5000", signedMaxClaimable: "5000", balance: "10000" });

test("refundCeiling: phản ví dụ PR2-01 A (bal_s = 10, w = 5, ch = 5)", () => {
  assert.equal(refundCeiling(10n, 5n, 5n, true), 0n);
  assert.equal(refundCeiling(10n, 5n, 5n, false), 5n);
  assert.equal(refundCeiling(10n, 5n, 0n, true), 5n);
});

test("(S′): CM từ chối refund vượt bal_s − w − ch khi đã thấy lệnh rút", async t => {
  const { watch } = fakeChain(t, withdrawing());
  await watch.start(5n);
  const recovery = new RecoveryState(join(tempDir(t), "recovery.json"), join(tempDir(t), "relay.jsonl"));
  await recovery.start();
  const { hooks, log } = await engineFor(t, "CM", memoryStorage([charged()]), watch, recovery);
  const r = await hooks.onBeforeVerify({ paymentPayload: refundPayload("5000"), requirements: REQ }) as { abort?: boolean; reason?: string };
  assert.equal(r?.reason, "x402guard_refund-exceeds");
  assert.equal(recovery.refunds.length, 0);
  const g = log.find(e => e.event === "gate" && e.payload === "refund")!;
  assert.deepEqual(g.detail, { r: 5000n, ceiling: 0n, balS: 10_000n, ch: 5000n, w: 5000n });
});

test("(S′) tắt, CM-noSprime: nhận refund; sổ refund ghi bền trước khi ký; bal_s giảm cho quyết định, không cho SDK lúc ký", async t => {
  const dir = tempDir(t);
  const { chain, watch } = fakeChain(t, withdrawing());
  await watch.start(5n);
  const recovery = new RecoveryState(join(dir, "recovery.json"), join(dir, "relay.jsonl"));
  await recovery.start();
  const { engine, hooks, log } = await engineFor(t, "CM-noSprime", memoryStorage([charged()]), watch, recovery);
  const refund = refundPayload("5000");
  assert.equal(await hooks.onBeforeVerify({ paymentPayload: refund, requirements: REQ }), undefined);
  const saved = new RecoveryState(join(dir, "recovery.json"), "");
  assert.equal(await saved.start(), true);
  assert.deepEqual(saved.refund(ID), { id: ID, config: channel().channelConfig, nonce: "0", amount: "5000" }, "sổ trên đĩa có refund");
  assert.equal(engine.snapshot().find(c => c.id === ID)?.bal, 5000n, "quyết định dùng bal_s");
  assert.equal((await engine.storage.get(ID))?.balance, "10000", "SDK tính phần còn lại trước refund của chính request");
  assert.equal((await hooks.onBeforeVerify({ paymentPayload: refundPayload("1"), requirements: REQ }) as { reason?: string }).reason,
    "x402guard_refund-pending");
  await hooks.onVerifyFailure({ paymentPayload: refundPayload("1") });
  assert.equal(recovery.refunds.length, 1, "request refund khác thất bại không trả mục của request đang chạy");

  await hooks.onAfterSettle({ paymentPayload: refund });
  assert.equal((await engine.storage.get(ID))?.balance, "5000", "sau bước settle, SDK cũng thấy bal_s");
  assert.equal(recovery.refunds.length, 1, "chữ ký đã rời server: giữ mục tới khi nonce vượt qua");

  await engine.reconcileRefunds();
  assert.equal(recovery.refunds.length, 1, "nonce trên chuỗi chưa đổi");
  chain.refundNonce = 1n;
  await engine.reconcileRefunds();
  assert.equal(recovery.refunds.length, 0);
  assert.ok(log.some(e => e.event === "refund-settled"));
});

test("(S′): verify thất bại trước bước settle thì bỏ mục khỏi sổ refund", async t => {
  const dir = tempDir(t);
  const { watch } = fakeChain(t, withdrawing());
  await watch.start(5n);
  const recovery = new RecoveryState(join(dir, "recovery.json"), join(dir, "relay.jsonl"));
  await recovery.start();
  const { hooks, log } = await engineFor(t, "CM-noSprime", memoryStorage([charged()]), watch, recovery);
  const refund = refundPayload("2000");
  assert.equal(await hooks.onBeforeVerify({ paymentPayload: refund, requirements: REQ }), undefined);
  await hooks.onVerifyFailure({ paymentPayload: refund });
  assert.equal(recovery.refunds.length, 0);
  assert.ok(log.some(e => e.event === "refund-released"));
});

// ---------- (R) ----------
test("(R): claim gửi trước khi khởi động lại chưa chốt thì CM từ chối mọi request cho tới khi receipt ở h", async t => {
  const dir = tempDir(t);
  const relay = join(dir, "facilitator.jsonl");
  const before = new RecoveryState(join(dir, "recovery.json"), relay);
  await before.start();
  await before.setClaim("c1", { sentAtMs: Date.now() });
  writeFileSync(relay, JSON.stringify({ event: "claim-send", claimId: "c1", tx: TX }) + "\n");

  const { chain, watch } = fakeChain(t);
  chain.receiptAt = 7n;
  await watch.start(6n);
  const recovery = new RecoveryState(join(dir, "recovery.json"), relay);
  assert.equal(await recovery.start(), true);
  const { engine, hooks, log } = await engineFor(t, "CM", memoryStorage(), watch, recovery);
  await engine.start();
  assert.equal(engine.quiet, true);
  assert.equal((await hooks.onBeforeVerify({ paymentPayload: voucherPayload("1000"), requirements: REQ }) as { reason?: string }).reason, "x402guard_recovering");
  assert.equal((await hooks.onBeforeVerify({ paymentPayload: refundPayload("1"), requirements: REQ }) as { reason?: string }).reason, "x402guard_recovering");

  chain.head = 7n;
  await watch.poll();
  await engine.recovered();
  assert.equal(engine.quiet, false);
  assert.equal(recovery.claims.length, 0);
  const claim = log.find(e => e.event === "recovery-claim")!;
  assert.equal(claim.status, "success");
  assert.equal(claim.tx, TX);
  assert.ok(log.some(e => e.event === "recovery-end"));
});

test("(R): relay ghi settle thất bại không có giao dịch thì claim được coi là chưa gửi", async t => {
  const dir = tempDir(t);
  const relay = join(dir, "facilitator.jsonl");
  writeFileSync(relay, [
    JSON.stringify({ event: "settle", claimId: "c2", success: false }),
    JSON.stringify({ event: "settle-error", claimId: "c3", error: "boom" }),
    JSON.stringify({ event: "claim-send", claimId: "c4", tx: TX }),
  ].join("\n") + "\n");
  const recovery = new RecoveryState(join(dir, "recovery.json"), relay);
  assert.equal(await recovery.fromRelay("c2"), "not-sent");
  assert.equal(await recovery.fromRelay("c3"), "not-sent");
  assert.equal(await recovery.fromRelay("c4"), TX);
  assert.equal(await recovery.fromRelay("c5"), undefined);
});

test("(R) tắt, CM-noR: không có khoảng tĩnh lặng, nhưng claim trong sổ vẫn được đối soát ở nền", async t => {
  const dir = tempDir(t);
  const relay = join(dir, "facilitator.jsonl");
  const before = new RecoveryState(join(dir, "recovery.json"), relay);
  await before.start();
  await before.setClaim("c1", { sentAtMs: Date.now() });
  writeFileSync(relay, JSON.stringify({ event: "claim-send", claimId: "c1", tx: TX }) + "\n");
  const { chain, watch } = fakeChain(t);
  chain.receiptAt = 7n;
  await watch.start(6n);
  const recovery = new RecoveryState(join(dir, "recovery.json"), relay);
  await recovery.start();
  const { engine, hooks, log } = await engineFor(t, "CM-noR", memoryStorage(), watch, recovery);
  await engine.start();
  assert.equal(engine.quiet, false);
  assert.notEqual((await hooks.onBeforeVerify({ paymentPayload: voucherPayload("1000"), requirements: REQ }) as { reason?: string } | undefined)?.reason,
    "x402guard_recovering");
  chain.head = 7n;
  await watch.poll();
  await engine.recovered();
  assert.equal(recovery.claims.length, 0);
  assert.equal(log.find(e => e.event === "recovery-claim")?.status, "success");
  assert.equal(log.some(e => e.event === "recovery-start"), false);
});

test("sổ khôi phục: ghi đồng thời không làm mất mục, và sống qua khởi động lại", async t => {
  const dir = tempDir(t);
  const ledger = new RecoveryState(join(dir, "recovery.json"), "");
  await ledger.start();
  await ledger.setClaim("old", { sentAtMs: 1 });
  await Promise.all([
    ledger.setClaim("a", { sentAtMs: 2 }),
    ledger.setRefund(ID, { id: ID, config: channel().channelConfig, nonce: "0", amount: "1" }),
    ledger.setClaim("old", undefined),
    ledger.setClaim("b", { sentAtMs: 3 }),
  ]);
  const reopened = new RecoveryState(join(dir, "recovery.json"), "");
  assert.equal(await reopened.start(), true);
  assert.deepEqual(reopened.claims.map(([id]) => id).sort(), ["a", "b"]);
  assert.equal(reopened.refund(ID)?.amount, "1");
});

test("(R) tắt, CM-noR: baseline chỉ đồng bộ với tc lúc khởi động; CM theo tc ở mỗi lần đọc", async t => {
  const dir = tempDir(t);
  const { chain, watch } = fakeChain(t, [
    { block: 5n, eventName: "Deposited", args: { amount: 10_000n, newBalance: 10_000n } },
    { block: 5n, eventName: "Claimed", args: { claimAmount: 3000n, newTotalClaimed: 3000n } },
  ]);
  await watch.start(5n);
  const inner = memoryStorage([channel({ chargedCumulativeAmount: "1000", signedMaxClaimable: "1000", balance: "10000" })]);
  const recovery = new RecoveryState(join(dir, "recovery.json"), join(dir, "relay.jsonl"));
  await recovery.start();
  const noR = await engineFor(t, "CM-noR", inner, watch, recovery);
  await noR.engine.start();
  assert.equal(noR.engine.quiet, false);
  assert.equal((await noR.engine.storage.get(ID))?.chargedCumulativeAmount, "3000");
  const cm = await engineFor(t, "CM", inner, watch);

  chain.events.push({ block: 7n, eventName: "Claimed", args: { claimAmount: 1000n, newTotalClaimed: 4000n } });
  chain.head = 7n;
  await watch.poll();
  assert.equal((await noR.engine.storage.get(ID))?.chargedCumulativeAmount, "3000", "claim vào khối sau khi khôi phục bị bỏ sót (PH-03)");
  assert.equal((await cm.engine.storage.get(ID))?.chargedCumulativeAmount, "4000");
});
