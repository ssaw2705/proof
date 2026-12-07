// Oracle chạy sau lượt (docs/research/08_sdk_and_environment.md; 08 mục 4.3; 03 mục 3.2).
// Đầu vào trong RUN_DIR:
//   truth.jsonl   sổ sự thật của harness: {"kind":"commit","channelId","a","b","t","reqId"} và
//                 {"kind":"baseline","channelId","beta","t","cause"}; a, b, beta là chuỗi số nguyên, t là mili giây.
//   oracle-params.json (tùy chọn) {"startBlock","endBlock","tStar","H","thetaLateMs","sigInvalidAtH":[channelId…]}
//   env-chain.json (tùy chọn) clockSkewSeconds, để tính dung sai timestamp khối tsSlackMs
// Không có truth.jsonl thì:
//   LEDGER_FROM=observe  dựng sổ từ hook quan sát của merchant (truth-observe.jsonl) bằng harness/ledger.ts;
//   LEDGER_FROM=client   dựng sổ từ chargedCumulativeAmount trong client.jsonl; chỉ đúng khi client nhận được mọi phản
//                        hồi (không có f5) và kho không bị đặt lại.
// Đầu ra: obligations.jsonl (mỗi dòng một đoạn nghĩa vụ một nhãn), txs.jsonl, oracle.json (tổng, phép kiểm).
// Env: RUN_DIR, RPC_URL, LEDGER_FROM.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Hex } from "viem";
import { CONTRACTS, REPO_ROOT, RPC_URL } from "../shared/config.js";
import { buildLedger, parseObservations } from "../harness/ledger.js";
import { chainReader, type ChainEvent, type TxRecord } from "./chain.js";
import { labelObligations, type LedgerEvent } from "./label.js";

const RUN_DIR = resolve(REPO_ROOT, process.env.RUN_DIR ?? "");
const big = (v: unknown) => BigInt(String(v));
const jsonl = (file: string) => existsSync(file)
  ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>) : [];
const ser = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));

function ledgerFromClient(): LedgerEvent[] {
  const last = new Map<string, bigint>();
  const out: LedgerEvent[] = [];
  for (const file of ["client.jsonl", "adversary.jsonl"]) {
    for (const e of jsonl(join(RUN_DIR, file))) {
      if (e.event !== "request" || e.status !== 200 || !e.channelId || e.chargedCumulativeAmount == null) continue;
      const c = String(e.channelId).toLowerCase(), b = big(e.chargedCumulativeAmount), a = last.get(c) ?? 0n;
      if (b <= a) continue;
      out.push({ kind: "commit", channelId: c, a, b, t: Number(e.ts), reqId: String(e.orderId) });
      last.set(c, b);
    }
  }
  return out;
}

