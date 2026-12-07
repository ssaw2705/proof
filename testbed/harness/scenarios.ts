// Workload của protocol v2 (04 mục 14.3) và của bổ sung v2.3 (docs/reports/protocol_v2_3.md: recovery, refund-late,
// crash-e, mixed, biến thể chaserW và kL; bind, outage và xMode của xclass ở bản v4). Mỗi kịch bản chạy trong tiến trình harness, dùng client SDK gốc
// (AdversaryChannel của clients/adversary.ts: BatchSettlementEvmScheme phía client, kho file riêng) cho mọi kênh,
// và viem trực tiếp cho initiateWithdraw/finalizeWithdraw. Client chỉ đọc trạng thái công khai trên chuỗi (G11).
// Vai trò kênh chen/nạn nhân gán theo thứ tự channelId (thứ tự hòa của khóa), không dò salt.
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { BaseError, ContractFunctionRevertedError, createWalletClient, http, keccak256, parseAbi, publicActions, zeroAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { PaymentPayload } from "@x402/core/types";
import { BatchSettlementEvmScheme, InMemoryClientChannelStorage } from "@x402/evm/batch-settlement/client";
import { wrapFetchWithPayment, x402Client, x402HTTPClient } from "@x402/fetch";
import { AdversaryChannel } from "../clients/adversary.js";
import { setUsdcBalance } from "../chain/setup.js";
import { chain, PORTS, RPC_URL, seededKey } from "../shared/config.js";
import { createLogger } from "../shared/instrument.js";
import type { Control, Spec } from "./run.js";

// Kênh lớp X: payer là ví TestWallet (testbed/contracts/src/TestWallet.sol), payerAuthorizer = 0, nên hợp đồng kiểm
// chữ ký voucher qua ERC-1271 của ví. Voucher và ủy quyền nạp ERC-3009 do owner (EOA) ký. Lỗi do ví này là lỗi tổng
// hợp (04 mục 2). Chế độ GASPRICE_ZERO: hợp lệ khi tx.gasprice = 0 (eth_call không trường phí, như mô phỏng của
// facilitator SDK), không hợp lệ khi thực thi (results/manual/2026-10-29-ethcall-probe).
const walletAbi = parseAbi(["function setMode(uint8 m)", "function mode() view returns (uint8)"]);
const xlog = createLogger("adversary");
class XChannel {
  readonly owner;
  wallet?: Hex;
  channelId?: string;
  private readonly wc;
  private fetchPaid?: typeof fetch;
  private httpClient?: x402HTTPClient;
  private storage = new InMemoryClientChannelStorage();
  private seen: { last?: PaymentPayload } = {};
  constructor(readonly label: string, key: Hex, private readonly depositMultiplier: number) {
    this.owner = privateKeyToAccount(key);
    this.wc = createWalletClient({ account: this.owner, chain, transport: http(RPC_URL) }).extend(publicActions);
  }
  get account() { return { address: (this.wallet ?? this.owner.address) as Hex }; }
  async deploy(usdc: bigint) {
    const art = JSON.parse(readFileSync(new URL("../contracts/out/TestWallet.sol/TestWallet.json", import.meta.url), "utf8"));
    // contracts/out không nằm trong git: bản dựng cũ thiếu chế độ ví mới, nên so băm nguồn mà forge đã biên dịch.
    const src = keccak256(readFileSync(new URL("../contracts/src/TestWallet.sol", import.meta.url)));
    if (art.metadata?.sources?.["src/TestWallet.sol"]?.keccak256 !== src) throw new Error("TestWallet chưa dựng từ nguồn hiện tại: chạy forge build trong testbed/contracts");
    const hash = await this.wc.deployContract({ abi: art.abi, bytecode: art.bytecode.object as Hex, args: [this.owner.address] });
    const r = await this.wc.waitForTransactionReceipt({ hash });
    this.wallet = r.contractAddress as Hex;
    await setUsdcBalance(this.wallet, usdc);
    const owner = this.owner;
    const signer = { address: this.wallet, signTypedData: (m: Parameters<typeof owner.signTypedData>[0]) => owner.signTypedData(m) };
    const scheme = new BatchSettlementEvmScheme(signer as never, { depositPolicy: { depositMultiplier: this.depositMultiplier }, salt: SALT0,
      storage: this.storage, payerAuthorizer: zeroAddress } as never);
    const client = new x402Client().setSpendControls({ maxAmountPerPayment: "$1" }).onAfterPaymentCreation(async ctx => { this.seen.last = ctx.paymentPayload; });
    client.register("eip155:*", scheme);
    this.httpClient = new x402HTTPClient(client);
    this.fetchPaid = wrapFetchWithPayment(fetch, this.httpClient);
    return this.wallet;
  }
  async setMode(m: number) {
    const hash = await this.wc.writeContract({ address: this.wallet!, abi: walletAbi, functionName: "setMode", args: [m] });
    return this.wc.waitForTransactionReceipt({ hash });
  }
  // Đổi chế độ ngay, không chờ khối (anvil_setStorageAt; mode là slot 0, owner là immutable): mô hình hóa một giao dịch
  // setMode của owner được xếp trước giao dịch claim đang ở mempool. Trả chế độ đọc lại.
  async forceMode(m: number) {
    const res = await fetch(RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "anvil_setStorageAt", params: [this.wallet, "0x0", `0x${m.toString(16).padStart(64, "0")}`] }) });
    const body = await res.json() as { error?: unknown };
    if (body.error) throw new Error(`anvil_setStorageAt: ${JSON.stringify(body.error)}`);
    return Number(await this.wc.readContract({ address: this.wallet!, abi: walletAbi, functionName: "mode" }));
  }
  async request(tag: string) {
    const orderId = randomUUID();
    this.seen.last = undefined;
    const url = `${process.env.MERCHANT_URL ?? `http://127.0.0.1:${PORTS.merchant}`}/resource`;
    try {
      const response = await this.fetchPaid!(url, { method: "GET", headers: { "x-order-id": orderId } });
      const raw = await response.clone().text();
      const result = await this.httpClient!.processResponse(response);
      const pl = (this.seen.last as PaymentPayload | undefined)?.payload as { voucher?: { channelId?: string; maxClaimableAmount?: string }; type?: string } | undefined;
      if (pl?.voucher?.channelId && !this.channelId) this.channelId = pl.voucher.channelId;
      const ctx = this.channelId ? await this.storage.get(this.channelId.toLowerCase()) : undefined;
      xlog({ event: "request", label: this.label, tag, orderId, status: result.status, premium: raw.includes("premium-content"),
        bodyHash: createHash("sha256").update(raw).digest("hex"), payloadType: pl?.type ?? null, channelId: this.channelId ?? null,
        maxClaimableAmount: pl?.voucher?.maxClaimableAmount ?? null, chargedCumulativeAmount: ctx?.chargedCumulativeAmount ?? null });
      return { status: result.status };
    } catch (e) {
      xlog({ event: "request-error", label: this.label, tag, orderId, channelId: this.channelId ?? null, error: e instanceof Error ? e.message : String(e) });
      return { status: 0 };
    }
  }
}

