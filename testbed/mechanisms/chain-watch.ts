// Theo dõi trạng thái kênh trên chuỗi bằng thăm dò sự kiện của x402BatchSettlement (03 mục 6.6: "theo dõi sự kiện
// WithdrawInitiated"). Mọi cấu hình chạy engine (CM, ablation, B2, B3b, B4, B4q, B5) dùng chung, nên cùng một độ trễ
// quan sát. Với cấu hình có protections, lát cắt h có checkpoint ghi bền và sống qua khởi động lại (09 mục 1.4 "Đọc cũ").
// Mỗi lệnh rút được ghi kèm độ trễ quan sát thật: thời điểm tiến trình thấy sự kiện trừ timestamp khối (τ đo được).
// Không import mã SDK; chỉ đọc chuỗi qua viem.
import { createPublicClient, http, parseAbi, parseAbiItem, TransactionReceiptNotFoundError, type Hex, type PublicClient } from "viem";
import { chain, CONTRACTS } from "../shared/config.js";
import { readSaved, saveDurably } from "../shared/durable.js";

const EV = {
  Deposited: parseAbiItem("event Deposited(bytes32 indexed channelId, address indexed sender, uint128 amount, uint128 newBalance)"),
  Claimed: parseAbiItem("event Claimed(bytes32 indexed channelId, address indexed sender, uint128 claimAmount, uint128 newTotalClaimed)"),
  WithdrawInitiated: parseAbiItem("event WithdrawInitiated(bytes32 indexed channelId, uint128 amount, uint40 finalizeAfter)"),
  WithdrawFinalized: parseAbiItem("event WithdrawFinalized(bytes32 indexed channelId, address indexed sender, uint128 amount)"),
  Refunded: parseAbiItem("event Refunded(bytes32 indexed channelId, address indexed sender, uint128 amount)"),
};

export type OnChain = {
  bal: bigint; tc: bigint; w: bigint;
  d?: number;              // finalizeAfter của lệnh rút đang chờ
  tw?: number;             // timestamp khối của WithdrawInitiated
  seenAtMs?: number;       // lúc tiến trình này thấy WithdrawInitiated
  reducedAtMs?: number;    // lúc thấy sự kiện làm giảm số dư (WithdrawFinalized, Refunded)
};

export type WatchEvent = { kind: string; channelId: string; block: bigint; logIndex: number; ts: number; seenAtMs: number; tx: Hex; args: Record<string, unknown> };
type WatchCheckpoint = { h: string; state: [string, Omit<OnChain, "bal" | "tc" | "w"> & { bal: string; tc: string; w: string }][] };
const nonceAbi = parseAbi(["function refundNonce(bytes32 channelId) view returns (uint256)"]);

export class ChainWatch {
  readonly client: PublicClient;
  private state = new Map<string, OnChain>();
  private readonly blockTs = new Map<bigint, number>();
  private next?: bigint;
  private timer?: NodeJS.Timeout;
  private running = false;
  private listeners: ((e: WatchEvent) => void)[] = [];
  private readonly waiters = new Set<{ block: bigint; resolve: (observed: boolean) => void }>();
  synced = false;
  lastBlock = 0n;

  constructor(rpcUrl: string, private readonly pollMs = 1000, private readonly log: (e: Record<string, unknown>) => void = () => {},
    private readonly checkpoint?: string) {
    this.client = createPublicClient({ chain, transport: http(rpcUrl, { batch: false, retryCount: 2 }) }) as PublicClient;
  }

  onEvent(cb: (e: WatchEvent) => void) { this.listeners.push(cb); }

  get(channelId: string): OnChain {
    return this.state.get(channelId.toLowerCase()) ?? { bal: 0n, tc: 0n, w: 0n };
  }

  all(): Map<string, OnChain> { return this.state; }

  refundNonce(channelId: Hex, h = this.lastBlock) {
    return this.client.readContract({ address: CONTRACTS.batchSettlement, abi: nonceAbi, functionName: "refundNonce", args: [channelId], blockNumber: h });
  }

  async start(fromBlock?: bigint) {
    const resume = this.checkpoint ? await readSaved<WatchCheckpoint>(this.checkpoint) : undefined;
    this.lastBlock = resume ? BigInt(resume.h) : (fromBlock === undefined ? await this.client.getBlockNumber() : fromBlock - 1n);
    this.next = this.lastBlock + 1n;
    if (resume) this.state = new Map(resume.state.map(([id, saved]) => [id, { ...saved,
      bal: BigInt(saved.bal), tc: BigInt(saved.tc), w: BigInt(saved.w) }]));
    this.running = true;
    await this.poll();
    this.synced = true;
    const loop = async () => {
      if (!this.running) return;
      try { await this.poll(); } catch (e) { this.log({ event: "watch-error", error: String((e as Error).message ?? e) }); }
      if (this.running) this.timer = setTimeout(loop, this.pollMs);
    };
    this.timer = setTimeout(loop, this.pollMs);
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    for (const waiter of this.waiters) waiter.resolve(false);
    this.waiters.clear();
  }