async function main() {
  if (!process.env.RUN_DIR) throw new Error("thiếu RUN_DIR");
  const truthFile = join(RUN_DIR, "truth.jsonl");
  let ledger: LedgerEvent[];
  let ledgerSource: string;
  if (existsSync(truthFile)) {
    ledger = jsonl(truthFile).map(e => e.kind === "commit"
      ? { kind: "commit", channelId: String(e.channelId).toLowerCase(), a: big(e.a), b: big(e.b), t: Number(e.t), reqId: e.reqId as string | undefined }
      : { kind: "baseline", channelId: String(e.channelId).toLowerCase(), beta: big(e.beta), t: Number(e.t), cause: String(e.cause) });
    ledgerSource = "truth.jsonl";
  } else if (process.env.LEDGER_FROM === "observe") {
    ledger = buildLedger(parseObservations(readFileSync(join(RUN_DIR, "truth-observe.jsonl"), "utf8")));
    ledgerSource = "truth-observe.jsonl (hook quan sát của merchant)";
  } else if (process.env.LEDGER_FROM === "client") {
    ledger = ledgerFromClient();
    ledgerSource = "client.jsonl (dự phòng, không phủ f5)";
  } else {
    throw new Error(`không có ${truthFile}; đặt LEDGER_FROM=observe hoặc LEDGER_FROM=client`);
  }

  const paramsFile = join(RUN_DIR, "oracle-params.json");
  const params = existsSync(paramsFile) ? JSON.parse(readFileSync(paramsFile, "utf8")) as Record<string, unknown> : {};
  const chain = chainReader(RPC_URL, CONTRACTS.batchSettlement as Hex);
  const endBlock = params.endBlock !== undefined ? big(params.endBlock) : await chain.client.getBlockNumber();
  const startBlock = params.startBlock !== undefined ? big(params.startBlock) : endBlock;
  const chainEventsFile = join(RUN_DIR, "chain-events.jsonl");
  let endT: number;
  if (params.endT !== undefined) endT = Number(params.endT);
  else if (existsSync(chainEventsFile)) {
    const anvilLog = join(RUN_DIR, "anvil.log");
    const blockTimes = existsSync(anvilLog) ? [...readFileSync(anvilLog, "utf8").matchAll(/Block Time: "([^"]+)"/g)] : [];
    if (blockTimes.length) endT = Date.parse(blockTimes.at(-1)![1]);
    else endT = Math.max(0, ...jsonl(chainEventsFile).map(e => Number(e.ts) * 1000));
  } else endT = Number((await chain.client.getBlock({ blockNumber: endBlock })).timestamp) * 1000;
  params.endT = endT;
  writeFileSync(paramsFile, JSON.stringify(params) + "\n");
  const H = params.H !== undefined ? Number(params.H) : endT;
  const tStar = params.tStar !== undefined ? Number(params.tStar) : H;
  const thetaLateMs = params.thetaLateMs !== undefined ? Number(params.thetaLateMs) : 600_000;
  if (H > endT) throw new Error(`H = ${H} sau khối cuối (${endT}); nghĩa vụ chưa phân giải phải báo là censored`);

  let evs: ChainEvent[];
  if (existsSync(chainEventsFile)) {
    // A prior analysis may have saved the complete log snapshot before the local RPC stalled.
    evs = jsonl(chainEventsFile).map(e => {
      const args = Object.fromEntries(Object.entries(e.args as Record<string, unknown>).map(([k, v]) =>
        [k, typeof v === "string" && /^\d+$/.test(v) ? BigInt(v) : v]));
      return { name: String(e.eventName) as ChainEvent["name"], channelId: args.channelId as Hex | undefined, args,
        block: big(e.blockNumber), t: Number(e.ts) * 1000, tx: String(e.transactionHash) as Hex, logIndex: Number(e.logIndex) };
    });
  } else {
    evs = await chain.events(startBlock, endBlock);
    // Persist the shared event snapshot so verdict can analyze the same chain data without a second wide RPC scan.
    const chainEvents = evs.map(e => ({ eventName: e.name, blockNumber: e.block.toString(), logIndex: e.logIndex,
      transactionHash: e.tx, args: e.args, ts: Math.floor(e.t / 1000) }));
    writeFileSync(chainEventsFile, chainEvents.map(e => ser(e)).join("\n") + (chainEvents.length ? "\n" : ""));
  }
  const channels = [...new Set(ledger.map(e => e.channelId))];
  const invalid = new Set(((params.sigInvalidAtH as string[] | undefined) ?? []).map(s => s.toLowerCase()));
  const states = new Map<string, { known: boolean; balance: bigint; totalClaimed: bigint }>();
  for (const e of evs) {
    const c = e.channelId?.toLowerCase();
    if (!c) continue;
    const s = states.get(c) ?? { known: false, balance: 0n, totalClaimed: 0n };
    s.known = true;
    if (e.name === "Deposited") s.balance = e.args.newBalance as bigint;
    else if (e.name === "Claimed") s.totalClaimed = e.args.newTotalClaimed as bigint;
    else if (e.name === "WithdrawFinalized" || e.name === "Refunded") s.balance -= e.args.amount as bigint;
    states.set(c, s);
  }
  const atH = channels.map(channelId => {
    const state = states.get(channelId.toLowerCase()) ?? { known: false, balance: 0n, totalClaimed: 0n };
    return { channelId, ...state, ...(invalid.has(channelId) ? { sigValidAtH: false } : {}) };
  });
  // Dung sai giữa timestamp khối và đồng hồ máy (label.ts, LabelParams). Timestamp khối làm tròn xuống tới giây (< 1 s).
  // Độ lệch δ của đồng hồ chuỗi so với đồng hồ máy được đo một lần lúc dựng chuỗi (env-chain.json clockSkewSeconds; setup
  // hủy lượt nếu |lệch| > 3 s); vì hai đồng hồ đều được làm tròn xuống tới giây, δ nhỏ hơn số đo cộng 1 s.
  let skewS = 0;
  try {
    skewS = Math.max(0, Number(JSON.parse(readFileSync(join(RUN_DIR, "env-chain.json"), "utf8")).clockSkewSeconds) || 0);
  } catch { /* không có env-chain.json: coi độ lệch là 0 */ }
  const tsSlackMs = 2000 + skewS * 1000;
  const r = labelObligations(ledger, chain.claimDeltas(evs), chain.balanceEvents(evs), atH, { tStar, H, thetaLateMs, tsSlackMs });
  // Successful event transactions are sufficient for the obligation analysis. Receipt gas and
  // reverted, eventless transactions stay explicitly unavailable if Anvil cannot serve block scans.
  const eventTypes: Record<ChainEvent["name"], string> = {
    Deposited: "deposit", Claimed: "claim", Settled: "settle", Refunded: "refund",
    WithdrawInitiated: "initiateWithdraw", WithdrawFinalized: "finalizeWithdraw",
  };
  const txMap = new Map<string, TxRecord>();
  for (const e of evs) {
    const tx = txMap.get(e.tx) ?? { hash: e.tx, from: null, type: eventTypes[e.name], rows: null, status: "success" as const,
      gasUsed: null, effectiveGasPrice: null, block: e.block, t: e.t, claimedRows: 0, receiptAvailable: false };
    if (e.name === "Claimed") { tx.claimedRows++; tx.rows = tx.claimedRows; tx.type = "claim"; }
    txMap.set(e.tx, tx);
  }
  const txs = [...txMap.values()];

  writeFileSync(join(RUN_DIR, "obligations.jsonl"), r.segments.map(s => ser(s)).join("\n") + (r.segments.length ? "\n" : ""));
  writeFileSync(join(RUN_DIR, "txs.jsonl"), txs.map(t => ser(t)).join("\n") + (txs.length ? "\n" : ""));
  const summary = {
    ledgerSource, startBlock, endBlock, tStar, H, thetaLateMs, tsSlackMs, nObligations: r.segments.length, totalObligated: r.totalObligated,
    totals: r.totals, obligationSideOk: r.obligationSideOk, flowSideOk: r.flowSideOk, flow: r.flow, epochs: r.epochs, atH,
    chainEvents: evs.reduce<Record<string, number>>((m, e) => ((m[e.name] = (m[e.name] ?? 0) + 1), m), {}),
    transactionMetadata: { source: "chain-events.jsonl", eventfulTransactions: txs.length, receiptGasAvailable: false,
      revertedEventlessTransactionsIncluded: false },
  };
  writeFileSync(join(RUN_DIR, "oracle.json"), JSON.stringify(JSON.parse(ser(summary)), null, 2) + "\n");
  console.log(ser({ nObligations: summary.nObligations, totals: r.totals, obligationSideOk: r.obligationSideOk, flowSideOk: r.flowSideOk }));
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
