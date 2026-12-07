// Phán quyết của một lượt (04 mục 14.4; bổ sung v2.3 ở docs/reports/protocol_v2_3.md), chỉ từ dữ liệu thô trong thư mục lượt và từ chuỗi (oracle đọc riêng):
//   - kiểm hạn theo kênh: P2 tại d − m + 1 (phát biểu của Bổ đề 5) và phần lộ chưa trả tại d (sắp mất khi finalize);
//   - tổn thất theo nhãn của oracle (oracle.json), không dùng "charged − claimed";
//   - request: gửi, phục vụ, từ chối theo lý do (log client và log cổng nhận);
//   - claim: số giao dịch, thất bại theo loại (mô phỏng, giao dịch, ước lượng gas), gas thực trả;
//   - giả định đo được: L_eff từ lúc đánh dấu đang bay tới khi thấy kết quả trong lát cắt h của engine;
//     độ trễ quan sát τ của từng sự kiện WithdrawInitiated;
//   - B-SR11: facilitator báo thành công cho claim không có hiệu ứng; B-SR13: gas trả cho claim revert hoặc no-op;
//   - đối chiếu sổ phí (hook của merchant) với log client theo từng request;
//   - kịch bản recovery (vị trí bị dùng lại, kênh kẹt, khoảng tĩnh lặng) và refund-late (chữ ký bị giữ, relay muộn).
// Thiếu dữ liệu được ghi là null. Harness thêm --live khi Anvil của chính lượt này còn chạy.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, http, isHash, parseAbiItem, TransactionReceiptNotFoundError, type Hex } from "viem";
import { chain, CONTRACTS, RPC_URL } from "../shared/config.js";
import { buildLedger, type Observation } from "./ledger.js";
import { queueTiming } from "./queue-timing.js";

const dir = process.argv[2];
if (!dir) throw new Error("Usage: verdict.ts <run-dir>");
const live = process.argv.includes("--live");
const reanalysis = existsSync(join(dir, "verdict.json"));
const J = (f: string) => (existsSync(join(dir, f)) ? JSON.parse(readFileSync(join(dir, f), "utf8")) : null);
const L = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)) : []);
const big = (v: unknown) => BigInt(String(v ?? 0));
const finite = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : null;
const txHash = (v: unknown) => typeof v === "string" && isHash(v) ? v.toLowerCase() as Hex : null;

const manifest = J("manifest.json");
const spec = J("spec.json");
const sdkWorker = spec.config === "B1" || spec.config === "B3a";
const scen = J("scenario.json") ?? {};
const oracle = J("oracle.json");
const env = manifest.env as Record<string, string>;
const Lmax = Number(env.XG_LMAX), m = Number(env.XG_M), tauDecl = Number(env.XG_TAU);
const port = manifest.ports.merchant, facPort = manifest.ports.facilitator, proxyPort = manifest.ports.proxy;

const client = createPublicClient({ chain, transport: http(RPC_URL, { timeout: 120_000 }) });
const EV = {
  Deposited: parseAbiItem("event Deposited(bytes32 indexed channelId, address indexed sender, uint128 amount, uint128 newBalance)"),
  Claimed: parseAbiItem("event Claimed(bytes32 indexed channelId, address indexed sender, uint128 claimAmount, uint128 newTotalClaimed)"),
  WithdrawInitiated: parseAbiItem("event WithdrawInitiated(bytes32 indexed channelId, uint128 amount, uint40 finalizeAfter)"),
  WithdrawFinalized: parseAbiItem("event WithdrawFinalized(bytes32 indexed channelId, address indexed sender, uint128 amount)"),
  Refunded: parseAbiItem("event Refunded(bytes32 indexed channelId, address indexed sender, uint128 amount)"),
};