  private waitForBlock(block: bigint): Promise<boolean> {
    if (!this.running) return Promise.resolve(false);
    if (this.lastBlock >= block) return Promise.resolve(true);
    return new Promise(resolve => this.waiters.add({ block, resolve }));
  }

  // Đợi tới khi lát cắt h làm điều kiện đúng (kiểm lại sau mỗi vòng thăm dò), tối đa timeoutMs.
  async waitUntil(pred: () => boolean, timeoutMs: number): Promise<boolean> {
    const end = Date.now() + timeoutMs;
    while (!pred()) {
      const left = end - Date.now();
      if (!this.running || left <= 0) return pred();
      await Promise.race([this.waitForBlock(this.lastBlock + 1n), new Promise(resolve => setTimeout(resolve, left))]);
    }
    return true;
  }

  // Receipt xác định khối kể cả với claim revert hoặc no-op không phát sự kiện Claimed.
  async observeClaim(hash: Hex): Promise<{ block: bigint; blockTs: number; status: "success" | "reverted" } | undefined> {
    while (this.running) {
      const next = this.lastBlock + 1n;
      try {
        const receipt = await this.client.getTransactionReceipt({ hash });
        const block = receipt.blockNumber;
        const blockTs = await this.ts(block);
        if (await this.waitForBlock(block)) return { block, blockTs, status: receipt.status };
        return undefined;
      } catch (e) {
        if (!(e instanceof TransactionReceiptNotFoundError)) this.log({ event: "claim-watch-error", tx: hash, error: String(e) });
      }
      if (!(await this.waitForBlock(next))) return undefined;
    }
  }

  private async ts(block: bigint): Promise<number> {
    let t = this.blockTs.get(block);
    if (t === undefined) {
      t = Number((await this.client.getBlock({ blockNumber: block })).timestamp);
      this.blockTs.set(block, t);
    }
    return t;
  }

  // Một vòng: đọc mọi sự kiện mới, cập nhật trạng thái theo thứ tự (khối, chỉ số log).
  async poll() {
    const head = await this.client.getBlockNumber();
    if (this.next === undefined || head < this.next) return;
    const logs = await this.client.getLogs({
      address: CONTRACTS.batchSettlement as Hex, events: Object.values(EV), fromBlock: this.next, toBlock: head,
    });
    logs.sort((a, b) => (a.blockNumber === b.blockNumber ? (a.logIndex ?? 0) - (b.logIndex ?? 0) : a.blockNumber! < b.blockNumber! ? -1 : 1));
    const timestamps = new Map(await Promise.all([...new Set(logs.map(l => l.blockNumber!))].map(async block => [block, await this.ts(block)] as const)));
    const seenAtMs = Date.now();
    const updated = new Map(this.state);
    const events: WatchEvent[] = [];
    for (const l of logs) {
      const args = (l as unknown as { args: Record<string, unknown> }).args;
      const id = String(args.channelId).toLowerCase();
      const s = { ...(updated.get(id) ?? { bal: 0n, tc: 0n, w: 0n }) };
      const ts = timestamps.get(l.blockNumber!)!;
      switch (l.eventName) {
        case "Deposited": s.bal = args.newBalance as bigint; break;
        case "Claimed": s.tc = args.newTotalClaimed as bigint; break;
        case "WithdrawInitiated":
          s.w = args.amount as bigint; s.d = Number(args.finalizeAfter); s.tw = ts; s.seenAtMs = seenAtMs; break;
        case "WithdrawFinalized":
          s.bal -= args.amount as bigint; s.w = 0n; s.d = undefined; s.tw = undefined; s.seenAtMs = undefined; s.reducedAtMs = seenAtMs; break;
        case "Refunded": {
          const r = args.amount as bigint;
          s.bal -= r; s.reducedAtMs = seenAtMs;
          if (s.w > 0n) { s.w = r >= s.w ? 0n : s.w - r; if (s.w === 0n) { s.d = undefined; s.tw = undefined; } }
          break;
        }
      }
      updated.set(id, s);
      events.push({ kind: l.eventName!, channelId: id, block: l.blockNumber!, logIndex: l.logIndex!, ts, seenAtMs, tx: l.transactionHash!, args });
    }
    if (this.checkpoint) await saveDurably(this.checkpoint, { h: head, state: [...updated] });
    this.state = updated;
    this.lastBlock = head;
    this.next = head + 1n;
    for (const waiter of this.waiters) if (waiter.block <= head) {
      this.waiters.delete(waiter);
      waiter.resolve(true);
    }
    for (const ev of events) {
      if (ev.kind === "WithdrawInitiated") this.log({ event: "withdraw-seen", channelId: ev.channelId, tx: ev.tx, logIndex: ev.logIndex,
        block: ev.block, h: head, blockTs: ev.ts, seenAtMs, tauObsMs: seenAtMs - ev.ts * 1000, d: ev.args.finalizeAfter, w: ev.args.amount });
      for (const cb of this.listeners) cb(ev);
    }
  }
}