type Ctx = { dir: string; rpc: string; merchantUrl: string; seedName: string; env: Record<string, string>;
  control: Control; ports: { proxy: number; merchant: number; facilitator: number; anvil: number } };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// Log JSONL của các tiến trình trong thư mục lượt (harness đọc được; client thì không, G11).
const readJsonl = (path: string): Record<string, any>[] => existsSync(path)
  ? readFileSync(path, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];

async function waitFor<T>(f: () => T | undefined, timeoutMs: number, stepMs = 250): Promise<T | undefined> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = f();
    if (v !== undefined || Date.now() >= end) return v;
    await sleep(stepMs);
  }
}

// ch theo từng kênh trong kho file của merchant (một ảnh chụp hoặc kho đang dùng).
function storeCh(dir: string): Record<string, string> {
  const server = join(dir, "server");
  if (!existsSync(server)) return {};
  return Object.fromEntries(readdirSync(server).filter(f => f.endsWith(".json"))
    .map(f => JSON.parse(readFileSync(join(server, f), "utf8")) as { channelId: string; chargedCumulativeAmount: string })
    .map(c => [c.channelId.toLowerCase(), c.chargedCumulativeAmount]));
}

// Bộ sinh số giả ngẫu nhiên có hạt (mulberry32): lịch của workload mixed lặp lại được theo seed.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const SALT0 = `0x${"00".repeat(32)}` as Hex;

class Recorder {
  constructor(private readonly dir: string) {}
  ev(e: Record<string, unknown>) {
    appendFileSync(join(this.dir, "scenario.jsonl"), JSON.stringify({ ts: Date.now(), ...e }, (_, v) => (typeof v === "bigint" ? v.toString() : v)) + "\n");
  }
}

type Role = "honest" | "chaser" | "victim" | "adversary" | "burst" | "cap" | "xclass" | "withdrawer" | "pair" | "edge0" | "edge1" | "unpaid" | "paid";
type Ch = { role: Role; c: { label: string; channelId?: string; account: { address: Hex } }; idx: number };

// depositUnits: ký quỹ mỗi lần nạp tính theo số phí (undefined: mức tối thiểu server công bố, 10 phí).
// Mã trả về của lần mở kênh. channelId có ngay khi client ký voucher, kể cả khi cổng từ chối (402), nên kênh đã mở
// được nhận biết bằng mã 200, không bằng channelId.
const openStatus = new WeakMap<AdversaryChannel, number>();
const openedOk = (c: AdversaryChannel) => openStatus.get(c) === 200;

async function openChannels(ctx: Ctx, rec: Recorder, from: number, n: number, depositUnits: number | undefined, tag: string): Promise<AdversaryChannel[]> {
  const chans = Array.from({ length: n }, (_, i) => new AdversaryChannel(`${tag}-${from + i}`, seededKey(ctx.seedName, from + i), SALT0, 5, depositUnits));
  await Promise.all(chans.map(async (c, i) => {
    await sleep(i * 150);
    const r = await c.request("open");
    openStatus.set(c, r.status);
    rec.ev({ event: "open", label: c.label, channelId: c.channelId, status: r.status });
  }));
  return chans;
}

const byId = (a: AdversaryChannel, b: AdversaryChannel) => (BigInt(a.channelId ?? "0") < BigInt(b.channelId ?? "0") ? -1 : 1);

async function chainTime(c: AdversaryChannel) { return c.chainTime(); }

// Chạy f mỗi intervalMs tới khi stop() trả true.
async function every(intervalMs: number, stop: () => Promise<boolean> | boolean, f: () => Promise<unknown>) {
  for (;;) {
    if (await stop()) return;
    const t0 = Date.now();
    await f();
    await sleep(Math.max(0, intervalMs - (Date.now() - t0)));
  }
}

// Kênh chưa có ký quỹ trên chuỗi (lần mở bị cổng từ chối, ví dụ bộ đếm N_max của CM) thì bỏ qua và ghi sự kiện:
// initiateWithdraw với số tiền 0 bị hợp đồng revert, trước đây làm cả lượt aborted.
async function withdrawAll(chs: { c: AdversaryChannel; amount?: bigint }[], rec: Recorder) {
  const rs = await Promise.all(chs.map(async ({ c, amount }) => {
    if (!c.channelId || (await c.onchain()).balance === 0n) {
      rec.ev({ event: "initiate-skip", label: c.label, channelId: c.channelId, reason: "no deposit on chain" });
      return 0;
    }
    const r = await c.initiateWithdraw(amount);
    const s = await c.onchain();
    rec.ev({ event: "initiate", label: c.label, channelId: c.channelId, block: r.blockNumber, status: r.status, w: s.withdrawAmount, d: s.finalizeAfter });
    return s.finalizeAfter;
  }));
  return Math.max(...rs.map(Number));
}

