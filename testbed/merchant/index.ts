// Merchant batch-settlement của SDK gốc (docs/research/08_sdk_and_environment.md).
// Dựng theo phần EVM của examples/typescript/servers/batch-settlement/index.ts (x402 e95b0666); không vá SDK.
// Khác biệt, đều nằm ngoài SDK:
//  - kho và job lấy từ file cấu hình testbed/merchant/configs/<MERCHANT_CONFIG>.ts (B0 mặc định);
//  - RA của server là khóa #6, withdrawDelay = 900, token USDC của fixture;
//  - handler GET /resource ghi bảng effects (SQLite qua node:sqlite, như 5d156ee3:testbed/recovery/merchant.ts) với
//    orderId từ header x-order-id, trả thân có dấu "premium-content" để oracle nhận biết;
//  - POST /_admin/claim (claimAndSettle, cho B0 không có job), GET /_status, log JSONL;
//  - điểm crash (mục 2.3.3), bật bằng MERCHANT_FAULTS=1, đặt qua POST /_fault { point, action: "crash", times?, type? }
//    hoặc { point: "clear" }; crash = process.exit(137); skip = số lần khớp bỏ qua trước khi nổ (mặc định 0):
//      after-commit-before-durable    trong callback của ChannelStorage.updateChannel: bản ghi mới đã tính, kho chưa lưu
//      after-durable-before-response  lúc gửi phản hồi của request có thanh toán, sau khi SDK đã ghi kho
//    type (deposit | voucher) giới hạn after-durable-before-response theo loại payload. Với after-commit-before-durable,
//    lần khớp đầu của một request deposit là lần ghi giữ chỗ (pendingRequest) ngay sau /verify; lần ghi sau settle đến sau.
//  - hook quan sát cho sổ sự thật của harness (03 mục 2): sau mỗi lần updateChannel đã hoàn tất, ghi và fsync một dòng
//    {channelId, prev, next, status, t} vào TRUTH_LOG, với prev/next là chargedCumulativeAmount trước và sau (null khi
//    chưa có hoặc bị xóa bản ghi). File này độc lập với kho; harness/ledger.ts đổi nó thành commit và baseline.
//  - cấu hình engine có protections: request nạp bị engine từ chối ở bước ghi nhận phản hồi settle thất bại (402)
//    thay cho 200 (mechanisms/commit-guard.ts), vì SDK 2.28 bỏ qua lỗi của hook afterSettle.
// Env: MERCHANT_CONFIG (B0), PORT_MERCHANT (4310), FACILITATOR_URL (http://127.0.0.1:4301), PRICE ($0.001),
//      USAGE_AMOUNT (tùy chọn, setSettlementOverrides), MERCHANT_DB, MERCHANT_FAULTS, TRUTH_LOG, LOG_DIR, REDIS_URL (B1).
import { closeSync, fsyncSync, mkdirSync, openSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { BatchSettlementEvmScheme, type ChannelStorage } from "@x402/evm/batch-settlement/server";
import {
  paymentMiddlewareFromHTTPServer,
  setSettlementOverrides,
  x402HTTPResourceServer,
  x402ResourceServer,
} from "@x402/express";
import express from "express";
import { accounts, LOG_DIR, MIN_WITHDRAW_DELAY, NETWORK, PORTS, RPC_URL, USDC } from "../shared/config.js";
import { ChainWatch } from "../mechanisms/chain-watch.js";
import { Engine } from "../mechanisms/engine.js";
import { RecoveryState } from "../mechanisms/recovery-state.js";
import { createLogger } from "../shared/instrument.js";
import { commitRefusalGuard } from "../mechanisms/commit-guard.js";
import type { MerchantConfig } from "./types.js";

const CONFIG = process.env.MERCHANT_CONFIG ?? "B0";
if (!/^[A-Za-z0-9-]+$/.test(CONFIG)) throw new Error(`MERCHANT_CONFIG không hợp lệ: ${CONFIG}`);
const port = PORTS.merchant;
const FACILITATOR_URL = process.env.FACILITATOR_URL ?? `http://127.0.0.1:${PORTS.facilitator}`;
const PRICE = process.env.PRICE ?? "$0.001";
const USAGE_AMOUNT = process.env.USAGE_AMOUNT?.trim() || undefined;
const DB_PATH = process.env.MERCHANT_DB ?? join(LOG_DIR, `merchant-${port}.sqlite`);
const TRUTH_LOG = process.env.TRUTH_LOG ?? join(LOG_DIR, "truth-observe.jsonl");
const log = createLogger(`merchant-${port}`);
const merchantAddress = accounts.merchant.address;

const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------------- điểm crash ----------------
const faultsOn = process.env.MERCHANT_FAULTS === "1";
const faults: { point: string; action: string; times: number; skip: number; type?: string }[] = [];
const fire = (point: string, type?: string) => {
  const f = faults.find(x => x.point === point && x.times > 0 && (!x.type || x.type === type));
  if (!f) return undefined;
  if (f.skip > 0) {
    f.skip--;
    return undefined;
  }
  f.times--;
  return f.action;
};
const crash = (point: string, extra: Record<string, unknown> = {}) => {
  log({ event: "fault", point, action: "crash", ...extra });
  process.exit(137);
};

// Bọc kho của SDK để đặt điểm crash giữa lúc tính bản ghi mới và lúc kho lưu nó.
function withCrashPoints(inner: ChannelStorage): ChannelStorage {
  return {
    get: id => inner.get(id),
    list: () => inner.list(),
    updateChannel: (id, update) =>
      inner.updateChannel(id, current => {
        const next = update(current);
        if (fire("after-commit-before-durable") === "crash") crash("after-commit-before-durable", { channelId: id });
        return next;
      }),
  };
}

// Hook quan sát: ghi bền (fsync) trước khi trả quyền điều khiển cho SDK.
mkdirSync(dirname(TRUTH_LOG), { recursive: true });
const truthFd = openSync(TRUTH_LOG, "a");
process.on("exit", () => closeSync(truthFd));
function withObservation(inner: ChannelStorage): ChannelStorage {
  return {
    get: id => inner.get(id),
    list: () => inner.list(),
    updateChannel: async (id, update) => {
      let prev: string | null = null, next: string | null = null;
      const r = await inner.updateChannel(id, current => {
        const n = update(current);
        prev = current?.chargedCumulativeAmount ?? null;
        next = n?.chargedCumulativeAmount ?? null;
        return n;
      });
      if (r.status !== "unchanged") {
        writeSync(truthFd, JSON.stringify({ t: Date.now(), port, channelId: id.toLowerCase(), prev, next, status: r.status }) + "\n");
        fsyncSync(truthFd);
      }
      return r;
    },
  };
}

// ---------------- bảng effects ----------------
mkdirSync(dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS effects(id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT, channel_id TEXT,
    payload_type TEXT, max_claimable TEXT, charged TEXT, created_ms INTEGER NOT NULL, config TEXT NOT NULL);`);
const effIns = db.prepare(
  `INSERT INTO effects(order_id, channel_id, payload_type, max_claimable, charged, created_ms, config) VALUES(?, ?, ?, ?, ?, ?, ?)`,
);

async function main() {
  const { default: makeConfig } = (await import(`./configs/${CONFIG}.js`)) as { default: () => MerchantConfig };
  const cfg = makeConfig();
  // Thứ tự bọc: crash nằm trong (trước khi kho lưu), engine (nếu có) ở giữa, quan sát nằm ngoài (sau khi kho đã lưu).
  const inner = faultsOn ? withCrashPoints(cfg.storage) : cfg.storage;
  let engine: Engine | undefined;
  let watch: ChainWatch | undefined;
  if (cfg.engine) {
    const elog = createLogger(`engine-${port}`);
    // Cấu hình có protections (CM và ablation): lát cắt h có checkpoint ghi bền, sổ khôi phục cho claim đang chờ và
    // refund đã ký, để sau crash engine dựng lại cùng trạng thái chuỗi đã dùng cho quyết định (09 mục 2, (R), (S′)).
    const protectedCfg = cfg.engine.protections !== undefined;
    watch = new ChainWatch(RPC_URL, Number(process.env.XG_WATCH_MS ?? 1000), elog,
      protectedCfg ? join(LOG_DIR, `watch-checkpoint-${port}.json`) : undefined);
    const recovery = protectedCfg
      ? new RecoveryState(join(LOG_DIR, `recovery-${port}.json`), join(LOG_DIR, `facilitator-${PORTS.facilitator}.jsonl`))
      : undefined;
    if (recovery) elog({ event: "recovery-state", resumed: await recovery.start(), path: recovery.path });
    const relayer = accounts[(process.env.FACILITATOR_ACCOUNT ?? "facilitator") as "facilitator" | "facilitator2"].address;
    engine = new Engine(cfg.engine, inner, FACILITATOR_URL, accounts.receiverAuthorizer, watch, relayer, merchantAddress, elog, recovery);
  }
  const storage = withObservation(engine ? engine.storage : inner);

  const facilitatorClient = new HTTPFacilitatorClient({ url: FACILITATOR_URL });
  const scheme = new BatchSettlementEvmScheme(merchantAddress, {
    receiverAuthorizerSigner: accounts.receiverAuthorizer,
    withdrawDelay: MIN_WITHDRAW_DELAY,
    enforceMinDeposit: false,
    storage,
  });
  const resourceServer = new x402ResourceServer(facilitatorClient).register(NETWORK, scheme);
  engine?.install(resourceServer);
  const channelManager = scheme.createChannelManager(facilitatorClient, NETWORK, USDC);

  if (cfg.start) {
    channelManager.start({
      ...cfg.start,
      onClaim: r => log({ event: "auto-claim", ...r }),
      onSettle: r => log({ event: "auto-settle", ...r }),
      onRefund: r => log({ event: "auto-refund", ...r }),
      onError: e => log({ event: "auto-error", error: errMsg(e) }),
    });
  }

  const httpServer = new x402HTTPResourceServer(resourceServer, {
    "GET /resource": {
      accepts: [{ scheme: "batch-settlement", price: PRICE, network: NETWORK, payTo: merchantAddress, maxTimeoutSeconds: 60 }],
      description: "Testbed resource",
      mimeType: "application/json",
    },
  });
  // Như ví dụ: lỗi cấu hình (facilitator không hỗ trợ scheme) ném ra trước khi nhận request.
  await httpServer.initialize();

  const app = express();
  app.use(express.json({ limit: "1mb" }));

  // Endpoint quản trị đặt trước middleware thanh toán (không thuộc route trả phí).
  app.post("/_admin/claim", async (_req, res) => {
    const t0 = performance.now();
    try {
      const r = await channelManager.claimAndSettle(cfg.maxClaimsPerBatch ? { maxClaimsPerBatch: cfg.maxClaimsPerBatch } : undefined);
      log({ event: "admin-claim", ...json(r), ms: Number((performance.now() - t0).toFixed(1)) });
      res.json(json(r));
    } catch (e) {
      log({ event: "admin-claim-error", error: errMsg(e) });
      res.status(500).json({ error: errMsg(e) });
    }
  });

  app.get("/_status", async (_req, res) => {
    try {
      res.json(json({ config: CONFIG, port, merchant: merchantAddress, receiverAuthorizer: accounts.receiverAuthorizer.address,
        facilitator: FACILITATOR_URL, engine: engine ? { policy: engine.policy.name, stats: engine.stats } : null,
        channels: await cfg.storage.list() }));
    } catch (e) {
      res.status(500).json({ error: errMsg(e) });
    }
  });

  if (faultsOn) {
    app.post("/_fault", (req, res) => {
      const { point, action, times, skip, type } = req.body ?? {};
      if (point === "clear") faults.length = 0;
      else faults.push({ point: String(point), action: String(action ?? "crash"), times: Number(times ?? 1), skip: Number(skip ?? 0),
        ...(type ? { type: String(type) } : {}) });
      log({ event: "fault-set", faults });
      res.json({ faults });
    });
    // after-durable-before-response: đặt trước middleware thanh toán, nên lần res.end cuối cùng (sau khi SDK đã
    // settle và ghi kho) đi qua hàm bọc này trước khi byte nào tới client.
    app.use((req, res, next) => {
      const header = req.header("payment-signature") ?? req.header("x-payment");
      if (!header) return next();
      let type: string | undefined;
      try {
        type = (decodePaymentSignatureHeader(header).payload as { type?: string }).type;
      } catch { /* header hỏng: để SDK trả lỗi */ }
      const end = res.end.bind(res) as (...a: unknown[]) => express.Response;
      res.end = ((...a: unknown[]) => {
        if (res.statusCode < 400 && fire("after-durable-before-response", type) === "crash") {
          crash("after-durable-before-response", { type, orderId: req.header("x-order-id") ?? null, status: res.statusCode });
        }
        return end(...a);
      }) as typeof res.end;
      next();
    });
  }

  // (K) với request nạp: request bị engine từ chối ở bước ghi không được nhận 200 (mechanisms/commit-guard.ts). Chỉ cấu
  // hình có protections mới kiểm lại ở bước ghi; baseline không đổi.
  if (engine?.policy.protections) {
    const e = engine;
    app.use(commitRefusalGuard((channelId, signature) => e.takeRefusedCommit(channelId, signature), NETWORK));
  }

  app.use(paymentMiddlewareFromHTTPServer(httpServer, undefined, undefined, false));

  app.get("/resource", (req, res) => {
    const orderId = req.header("x-order-id") ?? null;
    const header = req.header("payment-signature") ?? req.header("x-payment");
    let channelId: string | null = null, type: string | null = null, maxClaimable: string | null = null;
    if (header) {
      const p = decodePaymentSignatureHeader(header).payload as { type?: string; voucher?: { channelId?: string; maxClaimableAmount?: string } };
      type = p.type ?? null;
      channelId = p.voucher?.channelId ?? null;
      maxClaimable = p.voucher?.maxClaimableAmount ?? null;
    }
    if (USAGE_AMOUNT) setSettlementOverrides(res, { amount: USAGE_AMOUNT });
    const id = Number(effIns.run(orderId, channelId, type, maxClaimable, USAGE_AMOUNT ?? null, Date.now(), CONFIG).lastInsertRowid);
    log({ event: "effect", effectId: id, orderId, channelId, type, maxClaimable });
    res.json({ content: "premium-content", orderId, effectId: id });
  });

  if (watch && engine) {
    await watch.start(process.env.WATCH_FROM_BLOCK ? BigInt(process.env.WATCH_FROM_BLOCK) : undefined);
    await engine.start();
  }
  const server = app.listen(port, "127.0.0.1", () => {
    log({ event: "start", config: CONFIG, merchant: merchantAddress, receiverAuthorizer: accounts.receiverAuthorizer.address,
      facilitator: FACILITATOR_URL, price: PRICE, db: DB_PATH, autoSettlement: Boolean(cfg.start),
      engine: engine?.policy ?? null, store: process.env.MERCHANT_STORE ?? "redis" });
    console.log(`merchant ${CONFIG} ${merchantAddress} listening on http://127.0.0.1:${port}`);
  });

  // Như ví dụ: dừng có kiểm soát thì flush claim nếu có job; điểm crash của harness không đi đường này.
  process.on("SIGINT", async () => {
    engine?.stop();
    watch?.stop();
    if (cfg.start) await channelManager.stop({ flush: true }).catch(e => log({ event: "stop-error", error: errMsg(e) }));
    await cfg.close?.();
    server.close();
    process.exit(0);
  });
}

main().catch(err => {
  log({ event: "startup-error", error: errMsg(err) });
  console.error("Startup failed:", err);
  process.exit(1);
});