async function main() {
  const op = J("oracle-params.json");
  // Sự kiện chuỗi của lượt: đọc từ RPC lúc lượt vừa xong và lưu ra chain-events.jsonl; nếu file đã có (tính lại sau
  // khi Anvil đã dừng), đọc từ file.
  type Ev = { eventName: string; blockNumber: bigint; logIndex: number; transactionHash: string; args: Record<string, unknown>; ts: number };
  const evFile = join(dir, "chain-events.jsonl");
  let logs: Ev[];
  const ts = new Map<bigint, number>();
  if (existsSync(evFile)) {
    logs = L("chain-events.jsonl").map(e => ({ ...e, blockNumber: BigInt(e.blockNumber),
      args: Object.fromEntries(Object.entries(e.args as Record<string, unknown>).map(([k, v]) => [k, typeof v === "string" && /^\d+$/.test(v) ? BigInt(v) : v])) }));
    for (const l of logs) ts.set(l.blockNumber, l.ts);
  } else {
    if (!live) throw new Error("Thiếu chain-events.jsonl cho phân tích ngoại tuyến");
    const fromBlock = BigInt(op.startBlock), toBlock = BigInt(op.endBlock), chunk = 64n;
    const readLogs = (fromBlock: bigint, toBlock: bigint) => client.getLogs({ address: CONTRACTS.batchSettlement as Hex,
      events: Object.values(EV), fromBlock, toBlock });
    const raw: Awaited<ReturnType<typeof readLogs>> = [];
    for (let start = fromBlock; start <= toBlock; start += chunk) {
      const end = start + chunk - 1n < toBlock ? start + chunk - 1n : toBlock;
      raw.push(...await readLogs(start, end));
    }
    for (const l of raw) if (!ts.has(l.blockNumber!)) ts.set(l.blockNumber!, Number((await client.getBlock({ blockNumber: l.blockNumber! })).timestamp));
    logs = raw.map(l => ({ eventName: l.eventName!, blockNumber: l.blockNumber!, logIndex: l.logIndex ?? 0, transactionHash: l.transactionHash!,
      args: (l as unknown as { args: Record<string, unknown> }).args, ts: ts.get(l.blockNumber!)! }));
    if (!reanalysis) writeFileSync(evFile, logs.map(l => JSON.stringify(l, (_, v) => (typeof v === "bigint" ? v.toString() : v))).join("\n") + "\n");
  }
  type Hist = { t: number; v: bigint }[];
  const bal = new Map<string, Hist>(), tc = new Map<string, Hist>(), wd = new Map<string, { tw: number; d: number; w: bigint; tf?: number }[]>();
  const push = (m_: Map<string, Hist>, id: string, t: number, v: bigint) => { (m_.get(id) ?? m_.set(id, []).get(id)!).push({ t, v }); };
  for (const l of logs) {
    const a = l.args;
    const id = String(a.channelId).toLowerCase(), t = ts.get(l.blockNumber)!;
    if (l.eventName === "Deposited") push(bal, id, t, a.newBalance as bigint);
    if (l.eventName === "Claimed") push(tc, id, t, a.newTotalClaimed as bigint);
    if (l.eventName === "WithdrawInitiated") (wd.get(id) ?? wd.set(id, []).get(id)!).push({ tw: t, d: Number(a.finalizeAfter), w: a.amount as bigint });
    if (l.eventName === "WithdrawFinalized") { const x = wd.get(id)?.at(-1); if (x) x.tf = t; const b = bal.get(id)?.at(-1)?.v ?? 0n; push(bal, id, t, b - (a.amount as bigint)); }
    if (l.eventName === "Refunded") { const b = bal.get(id)?.at(-1)?.v ?? 0n; push(bal, id, t, b - (a.amount as bigint)); }
  }
  const at = (h: Hist | undefined, t: number) => { let v = 0n; for (const x of h ?? []) if (x.t <= t) v = x.v; return v; };
  // ch của server theo thời gian: hook quan sát (ghi bền) của merchant, mili giây đồng hồ máy; chuỗi đồng bộ với
  // đồng hồ máy lúc setup (env-chain.json clockSkewSeconds), sai số ≤ 1 nhịp khối.
  const truth = L("truth-observe.jsonl");
  const chAt = (id: string, tSec: number) => { let v = 0n; for (const e of truth) if (e.channelId === id && e.t <= tSec * 1000 && e.next != null) v = big(e.next) > v ? big(e.next) : v; return v; };

  const roleOf = new Map<string, string>((scen.roles ?? []).filter((r: { channelId: string | null }) => r.channelId).map((r: { channelId: string; role: string }) => [r.channelId.toLowerCase(), r.role]));
  const deadline: Record<string, unknown>[] = [];
  for (const [id, ws] of wd) for (const w of ws) {
    const t1 = w.d - m + 1;
    const exp1 = chAt(id, t1) - [at(bal.get(id), t1) - w.w, at(tc.get(id), t1)].reduce((a, b) => (a > b ? a : b));
    const tD = (w.tf ?? w.d) - 0.001;
    const expD = chAt(id, tD) - [at(bal.get(id), tD) - w.w, at(tc.get(id), tD)].reduce((a, b) => (a > b ? a : b));
    const tw1 = w.tw + 1;
    const expTw = chAt(id, tw1) - [at(bal.get(id), tw1) - w.w, at(tc.get(id), tw1)].reduce((a, b) => (a > b ? a : b));
    deadline.push({ channelId: id, role: roleOf.get(id) ?? null, tw: w.tw, d: w.d, tf: w.tf ?? null, w: w.w.toString(),
      exposedAtTw: (expTw > 0n ? expTw : 0n).toString(),
      p2Violated: exp1 > 0n, exposedUnpaidAtDminusM: (exp1 > 0n ? exp1 : 0n).toString(), exposedUnpaidAtFinalize: (expD > 0n ? expD : 0n).toString() });
  }

  // Request phía client (log adversary.jsonl của mọi kênh do harness điều khiển).
  const reqs = L("adversary.jsonl").filter(e => e.event === "request" || e.event === "request-error");
  const byRole: Record<string, { sent: number; ok: number; rejected: number; errors: number }> = {};
  for (const e of reqs) {
    const role = roleOf.get(String(e.channelId ?? "").toLowerCase()) ?? "unknown";
    const r = (byRole[role] ??= { sent: 0, ok: 0, rejected: 0, errors: 0 });
    r.sent++;
    if (e.event === "request-error") r.errors++; else if (e.status === 200) r.ok++; else r.rejected++;
  }
  const eng = L(`engine-${port}.jsonl`);
  const reaction = queueTiming(eng, finite(op?.horizonMs) ?? undefined);
  // Cận Δ của giả định là của môi trường, không phải khe mà cổng dùng: CM-noDelta có delta = 0 nhưng cùng cận.
  const delta = finite(manifest.policy?.reactionBoundS) ?? finite(manifest.policy?.queue?.delta);
  const reactionApplies = delta !== null && manifest.policy?.protections != null;
  const reactionHolds = !reactionApplies ? null : reaction.maxMs !== null && reaction.maxMs > delta * 1000 ? false
    : reaction.measured ? true : null;
  const feeCommits = eng.filter(e => e.event === "fee-committed");
  const admissionToCommitMs = feeCommits.map(e => e.committedAtMs - e.admittedAtMs);
  const commitRefusals = eng.filter(e => e.event === "deposit-commit-refused" || e.event === "voucher-commit-refused");
  const gateRejects: Record<string, number> = {};
  for (const e of eng) if (e.event === "gate" && !e.ok && !String(e.payload).endsWith("-commit")) gateRejects[e.reason] = (gateRejects[e.reason] ?? 0) + 1;
  const withdrawSeen = eng.filter(e => e.event === "withdraw-seen");
  const withdrawByLog = new Map(withdrawSeen.filter(e => e.tx && e.logIndex != null)
    .map(e => [`${String(e.tx).toLowerCase()}:${e.logIndex}`, e]));
  const withdrawByBlock = new Map(withdrawSeen.filter(e => !e.tx).map(e => [`${e.channelId}:${e.block}`, e]));
  const withdrawalTiming = logs.filter(e => e.eventName === "WithdrawInitiated").map(e => {
    const channelId = String(e.args.channelId).toLowerCase();
    const seen = withdrawByLog.get(`${e.transactionHash.toLowerCase()}:${e.logIndex}`) ?? withdrawByBlock.get(`${channelId}:${e.blockNumber}`);
    return { channelId, tx: e.transactionHash, logIndex: e.logIndex, block: e.blockNumber, h: seen?.h ?? null,
      blockTs: e.ts, seenAtMs: finite(seen?.seenAtMs), tauObsMs: finite(seen?.tauObsMs) };
  });
  const tauMs = withdrawalTiming.flatMap(e => e.tauObsMs === null ? [] : [e.tauObsMs]);

  // Claim: log proxy (mọi cấu hình đi qua proxy), mỗi /settle loại claim là một lần gửi. Sự kiện "received" của proxy
  // (cùng idx với "forward") là lúc worker gửi request; lượt chạy trước khi proxy ghi sự kiện này không có mốc đó.
  const pxLog = L(`proxy-facilitator-${proxyPort}.jsonl`);
  // Lệnh clear của proxy đặt lại bộ đếm idx, nên một idx có thể lặp lại trong log: lấy "received" gần nhất trước "forward" đó.
  const received = pxLog.filter(e => e.event === "received" && e.op === "settle" && e.type === "claim");
  const px = pxLog.filter(e => e.event === "forward" && e.op === "settle" && e.type === "claim")
    .map(e => ({ ...e, sWorkerMs: received.filter(r => r.idx === e.idx && (e.ts === undefined || r.ts <= e.ts)).at(-1)?.ts as number | undefined }));
  const facLog = L(`facilitator-${facPort}.jsonl`);
  const fac = facLog.filter(e => e.event === "settle" && e.type === "claim");
  const txMarks = new Map<string, number>();
  for (const e of eng) if (e.event === "claim-mark" && finite(e.sMarkMs) !== null) txMarks.set(e.claimId, e.sMarkMs);
  const facilitatorReceipts = facLog.filter(e => e.event === "claim-receipt");
  const sources = [
    ...facLog.filter(e => e.event === "claim-send" || e.event === "claim-broadcast" || (e.event === "broadcast" && e.functionName === "claimWithSignature")),
    ...facilitatorReceipts,
    ...fac.map(e => ({ ...e, tx: e.transaction })),
    ...px,
    ...eng.filter(e => e.event === "claim-observed" || (e.event === "result" && e.claimId)),
    // Claim của tiến trình engine đã bị kill: engine khởi động lại thấy nó vào khối trong khoảng tĩnh lặng (R).
    ...eng.filter(e => e.event === "recovery-claim" && e.status === "success" && txHash(e.tx)).map(e => ({ ...e, oMs: e.ts })),
    ...logs.filter(e => e.eventName === "Claimed").map(e => ({ event: "claim-chain", tx: e.transactionHash, block: e.blockNumber, blockTs: e.ts })),
  ];
  const transactions = new Map<Hex, { claimId: string | null; sSendMs: number | null; sWorkerMs: number | null; oMs: number | null; h: string | null;
    block: string | null; blockTs: number | null; accepted: boolean; pending: boolean }>();
  for (const e of sources) {
    const hash = txHash(e.tx);
    if (!hash) continue;
    const record = transactions.get(hash) ?? { claimId: null, sSendMs: null, sWorkerMs: null, oMs: null, h: null,
      block: null, blockTs: null, accepted: false, pending: false };
    if (typeof e.claimId === "string") record.claimId ??= e.claimId;
    const send = finite(e.sSendMs);
    if (send !== null) record.sSendMs = Math.min(record.sSendMs ?? send, send);
    const worker = finite((e as { sWorkerMs?: unknown }).sWorkerMs);
    if (worker !== null) record.sWorkerMs = Math.min(record.sWorkerMs ?? worker, worker);
    record.oMs ??= finite(e.oMs);
    record.h ??= e.h == null ? null : String(e.h);
    record.block ??= e.block == null ? null : String(e.block);
    record.blockTs ??= finite(e.blockTs);
    record.accepted ||= e.event !== "claim-send";
    record.pending ||= e.errorReason === "settlement_pending";
    transactions.set(hash, record);
  }
  const txs = [...transactions.keys()].filter(h => transactions.get(h)!.accepted);
  let gasWei = 0n, gasUsed = 0n, reverted = 0;
  const rcFile = join(dir, "claim-receipts.jsonl");
  const snapshots = new Map(L("txs.jsonl").map(r => [txHash(r.hash), r]));
  const saved = new Map<Hex, { hash: Hex; gasUsed: string; effectiveGasPrice: string; status: string; block: string; blockTs: number | null }>();
  for (const e of [...snapshots.values(), ...facilitatorReceipts, ...L("claim-receipts.jsonl")]) {
    const hash = txHash(e.hash ?? e.tx);
    if (!hash || e.block == null || !/^\d+$/.test(String(e.gasUsed)) || !/^\d+$/.test(String(e.effectiveGasPrice))) continue;
    saved.set(hash, { hash, gasUsed: String(e.gasUsed), effectiveGasPrice: String(e.effectiveGasPrice), status: e.status,
      block: String(e.block), blockTs: finite(e.blockTs) });
  }
  const receiptOf = new Map<Hex, { status: string; gasUsed: bigint }>();
  const noReceiptAtEnd = new Set<Hex>();
  const receiptIssues: { tx: Hex; reason: "receipt-not-recorded" | "receipt-not-found" | "receipt-rpc-error" }[] = [];
  const rows: string[] = [];
  for (const h of txs) {
    const timing = transactions.get(h)!;
    try {
      const snapshot = snapshots.get(h);
      if (snapshot?.block != null) timing.block ??= String(snapshot.block);
      if (finite(snapshot?.t) !== null) timing.blockTs ??= snapshot.t / 1000;
      const cached = saved.get(h);
      timing.blockTs ??= cached?.blockTs ?? null;
      const receipt = cached ?? (live ? await client.getTransactionReceipt({ hash: h }).then(x => ({ hash: h,
        gasUsed: x.gasUsed.toString(), effectiveGasPrice: x.effectiveGasPrice.toString(), status: x.status, block: x.blockNumber.toString() })) : undefined);
      if (receipt?.block != null) timing.block ??= String(receipt.block);
      if (timing.block !== null && live && timing.blockTs === null) {
        const block = BigInt(timing.block);
        let stamp = ts.get(block);
        if (stamp === undefined) {
          stamp = await client.getBlock({ blockNumber: block }).then(b => Number(b.timestamp)).catch(() => undefined);
          if (stamp !== undefined) ts.set(block, stamp);
        }
        timing.blockTs = stamp ?? null;
      }
      if (!receipt) { receiptIssues.push({ tx: h, reason: "receipt-not-recorded" }); continue; }
      rows.push(JSON.stringify({ ...receipt, blockTs: timing.blockTs }));
      receiptOf.set(h, { status: receipt.status, gasUsed: BigInt(receipt.gasUsed) });
      gasUsed += BigInt(receipt.gasUsed); gasWei += BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice); if (receipt.status !== "success") reverted++;
    } catch (e) {
      const notFound = e instanceof TransactionReceiptNotFoundError;
      if (notFound) noReceiptAtEnd.add(h);
      receiptIssues.push({ tx: h, reason: notFound ? "receipt-not-found" : "receipt-rpc-error" });
    }
  }
  if (!reanalysis && !existsSync(rcFile)) writeFileSync(rcFile, rows.join("\n") + (rows.length ? "\n" : ""), { flag: "wx" });
  const failures: Record<string, number> = {};
  for (const e of fac) if (!e.success) failures[e.errorReason ?? "unknown"] = (failures[e.errorReason ?? "unknown"] ?? 0) + 1;

  // B-SR11 (a), B-SR13: claim có receipt thành công mà không có Claimed với delta > 0 là no-op.
  const effective = new Set(logs.filter(e => e.eventName === "Claimed" && big(e.args.claimAmount) > 0n).map(e => e.transactionHash.toLowerCase()));
  const noOp = [...receiptOf].filter(([h, r]) => r.status === "success" && !effective.has(h)).map(([h]) => h);
  const failedOrNoOp = [...receiptOf].filter(([h, r]) => r.status !== "success" || !effective.has(h));
  const successWithoutEffect = fac.filter(e => e.success && txHash(e.transaction) && !effective.has(txHash(e.transaction)!)).length;

  // Đối chiếu sổ phí với log client: mỗi phản hồi 200 có thanh toán (voucher hoặc nạp) ứng với đúng một commit
  // (channelId, b) trong truth-observe, theo bội số. Lệch hai chiều đều được ghi; lượt có lệch bị đánh dấu.
  const count = (keys: string[]) => keys.reduce((m_, k) => m_.set(k, (m_.get(k) ?? 0) + 1), new Map<string, number>());
  const served = count(L("adversary.jsonl").filter(e => e.event === "request" && e.status === 200 && (e.payloadType === "voucher" || e.payloadType === "deposit")
    && e.channelId && e.maxClaimableAmount != null).map(e => `${String(e.channelId).toLowerCase()}:${e.maxClaimableAmount}`));
  // Commit theo đúng quy tắc của sổ sự thật mà oracle dùng (harness/ledger.ts), kể cả lần ghi tạo bản ghi đã mang phí
  // đầu tiên (SDK 2.32).
  const commits = buildLedger(truth as Observation[]).flatMap(e => (e.kind === "commit" ? [e] : []));
  const committed = count(commits.map(e => `${e.channelId}:${e.b}`));
  const diff = (a: Map<string, number>, b: Map<string, number>) => [...a].flatMap(([k, n]) => (n > (b.get(k) ?? 0) ? [{ key: k, n: n - (b.get(k) ?? 0) }] : []));
  const servedNotCommitted = diff(served, committed), committedNotServed = diff(committed, served);
  const clientLedger = { served: [...served.values()].reduce((x, y) => x + y, 0), committed: commits.length,
    servedNotCommitted: servedNotCommitted.reduce((x, y) => x + y.n, 0), committedNotServed: committedNotServed.reduce((x, y) => x + y.n, 0),
    examples: [...servedNotCommitted.slice(0, 5).map(x => ({ side: "served-not-committed", ...x })), ...committedNotServed.slice(0, 5).map(x => ({ side: "committed-not-served", ...x }))],
    ok: servedNotCommitted.length === 0 && committedNotServed.length === 0 };

  // recovery: claim mà worker gửi trước lần kill (proxy nhận trước lúc kill) đẩy tc lên T1(c), kể cả khi nó vào khối sau
  // lần khởi động lại. Phí commit sau lần khởi động lại ở vị trí ≤ T1(c) là vị trí bị dùng lại: voucher trùng với voucher
  // đã claim, nên không đem lại tiền mới (PH-03).
  let recovery: Record<string, unknown> | null = null;
  if (scen.restart) {
    const { killedAtMs, downAtMs, upAtMs, lateAfterMs } = scen.restart as { killedAtMs: number; downAtMs: number; upAtMs: number; lateAfterMs?: number };
    const pre = new Set(px.filter(e => txHash(e.tx) && e.sWorkerMs !== undefined && e.sWorkerMs < killedAtMs).map(e => txHash(e.tx)!));
    const T1 = new Map<string, bigint>();
    for (const e of logs) if (e.eventName === "Claimed" && pre.has(e.transactionHash.toLowerCase() as Hex)) {
      const id = String(e.args.channelId).toLowerCase(), v = big(e.args.newTotalClaimed);
      if (v > (T1.get(id) ?? 0n)) T1.set(id, v);
    }
    let reused = 0n;
    for (const e of commits) {
      if (e.t <= downAtMs) continue;
      const top = T1.get(e.channelId) ?? 0n;
      const a = e.a, b = e.b < top ? e.b : top;
      if (b > a) reused += b - a;
    }
    const after = L("adversary.jsonl").filter(e => (e.event === "request" || e.event === "request-error") && e.ts > upAtMs);
    // Sau mốc này mọi claim gửi trước lần kill đã phải chốt (cận của G4), nên request hợp lệ phải được phục vụ.
    const settleAfter = lateAfterMs ?? upAtMs + 30_000;
    const perChannel = [...roleOf.keys()].map(id => {
      const mine = after.filter(e => String(e.channelId ?? "").toLowerCase() === id);
      const late = mine.filter(e => e.ts > settleAfter);
      return { channelId: id, sent: mine.length, ok: mine.filter(e => e.status === 200).length, lateSent: late.length, lateOk: late.filter(e => e.status === 200).length };
    });
    const rs = eng.filter(e => e.event === "recovery-start" && e.ts > downAtMs)[0], re = eng.filter(e => e.event === "recovery-end" && e.ts > downAtMs)[0];
    recovery = { killedAtMs, downAtMs, upAtMs, lateAfterMs: settleAfter, preRestartClaimTxs: [...pre], T1: Object.fromEntries([...T1].map(([k, v]) => [k, v.toString()])),
      reusedPositions: reused.toString(), stuckChannels: perChannel.filter(c => c.lateSent > 0 && c.lateOk === 0).length, perChannel,
      quiet: rs ? { startMs: rs.ts, endMs: re?.ts ?? null, ms: re ? re.ts - rs.ts : null, claims: eng.filter(e => e.event === "recovery-claim" && e.ts > downAtMs).map(e => ({ claimId: e.claimId, status: e.status, tx: e.tx ?? null })) } : null,
      rejectedRecovering: eng.filter(e => e.event === "gate" && e.ok === false && e.reason === "recovering").length };
  }

  // refund-late: quyết định của cổng refund, chữ ký bị giữ, relay muộn.
  const refundGate = eng.filter(e => e.event === "gate" && e.payload === "refund");
  const refunds = L("adversary.jsonl").some(e => e.event === "refund-request") || refundGate.length ? {
    requests: L("adversary.jsonl").filter(e => e.event === "refund-request").map(e => ({ success: e.success, errorReason: e.errorReason ?? e.error ?? null, amount: e.amount })),
    gate: refundGate.map(e => ({ ok: e.ok, reason: e.reason ?? null, detail: e.detail ?? (e.ok ? { r: e.r, ceiling: e.ceiling, balS: e.balS, ch: e.ch, w: e.w } : null) })),
    withheld: scen.withheld ?? 0, lateRelay: scen.lateRelay ?? null,
    refunded: logs.filter(e => e.eventName === "Refunded").map(e => ({ tx: e.transactionHash, amount: String(e.args.amount), ts: e.ts })),
  } : null;

  // Tiến triển của kênh lành (Q2, GT-11): khoảng dài nhất giữa hai khối có claim trả cho kênh lành, tính từ lúc kênh lớp X
  // đổi chế độ (hoặc từ đầu lượt) tới hết lượt, và phần phí kênh lành chưa trả ở cuối lượt.
  const honestIds = [...roleOf].filter(([, role]) => role === "honest").map(([id]) => id);
  const fromS = finite(scen.switchAtMs) !== null ? scen.switchAtMs / 1000 : logs.length ? Math.min(...logs.map(l => l.ts)) : null;
  const untilS = finite(op?.horizonMs) !== null ? op.horizonMs / 1000 : null;
  const paidAt = [...new Set(logs.filter(l => l.eventName === "Claimed" && honestIds.includes(String(l.args.channelId).toLowerCase()) && big(l.args.claimAmount) > 0n
    && fromS !== null && l.ts >= fromS).map(l => l.ts))].sort((a, b) => a - b);
  const marks = fromS === null || untilS === null ? [] : [fromS, ...paidAt, untilS];
  const honestProgress = !honestIds.length || marks.length < 2 ? null : { fromS, untilS, paidBlocks: paidAt.length,
    maxGapS: Math.round(Math.max(...marks.slice(1).map((t, i) => t - marks[i]))),
    unpaidAtEnd: honestIds.reduce((s, id) => { const x = chAt(id, untilS!) - at(tc.get(id), untilS!); return s + (x > 0n ? x : 0n); }, 0n).toString() };

  const totals = oracle?.totals ?? null;
  const sumLoss = totals ? ["L_rút", "L_hoàn", "L_chứng_cứ", "L_khác"].reduce((s, k) => s + big(totals[k]), 0n) : null;
  const endBlock = op?.endBlock == null ? null : BigInt(op.endBlock);
  const claimTiming = [...transactions].map(([tx, { accepted, pending, ...timing }]) => {
    const sMarkMs = timing.claimId === null ? null : txMarks.get(timing.claimId) ?? null;
    const block = timing.block === null ? null : BigInt(timing.block);
    const blockTs = timing.blockTs ?? (block === null ? null : ts.get(block) ?? null);
    const observedAtBlock = block !== null && timing.h !== null && BigInt(timing.h) >= block;
    const lEffMs = observedAtBlock && sMarkMs !== null && timing.oMs !== null && timing.oMs >= sMarkMs ? timing.oMs - sMarkMs : null;
    const landing = block !== null ? (endBlock !== null && block > endBlock ? "not-landed" : "landed")
      : noReceiptAtEnd.has(tx) || (accepted && pending) ? "not-landed" : "unknown";
    // G4_env (worker SDK): từ lúc worker gửi (proxy nhận request) tới timestamp khối, nên gồm cả trễ mà hồ sơ đặt ở proxy.
    const g4EnvMs = blockTs !== null && timing.sWorkerMs !== null ? blockTs * 1000 - timing.sWorkerMs : null;
    return { tx, ...timing, sMarkMs, blockTs, lEffMs, g4EnvMs, landing };
  });
  const measured = claimTiming;
  const lEffMs = measured.flatMap(e => e.lEffMs === null ? [] : [e.lEffMs]).sort((a, b) => a - b);
  const lEffMaxMs = lEffMs.at(-1) ?? null, lEffMedianMs = lEffMs[lEffMs.length >> 1] ?? null;
  const g4EnvMs = measured.flatMap(e => e.g4EnvMs === null ? [] : [e.g4EnvMs]);
  const hasUnidentifiedClaim = !claimTiming.length && px.some(e => e.success);
  const identified = new Set(claimTiming.flatMap(e => e.claimId ? [e.claimId] : []));
  const heldWithoutHash = pxLog.filter(e => (e.event === "held" || e.event === "withheld" || e.fault === "timeout")
    && e.op === "settle" && e.type === "claim" && !(e.claimId && identified.has(e.claimId))
    && !px.some(reply => txHash(reply.tx) && (e.claimId ? reply.claimId === e.claimId
      : !reply.claimId && reply.idx === e.idx && reply.ts >= e.ts
        && !pxLog.some(reset => reset.event === "fault-set" && reset.ts > e.ts && reset.ts <= reply.ts && !reset.faults?.length))));
  // Facilitator bị proxy ngừng (GT-10, G9): mọi claim gửi trong khoảng ngừng không được phát, nên lượt ngoài giả định.
  const outage = scen.outage ?? null;
  const droppedClaims = pxLog.filter(e => e.event === "forward" && e.op === "settle" && e.type === "claim" && (e.fault === "error502" || e.fault === "timeout")).length;
  // Quy tắc chung (mục 4 của yêu cầu v3): có claim không vào khối hoặc vượt cận thì ngoài giả định; thiếu mốc cần đo thì
  // không kết luận.
  const g4 = outage && droppedClaims ? false : sdkWorker
    ? measured.some(e => e.landing === "not-landed" || (e.g4EnvMs !== null && e.g4EnvMs > Lmax * 1000)) ? false
      : hasUnidentifiedClaim || heldWithoutHash.length || measured.some(e => e.landing !== "landed" || e.g4EnvMs === null) ? null : true
    : measured.some(e => e.landing === "not-landed" || (e.lEffMs !== null && e.lEffMs > Lmax * 1000)) ? false
      : hasUnidentifiedClaim || heldWithoutHash.length || measured.some(e => e.lEffMs === null) ? null : true;
  const tauApplies = !sdkWorker && withdrawalTiming.length > 0;
  const tauOK = !tauApplies ? true : tauMs.some(ms => ms > tauDecl * 1000) ? false
    : tauMs.length !== withdrawalTiming.length ? null : true;
  // verdict chạy trước khi harness ghi trạng thái cuối; scenario.json có nghĩa là workload đã chạy xong.
  const status0 = manifest.status ? String(manifest.status).split(":")[0] : (existsSync(join(dir, "scenario.json")) ? "completed" : "aborted");
  // Máy tạm dừng trong lượt (harness/run.ts ghi host-pauses.json): lệch mọi mốc thời gian, nên lượt không dùng được.
  const hostPauses = existsSync(join(dir, "host-pauses.json")) ? JSON.parse(readFileSync(join(dir, "host-pauses.json"), "utf8")).pauses as { at: string; ms: number }[] : null;
  const hostPause = hostPauses?.find(pause => pause.ms >= 5000);
  const status = hostPause ? "aborted" : status0;
  const verdict = {
    id: manifest.id, scenario: spec.scenario, config: spec.config, profile: spec.profile, seed: spec.seed, params: spec.params ?? {},
    runStatus: hostPause ? `aborted: host pause ${hostPause.ms}ms tại ${hostPause.at}` : manifest.status ?? status, hostPauses,
    assumptions: { LmaxS: Lmax, g4Definition: sdkWorker ? "G4_env" : "L_eff", g4Holds: g4,
      lEffMaxMs, lEffMedianMs, g4EnvMaxMs: g4EnvMs.length ? Math.max(...g4EnvMs) : null,
      tauDeclS: tauDecl, tauMaxMs: tauApplies ? (tauMs.length ? Math.max(...tauMs) : null) : "not-applicable",
      tauHolds: tauApplies ? tauOK : "not-applicable", deltaS: delta, reactionHolds: reactionApplies ? reactionHolds : "not-applicable" },
    classification: status !== "completed" ? "aborted" : heldWithoutHash.length ? "inconclusive"
      : g4 === false || tauOK === false || reactionHolds === false ? "out-of-assumption"
      : g4 === null || tauOK === null || (reactionApplies && reactionHolds === null) ? "inconclusive" : "in-assumption",
    workerReaction: reaction, heldClaimsWithoutHash: heldWithoutHash.map(e => ({ idx: e.idx, claimId: e.claimId ?? null })),
    admissionToCommitMs: feeCommits.length || reactionApplies ? admissionToCommitMs : null,
    refusedAtCommit: { deposit: commitRefusals.filter(e => e.event === "deposit-commit-refused").length,
      voucher: commitRefusals.filter(e => e.event === "voucher-commit-refused").length },
    claimTiming, withdrawalTiming,
    deadline, p2Violations: deadline.filter(x => x.p2Violated).length,
    withdrawals: deadline.length, exposedAtTwChannels: deadline.filter(x => BigInt(String(x.exposedAtTw)) > 0n).length,
    exposedUnpaidAtFinalize: deadline.reduce((s, x) => s + big(x.exposedUnpaidAtFinalize), 0n).toString(),
    oracle: totals ? { totals, totalObligated: oracle.totalObligated, checks: { obligationSideOk: oracle.obligationSideOk, flowSideOk: oracle.flowSideOk } } : null,
    loss: sumLoss === null ? null : sumLoss.toString(),
    forfeited: totals ? String(totals.F ?? "0") : null,
    lossInclForfeit: sumLoss === null ? null : (sumLoss + big(totals.F)).toString(),
    clientLedger, recovery, refunds, outage: outage ? { ...outage, droppedClaims } : null, honestProgress,
    requests: byRole, gateRejects,
    claims: { submitted: px.length, succeeded: px.filter(e => e.success).length, failures, txs: txs.length, reverted,
      missingReceipts: receiptIssues.length, receiptIssues,
      gasUsed: receiptIssues.length ? null : gasUsed.toString(), gasWei: receiptIssues.length ? null : gasWei.toString(),
      noOp: noOp.length, successWithoutEffect,
      gasOnFailedOrNoOp: receiptIssues.length ? null : failedOrNoOp.reduce((x, [, r]) => x + r.gasUsed, 0n).toString() },
  };
  const output = reanalysis ? "verdict-v3.json" : "verdict.json";
  writeFileSync(join(dir, output), JSON.stringify(verdict, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2), { flag: "wx" });
  console.log(JSON.stringify({ id: verdict.id, classification: verdict.classification, p2Violations: verdict.p2Violations, loss: verdict.loss }));
}

main().catch(e => { console.error(e); process.exit(1); });