// Trong mixed, số còn rút được có thể giảm do một claim hợp lệ. Chỉ thử lại lỗi số dư đã giải mã.
async function mixedWithdrawal(c: AdversaryChannel, half: boolean, rec: Recorder) {
  for (let attempt = 1; ; attempt++) {
    const s = await c.onchain();
    const available = s.balance - s.totalClaimed;
    const amount = half ? available / 2n : available;
    if (s.withdrawAmount > 0n) return s.finalizeAfter;
    if (amount <= 0n) {
      rec.ev({ event: "initiate-skip", label: c.label, available, reason: "balance fully claimed" });
      return 0;
    }
    try { return await withdrawAll([{ c, amount }], rec); }
    catch (error) {
      const revert = error instanceof BaseError ? error.walk(e => e instanceof ContractFunctionRevertedError) : undefined;
      if (!(revert instanceof ContractFunctionRevertedError) || revert.data?.errorName !== "WithdrawAmountExceedsAvailable" || attempt >= 4) throw error;
      rec.ev({ event: "initiate-retry", label: c.label, attempt, amount, available, reason: revert.data.errorName });
      await sleep(chain.blockTime ?? 2000);
    }
  }
}

async function finalizeAll(chs: AdversaryChannel[], rec: Recorder) {
  await Promise.all(chs.map(async c => {
    try {
      const r = await c.finalizeAtDeadline();
      rec.ev({ event: "finalize", label: c.label, channelId: c.channelId, block: r.blockNumber, status: r.status });
    } catch (e) { rec.ev({ event: "finalize-error", label: c.label, error: String((e as Error).message) }); }
  }));
}

export async function runScenario(spec: Spec, ctx: Ctx): Promise<Record<string, unknown>> {
  const rec = new Recorder(ctx.dir);
  const p = spec.params ?? {};
  const B = Number(ctx.env.XG_B ?? 1), L = Number(ctx.env.XG_LMAX ?? 30), m = Number(ctx.env.XG_M ?? 60);
  const roles: Ch[] = [];
  const out: Record<string, unknown> = { scenario: spec.scenario };
  const t0 = Date.now();
  rec.ev({ event: "scenario-start", spec });

  switch (spec.scenario) {
    // Q3: tải lành tính, không lệnh rút. k kênh, mỗi kênh R request cách nhau I ms.
    case "benign": {
      const k = Number(p.k ?? 20), R = Number(p.R ?? 40), I = Number(p.I ?? 1000);
      const chans = await openChannels(ctx, rec, 0, k, Number(p.dm ?? 200), "h");
      chans.forEach((c, i) => roles.push({ role: "honest", c, idx: i }));
      await Promise.all(chans.map(async (c, i) => {
        await sleep(i * 37);
        for (let j = 1; j < R; j++) { await c.request(`b-${j}`); await sleep(I); }
      }));
      await sleep(Number(p.tail ?? 150) * 1000);
      break;
    }
    // Q1/Q3: họ (a), chế độ lượng. B kênh chen (id nhỏ nhất, ký quỹ sâu, rút một phần nhỏ, phí luôn an toàn) và một
    // nạn nhân rút toàn bộ với một phí lộ có từ trước lệnh rút (đường i của Bổ đề 5).
    case "reservice-amt": {
      const nCh = Number(p.chasers ?? B), nV = Number(p.victims ?? 1);
      const chans = await openChannels(ctx, rec, 0, nCh + nV, Number(p.dm ?? 600), "a");
      chans.sort(byId);
      const chasers = chans.slice(0, nCh), victims = chans.slice(nCh);
      chasers.forEach((c, i) => roles.push({ role: "chaser", c, idx: i }));
      victims.forEach((c, i) => roles.push({ role: "victim", c, idx: i }));
      await sleep(Number(p.preWaitS ?? 0) * 1000);
      // Kênh chen rút trước nạn nhân nên hạn của chúng không muộn hơn (khóa nhỏ hơn bất kể id).
      await withdrawAll(chasers.map(c => ({ c, amount: 1000n })), rec);
      const d = await withdrawAll(victims.map(c => ({ c })), rec);
      const victim = victims[0];
      void victim;
      out.d = d;
      await sleep(3000);
      await Promise.all(chasers.map(c => every(Number(p.I ?? 1000), async () => (await chainTime(c)) >= d - m, () => c.request("chase"))));
      await finalizeAll([...chasers, ...victims], rec);
      await sleep(Number(p.tail ?? 90) * 1000);
      break;
    }
    // Q1/Q4: họ (b2), chế độ thời gian, phục vụ lại. B kênh chen và B + 1 nạn nhân, mọi kênh rút toàn bộ ngay sau khi
    // mở; kênh chen gửi request liên tục; nạn nhân chỉ có phí mở kênh (lộ từ t_w).
    case "reservice-time": {
      const nCh = Number(p.chasers ?? B), nV = Number(p.victims ?? B + 1);
      const chans = await openChannels(ctx, rec, 0, nCh + nV, Number(p.dm ?? 600), "t");
      chans.sort(byId);
      const chasers = chans.slice(0, nCh), victims = chans.slice(nCh);
      chasers.forEach((c, i) => roles.push({ role: "chaser", c, idx: i }));
      victims.forEach((c, i) => roles.push({ role: "victim", c, idx: i }));
      // Biến thể chaserW (đơn vị token): kênh chen chỉ rút một phần, nên phí của nó không còn toàn bộ là phí lộ; CM
      // không ưu tiên phần an toàn, EDF thường (CM-edf) thì có.
      await withdrawAll(chasers.map(c => ({ c, amount: p.chaserW === undefined ? undefined : BigInt(String(p.chaserW)) })), rec);
      const d = await withdrawAll(victims.map(c => ({ c })), rec);
      out.d = d;
      await sleep(Number(p.seenWaitS ?? 4) * 1000);
      await Promise.all(chasers.map(c => every(Number(p.I ?? 1000), async () => (await chainTime(c)) >= d - m, () => c.request("chase"))));
      await finalizeAll(chans, rec);
      await sleep(Number(p.tail ?? 90) * 1000);
      break;
    }
    // Q1/Q4: họ (b1), nhận dồn gần hạn. 2B + 1 kênh mở, được claim, rút toàn bộ; tại t* = d − m − 2,5·L mỗi kênh
    // gửi đúng một request, đồng thời, theo thứ tự id giảm dần.
    case "burst": {
      const n = Number(p.n ?? 2 * B + 1);
      const chans = await openChannels(ctx, rec, 0, n, undefined, "u");
      chans.sort(byId);
      chans.forEach((c, i) => roles.push({ role: "burst", c, idx: i }));
      await sleep(Number(p.claimWaitS ?? 150) * 1000);
      const d = await withdrawAll(chans.map(c => ({ c })), rec);
      out.d = d;
      const tStar = d - m - Math.round(Number(p.kL ?? 2.5) * L);
      out.tStar = tStar;
      while ((await chainTime(chans[0])) < tStar) await sleep(500);
      rec.ev({ event: "burst", at: await chainTime(chans[0]) });
      await Promise.all([...chans].reverse().map(async (c, i) => { await sleep(i * 20); return c.request("burst"); }));
      await finalizeAll(chans, rec);
      await sleep(Number(p.tail ?? 90) * 1000);
      break;
    }
    // Q5: n kênh, mỗi kênh một phí lộ có từ trước lệnh rút; mọi kênh rút toàn bộ gần như đồng thời.
    case "capacity": {
      const n = Number(p.n ?? 20);
      const chans = await openChannels(ctx, rec, 0, n, undefined, "n");
      chans.forEach((c, i) => roles.push({ role: "cap", c, idx: i }));
      // Chỉ kênh mở được (200) mới có ký quỹ để rút; kênh bị cổng từ chối khi mở không có lệnh rút.
      const opened = chans.filter(openedOk);
      const d = await withdrawAll(opened.map(c => ({ c })), rec);
      out.d = d;
      await finalizeAll(opened, rec);
      await sleep(Number(p.tail ?? 90) * 1000);
      break;
    }
    // Q4: tải trung thực trong cửa sổ rút. k kênh ký quỹ sâu, rút toàn bộ lệch nhau stagS giây, mỗi kênh tiếp tục gửi
    // request mỗi I ms tới d − m (mọi phí sau lệnh rút là phí lộ, nhận theo chế độ thời gian), rồi finalize.
    case "wload": {
      const k = Number(p.k ?? 6), stag = Number(p.stagS ?? 30);
      const chans = await openChannels(ctx, rec, 0, k, Number(p.dm ?? 600), "w");
      chans.forEach((c, i) => roles.push({ role: "honest", c, idx: i }));
      const ds: number[] = [];
      await Promise.all(chans.map(async (c, i) => {
        await sleep(i * stag * 1000);
        const d = await withdrawAll([{ c }], rec);
        ds.push(d);
        await sleep(Number(p.seenWaitS ?? 4) * 1000);
        await every(Number(p.I ?? 3000), async () => (await chainTime(c)) >= d - m, () => c.request("w"));
        await finalizeAll([c], rec);
      }));
      out.d = Math.max(...ds);
      await sleep(Number(p.tail ?? 90) * 1000);
      break;
    }
    // Q2, kích hoạt lớp X: k kênh trung thực và n_A kênh lớp X (ví TestWallet). Ví ở chế độ ALWAYS khi mở kênh; tới
    // switchS giây, owner đặt GASPRICE_ZERO; kênh lớp X gửi tiếp. Kết thúc sau durationS giây.
    case "xclass": {
      const k = Number(p.k ?? 20), nA = Number(p.nA ?? 1), dur = Number(p.durationS ?? 360), sw = Number(p.switchS ?? 60);
      const honest = await openChannels(ctx, rec, 0, k, 600, "h");
      honest.forEach((c, i) => roles.push({ role: "honest", c, idx: i }));
      const xs = Array.from({ length: nA }, (_, i) => new XChannel(`x-${i}`, seededKey(ctx.seedName, k + i), 50));
      for (const x of xs) { const w = await x.deploy(1_000_000_000n); rec.ev({ event: "x-deploy", label: x.label, wallet: w }); }
      for (const x of xs) { const r = await x.request("open"); rec.ev({ event: "open", label: x.label, channelId: x.channelId, status: r.status }); }
      xs.forEach((c, i) => roles.push({ role: "xclass", c, idx: i }));
      const tEnd = Date.now() + dur * 1000, tSw = Date.now() + sw * 1000;
      let switched = false;
      // xMode: gasprice (GASPRICE_ZERO, v3) | number (NUMBER_EVEN và NUMBER_ODD xen kẽ, GT-11(a) bổ sung sau dữ liệu v3).
      const xMode = String(p.xMode ?? "gasprice");
      if (xMode !== "gasprice" && xMode !== "number") throw new Error(`xMode không có: ${xMode}`);
      await Promise.all([
        ...honest.map(async (c, i) => { await sleep(i * 53); await every(Number(p.I ?? 3000), () => Date.now() >= tEnd, () => c.request("h")); }),
        ...xs.map(x => every(Number(p.xI ?? 1000), () => Date.now() >= tEnd, async () => {
          if (!switched && Date.now() >= tSw) {
            switched = true;
            out.switchAtMs = Date.now();
            await Promise.all(xs.map(async (y, i) => { const r = await y.setMode(xMode === "number" ? 4 + (i % 2) : 3); rec.ev({ event: "x-switch", label: y.label, block: r.blockNumber, status: r.status }); }));
          }
          return x.request("x");
        })),
      ]);
      out.sigInvalidAtH = xs.map(x => x.channelId?.toLowerCase()).filter(Boolean);
      await sleep(Number(p.tail ?? 70) * 1000);
      break;
    }
    // R4 vòng 2 (campaign v5): lệnh rút trên kênh lớp F trong lúc một lô có hàng lớp X đang bay và thất bại. nF kênh lớp F
    // và nX kênh lớp X mở; X* là kênh lớp X có id nhỏ nhất, kênh lớp F có id nhỏ hơn X* đứng yên sau lần mở. Trong các kênh
    // lớp F còn lại, B − 1 kênh id nhỏ nhất ("pair") gửi mỗi I ms cùng X*, nên mỗi lô (khóa vô hạn, theo id) là X* cùng
    // chúng; các kênh còn lại ("paid") cũng gửi mỗi I ms, giữ cho lượt gửi chạy tiếp. Khi proxy nhận một claim mà lần mark
    // gần nhất có cả X* và W (pair id nhỏ nhất), tức sau bước mô phỏng trước của engine, W rút toàn bộ; lệnh rút được thấy
    // trong khi proxy còn giữ claim (landingDelayMs), nên hàng của W thành gấp lúc lô đang bay. Ngay khi facilitator đã phát
    // claim (sau mô phỏng và estimateGas của nó), ví của X* chuyển sang NEVER trước khối kế tiếp (forceMode), nên claim
    // revert trên chuỗi và có mã giao dịch; một claim bị facilitator từ chối khi mô phỏng thì không có mã và làm lượt
    // inconclusive (harness/verdict.ts). Kẻ tấn công chỉ cần thấy giao dịch claim trong mempool và xếp giao dịch của mình
    // lên trước. W gửi thêm post request rồi
    // dừng, finalize ở d; các kênh khác gửi tới d(W) − m. Spec đặt XG_B ≥ 2 (hồ sơ capacity).
    case "xwithdraw": {
      const nF = Number(p.nF ?? 10), nX = Number(p.nX ?? 3), I = Number(p.I ?? 3000);
      if (B < 2) throw new Error("xwithdraw: cần XG_B >= 2");
      const fs = await openChannels(ctx, rec, 0, nF, Number(p.dm ?? 600), "f");
      const xs = Array.from({ length: nX }, (_, i) => new XChannel(`x-${i}`, seededKey(ctx.seedName, nF + i), Number(p.xdm ?? 300)));
      for (const x of xs) { const w = await x.deploy(1_000_000_000n); rec.ev({ event: "x-deploy", label: x.label, wallet: w }); }
      for (const x of xs) { const r = await x.request("open"); rec.ev({ event: "open", label: x.label, channelId: x.channelId, status: r.status }); }
      const id = (c: { channelId?: string }) => BigInt(c.channelId ?? "0");
      const xStar = xs.filter(x => x.channelId).sort((a, b) => (id(a) < id(b) ? -1 : 1))[0];
      if (!xStar) throw new Error("xwithdraw: không kênh lớp X nào mở được");
      const live = fs.filter(openedOk).sort(byId);
      const above = live.filter(c => id(c) > id(xStar));
      const pair = above.slice(0, B - 1), paid = above.slice(B - 1);
      const idle = live.filter(c => id(c) < id(xStar));
      const w = pair[0];
      out.feasible = Boolean(w) && paid.length >= 1;
      rec.ev({ event: "xw-roles", xStar: xStar.channelId, w: w?.channelId ?? null, pair: pair.map(c => c.channelId), paid: paid.map(c => c.channelId),
        idle: idle.map(c => c.channelId), feasible: out.feasible });
      xs.forEach((c, i) => roles.push({ role: "xclass", c, idx: i }));
      pair.forEach((c, i) => roles.push({ role: i === 0 ? "withdrawer" : "pair", c, idx: i }));
      paid.forEach((c, i) => roles.push({ role: "paid", c, idx: i }));
      idle.forEach((c, i) => roles.push({ role: "honest", c, idx: i }));
      if (!out.feasible) { await sleep(Number(p.tail ?? 90) * 1000); break; }
      const proxyLog = join(ctx.dir, `proxy-facilitator-${ctx.ports.proxy}.jsonl`);
      const engineLog = join(ctx.dir, `engine-${ctx.ports.merchant}.jsonl`);
      const facLog = join(ctx.dir, `facilitator-${ctx.ports.facilitator}.jsonl`);
      const lc = (v?: string) => (v ?? "").toLowerCase();
      // Dừng theo thời gian chuỗi: mọi kênh gửi tới d(W) − m; W dừng ngay khi bộ kích bắn.
      let wStopped = false, stopAll = false, dW = 0;
      const done = async () => stopAll || (dW > 0 && (await chainTime(w)) >= dW - m);
      const r = rng(spec.seed * 1_000_003 + 29);
      const senders = [xStar, ...pair, ...paid].map(c => (async () => {
        await sleep(Math.floor(r() * I));
        await every(I, async () => (c === w && wStopped) || (await done()), () => c.request(c === xStar ? "x" : "f"));
      })());
      // Bộ kích: đợi lô đầu tiên có cả X* và W, sau armS giây.
      await sleep(Number(p.armS ?? 120) * 1000);
      const armed = Date.now();
      const hit = await waitFor(() => {
        const sent = readJsonl(proxyLog).filter(e => e.event === "received" && e.op === "settle" && e.type === "claim" && e.ts >= armed);
        if (!sent.length) return undefined;
        const marks = readJsonl(engineLog).filter(e => e.event === "claim-mark" && e.sMarkMs <= sent[sent.length - 1].ts);
        const last = marks[marks.length - 1];
        const rows = new Set<string>((last?.rows ?? []).map((r: { id: string }) => lc(r.id)));
        return rows.has(lc(xStar.channelId)) && rows.has(lc(w.channelId)) ? { mark: last.claimId, at: sent[sent.length - 1].ts } : undefined;
      }, Number(p.waitS ?? 600) * 1000, 200);
      out.trigger = hit ?? null;
      rec.ev({ event: "xw-trigger", hit: hit ?? null });
      if (hit) {
        wStopped = true;
        const [d] = await Promise.all([
          withdrawAll([{ c: w }], rec),
          (async () => {
            const bc = await waitFor(() => readJsonl(facLog).find(e => (e.event === "claim-send" || e.event === "claim-broadcast") && e.ts >= hit.at), 120_000, 20);
            const mode = await xStar.forceMode(1);
            rec.ev({ event: "x-switch", label: xStar.label, mode, via: "storage", broadcast: bc ?? null, at: Date.now() });
          })(),
        ]);
        dW = Number(d);
        out.d = dW;
        await sleep(Number(p.seenWaitS ?? 4) * 1000);
        for (let j = 0; j < Number(p.post ?? 2); j++) { await w.request("post"); await sleep(1000); }
        while ((await chainTime(w)) < dW) await sleep(1000);
        await finalizeAll([w], rec);
      } else stopAll = true;
      await Promise.all(senders);
      // Kênh paid còn nhiều phí chưa claim khi dừng gửi; đợi worker claim hết để mọi claim có kết quả trong lượt.
      await sleep(Number(p.tail ?? 180) * 1000);
      break;
    }
    // (R), B-SR12 (PH-03, PH-04). Chạy ở hồ sơ capacity: proxy giữ mỗi claim landingDelayMs, vẫn trong G4, nên claim mà
    // worker gửi ngay trước lần kill vào khối sau lần khởi động lại. k kênh gửi R1 request; harness chụp kho merchant;
    // mỗi kênh gửi thêm R2 request; ngay khi proxy nhận claim kế tiếp, merchant bị kill và kho lùi về ảnh chụp; merchant
    // lên lại và mỗi kênh gửi request mỗi I ms tới postS giây sau cận G4 của claim đó. Không có phí nào được commit giữa
    // lúc claim được đánh dấu và lúc kill (client đứng yên ở pha đó). Spec đặt XG_B ≥ k để một claim phủ mọi kênh.
    case "recovery": {
      const k = Number(p.k ?? 3), R1 = Number(p.R1 ?? 5), R2 = Number(p.R2 ?? 5), I = Number(p.I ?? 1000);
      const postS = Number(p.postS ?? 40);
      const chans = await openChannels(ctx, rec, 0, k, Number(p.dm ?? 50), "r");
      chans.forEach((c, i) => roles.push({ role: "honest", c, idx: i }));
      const opened = chans.filter(openedOk);
      const round = (n: number, tag: string) => Promise.all(opened.map(async (c, i) => {
        await sleep(i * 37);
        for (let j = 0; j < n; j++) { await c.request(`${tag}-${j}`); await sleep(I); }
      }));
      await round(R1, "r1");
      await sleep(2000);
      const snap = ctx.control.snapshotStore("store-snapshot");
      rec.ev({ event: "snapshot", path: "store-snapshot", ch: storeCh(snap) });
      await round(R2, "r2");
      await sleep(2000);
      rec.ev({ event: "before-crash", ch: storeCh(ctx.control.storeDir) });
      const proxyLog = join(ctx.dir, `proxy-facilitator-${ctx.ports.proxy}.jsonl`);
      const after = Date.now();
      const sent = await waitFor(() => readJsonl(proxyLog).find(e => e.event === "received" && e.op === "settle" && e.type === "claim" && e.ts >= after),
        Number(p.claimWaitS ?? 150) * 1000);
      if (!sent) throw new Error("recovery: không có claim nào được gửi trong thời gian chờ");
      rec.ev({ event: "claim-sent", sentAtMs: sent.ts, idx: sent.idx });
      const r = await ctx.control.restartMerchant({ rollbackTo: snap });
      // Cận G4 của claim đó (kể từ lúc proxy nhận, không sớm hơn mốc s của nó), cộng biên ghi log.
      const lateAfterMs = sent.ts + L * 1000 + 5000;
      rec.ev({ event: "rollback-restart", ...r, lateAfterMs, ch: storeCh(ctx.control.storeDir) });
      out.restart = { ...r, claimSentAtMs: sent.ts, lateAfterMs };
      const until = Math.max(r.upAtMs, lateAfterMs) + postS * 1000;
      await Promise.all(opened.map(async (c, i) => { await sleep(i * 37); await every(I, () => Date.now() >= until, () => c.request("r3")); }));
      await sleep(Number(p.tail ?? 60) * 1000);
      break;
    }
    // (E), B-SR6: k kênh gửi R request mỗi I ms; rồi mỗi kênh gửi thêm một request đồng thời, và ngay khi các phản hồi
    // về, merchant bị kill (không lùi kho) và khởi động lại; sau đó mỗi kênh gửi tiếp R2 request. Với CM, voucher của
    // mọi phản hồi đã ghi bền; với CM-noE, voucher trong khoảng ghi trễ (XG_NOE_DEFER_MS) mất cùng tiến trình.
    case "crash-e": {
      const k = Number(p.k ?? 3), R = Number(p.R ?? 8), R2 = Number(p.R2 ?? 6), I = Number(p.I ?? 500);
      const chans = await openChannels(ctx, rec, 0, k, Number(p.dm ?? 50), "e");
      chans.forEach((c, i) => roles.push({ role: "honest", c, idx: i }));
      const opened = chans.filter(openedOk);
      await Promise.all(opened.map(async (c, i) => { await sleep(i * 37); for (let j = 0; j < R; j++) { await c.request(`e1-${j}`); await sleep(I); } }));
      const last = await Promise.all(opened.map(c => c.request("last")));
      const r = await ctx.control.restartMerchant();
      rec.ev({ event: "crash-restart", ...r, lastStatus: last.map(x => x.status), ch: storeCh(ctx.control.storeDir) });
      out.crash = r;
      await sleep(3000);
      await Promise.all(opened.map(async (c, i) => { await sleep(i * 37); for (let j = 0; j < R2; j++) { await c.request(`e2-${j}`); await sleep(I); } }));
      await sleep(Number(p.tail ?? 70) * 1000);
      break;
    }
    // (S′), B-SR8 bổ sung (09 Bổ đề 3′, phản ví dụ PR2-01 A): một kênh ký quỹ dm phí; payer rút một phần wUnits phí;
    // trong khoảng L trước d − m (từ d − m − lateS), payer dùng thêm fees phí (đều trong bal − w, chế độ lượng) rồi xin
    // refund rUnits phí. Proxy giữ chữ ký refund (relay chậm). Payer finalize ở d, rồi relay refundWithSignature một
    // mình. Như bước 4 của phản ví dụ, mọi lần chọn lô sau lúc ký refund có s + L > d − m, nên (W) hạ đích về
    // min(ch, bal_s − w). Spec đặt XG_PERIOD dài hơn lượt, nên phí an toàn không được claim theo chu kỳ trước đó.
    case "refund-late": {
      const dm = Number(p.dm ?? 10), wU = BigInt(String(p.wUnits ?? 5)), nF = Number(p.fees ?? 4);
      await ctx.control.proxyFault({ op: "settle", type: "refund", action: "withhold", times: 1 });
      const [c] = await openChannels(ctx, rec, 0, 1, dm, "f");
      roles.push({ role: "victim", c, idx: 0 });
      if (!openedOk(c)) throw new Error("refund-late: không mở được kênh");
      const price = await c.charged();
      const d = await withdrawAll([{ c, amount: wU * price }], rec);
      out.d = d;
      const start = d - m - Number(p.lateS ?? Math.floor(L / 2));
      while ((await chainTime(c)) < start) await sleep(1000);
      rec.ev({ event: "late-window", at: await chainTime(c), start, dMinusM: d - m });
      for (let j = 0; j < nF; j++) { await c.request(`fee-${j}`); await sleep(Number(p.I ?? 1000)); }
      const ch = await c.charged();
      const r = p.rUnits === null ? undefined : BigInt(String(p.rUnits ?? 5)) * price;
      const refund = await c.refund("late", r);
      rec.ev({ event: "refund", ...refund, amount: r, price, ch, onchain: await c.onchain() });
      await finalizeAll([c], rec);
      const proxyLog = join(ctx.dir, `proxy-facilitator-${ctx.ports.proxy}.jsonl`);
      const withheld = readJsonl(proxyLog).filter(e => e.event === "withheld" && e.type === "refund");
      out.withheld = withheld.length;
      if (withheld.length) {
        const pl = withheld[0].paymentPayload.payload as { amount: string; refundNonce: string; refundAuthorizerSignature: Hex };
        const relayed = await c.relayRefund(pl);
        rec.ev({ event: "late-relay", ...relayed, amount: pl.amount, nonce: pl.refundNonce });
        out.lateRelay = relayed.status;
      }
      rec.ev({ event: "final", onchain: await c.onchain() });
      await sleep(Number(p.tail ?? 60) * 1000);
      break;
    }
    // (T) ràng buộc lúc ghi và Δ. k kênh, mỗi kênh rút toàn bộ, lệch nhau stagS giây để các cửa sổ không chồng lên nhau.
    // mode "pair" (hồ sơ capacity): tại d − leadS mỗi kênh gửi hai request liền nhau, request 2 gửi ngay khi request 1 có
    // phản hồi. leadS nằm giữa một khe và hai khe (d − m − 2(L + Δ) < d − leadS < d − m − (L + Δ)): phí 1 trả được; phí 2 chỉ
    // trả được nếu chưa có giao dịch nào bay. Worker gửi phí 1 giữa lúc nhận và lúc ghi phí 2 thì phí 2 không còn khe.
    // mode "edge" (hồ sơ fast): mỗi kênh gửi một request sao cho phí được ghi trong edgeMs ms trước mốc d − m − L (edge0) hoặc
    // d − m − L − 1 (edge1), xen kẽ theo kênh. Mốc gửi trừ đi độ trễ từ lúc gửi tới lúc ghi mà kênh đó vừa đo được.
    case "bind": {
      const mode = String(p.mode ?? "pair"), k = Number(p.k ?? 4), stag = Number(p.stagS ?? 75);
      if (mode !== "pair" && mode !== "edge") throw new Error(`bind: mode không có: ${mode}`);
      const chans = await openChannels(ctx, rec, 0, k, Number(p.dm ?? 50), "b");
      chans.forEach((c, i) => roles.push({ role: mode === "pair" ? "pair" : i % 2 ? "edge1" : "edge0", c, idx: i }));
      const r = rng(spec.seed * 1_000_003 + 17);
      const [lo, hi] = (p.edgeMs as [number, number] | undefined) ?? [25, 200];
      const early = chans.map(() => Math.round(lo + r() * (hi - lo)));
      await Promise.all(chans.filter(openedOk).map(async (c, i) => {
        const idx = chans.indexOf(c);
        await sleep(i * stag * 1000);
        const lat: number[] = [];
        if (mode === "edge") for (let j = 0; j < 4; j++) {
          const t = Date.now();
          await c.request("warm");
          lat.push(Date.now() - t);
          await sleep(500);
        }
        const d = await withdrawAll([{ c }], rec);
        if (!d) return;
        const until = async (ms: number) => { while (Date.now() < ms - 20) await sleep(Math.min(1000, Math.max(1, ms - 20 - Date.now()))); while (Date.now() < ms) await new Promise(setImmediate); };
        if (mode === "pair") {
          await until((d - Number(p.leadS ?? 100)) * 1000);
          const t1 = Date.now(), a = await c.request("pair-1");
          const t2 = Date.now(), b = await c.request("pair-2");
          rec.ev({ event: "pair", label: c.label, channelId: c.channelId, d, t1, t2, status: [a.status, b.status] });
        } else {
          const mark = (d - m - L - (idx % 2)) * 1000;
          const latency = lat.sort((x, y) => x - y)[lat.length >> 1] ?? 60;
          await until(mark - early[idx] - latency);
          const t1 = Date.now(), a = await c.request("edge");
          rec.ev({ event: "edge", label: c.label, channelId: c.channelId, d, mark, earlyMs: early[idx], latency, t1, t2: Date.now(), status: a.status });
        }
        await finalizeAll([c], rec);
      }));
      await sleep(Number(p.tail ?? 60) * 1000);
      break;
    }
    // GT-10 (T6, đối chứng của testbed): facilitator ngừng outS giây. 2k kênh mở và được claim hết (U = 0); ngay trước lúc
    // ngừng, nửa "unpaid" gửi thêm fees phí (U > 0); rồi proxy trả 502 cho mọi /settle và /verify, mọi kênh rút toàn bộ. Hết
    // outS giây kể từ lệnh rút thì proxy chuyển tiếp lại; payer finalize ở d. outS > D: hạn rút rơi trong cửa sổ ngừng.
    case "outage": {
      const k = Number(p.k ?? 3), fees = Number(p.fees ?? 3), outS = Number(p.outS ?? 930);
      const chans = await openChannels(ctx, rec, 0, 2 * k, Number(p.dm ?? 50), "g");
      chans.sort(byId);
      chans.forEach((c, i) => roles.push({ role: i < k ? "unpaid" : "paid", c, idx: i }));
      const opened = chans.filter(openedOk);
      const settled = async (c: AdversaryChannel) => (await c.onchain()).totalClaimed >= (await c.charged());
      const until = Date.now() + Number(p.claimWaitS ?? 200) * 1000;
      for (;;) {
        if ((await Promise.all(opened.map(settled))).every(Boolean)) break;
        if (Date.now() >= until) throw new Error("outage: chưa claim hết phí mở kênh trước lúc ngừng");
        await sleep(2000);
      }
      const unpaid = opened.filter(c => chans.indexOf(c) < k);
      await Promise.all(unpaid.map(async c => { for (let j = 0; j < fees; j++) await c.request(`u-${j}`); }));
      const startMs = Date.now();
      await ctx.control.proxyFault({ op: "settle", action: "error502", times: 1_000_000 });
      await ctx.control.proxyFault({ op: "verify", action: "error502", times: 1_000_000 });
      const before = await Promise.all(opened.map(async c => ({ label: c.label, channelId: c.channelId, U: (await c.charged()) - (await c.onchain()).totalClaimed })));
      rec.ev({ event: "outage-start", startMs, U: before });
      const d = await withdrawAll(opened.map(c => ({ c })), rec);
      out.d = d;
      const tw = Date.now();
      await Promise.all([
        finalizeAll(opened, rec),
        (async () => {
          await sleep(Math.max(0, tw + outS * 1000 - Date.now()));
          await ctx.control.proxyFault({ op: "clear" });
          out.outage = { startMs, endMs: Date.now(), withdrawMs: tw, d, U: before.map(x => ({ channelId: x.channelId, U: x.U.toString() })) };
          rec.ev({ event: "outage-end" });
        })(),
      ]);
      await sleep(Number(p.tail ?? 130) * 1000);
      break;
    }
    // Tải thực tế, không đối thủ: k kênh, request với khoảng cách mũ trung bình I ms trong durationS giây. Một tỷ lệ fW
    // kênh rút (toàn bộ hoặc một nửa phần rút được, theo hạt) tại một lúc ngẫu nhiên trong [30, withdrawByS] giây và
    // vẫn dùng dịch vụ tới d, rồi finalize. Lịch sinh từ spec.seed, lặp lại được.
    case "mixed": {
      const k = Number(p.k ?? 24), dur = Number(p.durationS ?? 300), I = Number(p.I ?? 2500), fW = Number(p.fW ?? 0.25);
      const byS = Number(p.withdrawByS ?? 150);
      const chans = await openChannels(ctx, rec, 0, k, Number(p.dm ?? 400), "m");
      const plan = chans.map((c, i) => {
        const r = rng(spec.seed * 1_000_003 + i);
        const withdraws = r() < fW;
        return { c, i, r, withdrawAtS: withdraws ? 30 + r() * (byS - 30) : undefined, half: r() < 0.5 };
      });
      plan.forEach(x => roles.push({ role: x.withdrawAtS === undefined ? "honest" : "withdrawer", c: x.c, idx: x.i }));
      const tStart = Date.now();
      const gap = (x: { r: () => number }) => -Math.log(1 - x.r()) * I;
      const ds: number[] = [];
      await Promise.all(plan.filter(x => openedOk(x.c)).map(async x => {
        await sleep(gap(x));
        if (x.withdrawAtS === undefined) {
          while (Date.now() - tStart < dur * 1000) { await x.c.request("m"); await sleep(gap(x)); }
          return;
        }
        while (Date.now() - tStart < x.withdrawAtS * 1000) { await x.c.request("m"); await sleep(gap(x)); }
        const d = await mixedWithdrawal(x.c, x.half, rec);
        if (!d) return;
        ds.push(d);
        while ((await chainTime(x.c)) < d) { await x.c.request("mw"); await sleep(gap(x)); }
        await finalizeAll([x.c], rec);
      }));
      out.d = ds.length ? Math.max(...ds) : null;
      await sleep(Number(p.tail ?? 90) * 1000);
      break;
    }
    default:
      throw new Error(`scenario không có: ${spec.scenario}`);
  }
  out.roles = roles.map(r => ({ role: r.role, idx: r.idx, label: r.c.label, channelId: r.c.channelId ?? null, payer: r.c.account.address }));
  out.durationS = Math.round((Date.now() - t0) / 1000);
  rec.ev({ event: "scenario-end", durationS: out.durationS });
  return out;
}
