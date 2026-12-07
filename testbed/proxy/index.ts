// Proxy tiêm lỗi (docs/research/08_sdk_and_environment.md). Mở rộng từ 5d156ee3:testbed/recovery/lb.ts.
// PROXY_ROLE:
//   facilitator  merchant ↔ facilitator (PORT_PROXY mặc định 4300 → REPLICAS 4301[,4302]). Phân loại theo đường dẫn
//                (verify, settle, supported) và theo paymentPayload.payload.type (deposit, voucher, claim, settle,
//                refund), vì claim, settle và refund đi chung endpoint /settle. Round-robin tách theo thao tác.
//   merchant     client ↔ merchant (PORT_PROXY mặc định 4311 → MERCHANT_URL 4310), chuyển tiếp nguyên header;
//                op là đường dẫn, type là "paid" (có header thanh toán) hoặc "unpaid".
// Lỗi: POST /_fault { op?, type?, action, times?, ms?, value?, delta? } hoặc { op: "clear" }. Một lỗi khớp khi
// op (đường dẫn) và type (loại payload) đều khớp hoặc bị bỏ trống. Hành động:
//   delay          chờ ms rồi chuyển tiếp
//   timeout        không chuyển tiếp, không trả lời (giữ kết nối tới khi phía gọi bỏ)
//   error502       không chuyển tiếp, trả 502
//   drop-response  chuyển tiếp, nhận kết quả, rồi hủy socket với phía gọi
//   mutate         (chỉ facilitator, /settle của deposit) sửa extra.channelState.balance: đặt bằng value, hoặc cộng delta
//   withhold       (chỉ facilitator) không chuyển tiếp; ghi nguyên paymentPayload (đã có chữ ký của server) vào log
//                  (sự kiện "withheld") rồi trả SettleResponse thất bại. Mô phỏng relay giữ chữ ký refund để nộp muộn
//                  (09 Bổ đề 3′, PR2-01): refundWithSignature không có hạn và ai cũng relay được.
// GET /_health; log JSONL mỗi request.
import express from "express";
import { PORTS } from "../shared/config.js";
import { createLogger } from "../shared/instrument.js";

type Fault = { op?: string; type?: string; action: string; times: number; ms?: number; value?: string; delta?: string };

const ROLE = process.env.PROXY_ROLE ?? "facilitator";
if (ROLE !== "facilitator" && ROLE !== "merchant") throw new Error(`PROXY_ROLE không hợp lệ: ${ROLE}`);
const PORT = Number(process.env.PORT_PROXY ?? (ROLE === "facilitator" ? PORTS.merchantFacilitatorProxy : PORTS.clientMerchantProxy));
const TARGETS = ROLE === "facilitator"
  ? (process.env.REPLICAS ?? `http://127.0.0.1:${PORTS.facilitator}`).split(",").map(s => s.trim()).filter(Boolean)
  : [process.env.MERCHANT_URL ?? `http://127.0.0.1:${PORTS.merchant}`];
const log = createLogger(`proxy-${ROLE}-${PORT}`);
const faults: Fault[] = [];
const rr: Record<string, number> = {};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function take(op: string, type: string | undefined): Fault | undefined {
  const f = faults.find(x => x.times > 0 && (!x.op || x.op === op) && (!x.type || x.type === type));
  if (f) f.times--;
  return f;
}

const app = express();

app.post("/_fault", express.json(), (req, res) => {
  const b = req.body ?? {};
  if (b.op === "clear") {
    faults.length = 0;
    for (const k of Object.keys(rr)) delete rr[k];
  } else {
    faults.push({ op: b.op ? String(b.op) : undefined, type: b.type ? String(b.type) : undefined, action: String(b.action),
      times: Number(b.times ?? 1), ms: b.ms === undefined ? undefined : Number(b.ms),
      value: b.value === undefined ? undefined : String(b.value), delta: b.delta === undefined ? undefined : String(b.delta) });
  }
  log({ event: "fault-set", faults });
  res.json({ faults, rr });
});
app.get("/_health", (_req, res) => res.json({ role: ROLE, port: PORT, targets: TARGETS, rr, faults }));

// Áp hành động trước khi chuyển tiếp. Trả true khi đã xử lý xong phản hồi (không chuyển tiếp nữa).
async function before(f: Fault | undefined, res: express.Response, entry: Record<string, unknown>, body?: any) {
  if (!f) return false;
  if (f.action === "withhold") {
    log({ ...entry, event: "withheld", status: 200, fault: f.action, paymentPayload: body?.paymentPayload ?? null });
    res.json({ success: false, errorReason: "relay_withheld", transaction: "", network: body?.paymentRequirements?.network ?? "unknown" });
    return true;
  }
  if (f.action === "delay") {
    log({ ...entry, event: "held", ms: f.ms ?? 0 });
    await sleep(f.ms ?? 0);
  }
  if (f.action === "error502") {
    log({ ...entry, status: 502, fault: f.action });
    res.status(502).json({ error: "proxy: injected 502" });
    return true;
  }
  if (f.action === "timeout") {
    log({ ...entry, status: null, fault: f.action });
    return true;
  }
  return false;
}

// ---------------- merchant ↔ facilitator ----------------
if (ROLE === "facilitator") {
  app.use(express.json({ limit: "2mb" }));
  const forward = async (op: string, req: express.Request, res: express.Response) => {
    const type: string | undefined = req.body?.paymentPayload?.payload?.type;
    const key = `${op}:${type ?? ""}`;
    const idx = rr[key] ?? 0;
    rr[key] = idx + 1;
    const target = TARGETS[idx % TARGETS.length];
    // Lúc proxy nhận request là lúc phía gọi (worker của merchant) gửi; G4_env của worker SDK đo từ mốc này.
    log({ event: "received", op, type: type ?? null, idx });
    const f = take(op, type);
    const entry = { event: "forward", op, type: type ?? null, target, idx, claimId: req.body?.paymentPayload?.extensions?.x402guard?.claimId,
      channelId: req.body?.paymentPayload?.payload?.voucher?.channelId ?? null };
    const t0 = performance.now();
    if (await before(f, res, entry, req.body)) return;
    let status = 502;
    let text = JSON.stringify({ error: "replica_unreachable" });
    try {
      const r = await fetch(`${target}/${op}`, { method: req.method, headers: { "content-type": "application/json" },
        body: req.method === "POST" ? JSON.stringify(req.body) : undefined });
      status = r.status;
      text = await r.text();
    } catch (e) {
      text = JSON.stringify({ error: `replica_unreachable: ${e instanceof Error ? e.message : String(e)}` });
    }
    let body: any;
    try { body = JSON.parse(text); } catch { body = undefined; }
    let mutated: unknown = null;
    if (f?.action === "mutate" && op === "settle" && type === "deposit" && body?.extra?.channelState) {
      const before = String(body.extra.channelState.balance);
      body.extra.channelState.balance = f.value ?? (BigInt(before) + BigInt(f.delta ?? "0")).toString();
      mutated = { field: "extra.channelState.balance", from: before, to: body.extra.channelState.balance };
      text = JSON.stringify(body);
    }
    log({ ...entry, status, ms: Number((performance.now() - t0).toFixed(1)), fault: f?.action ?? null, mutated,
      success: body?.success, isValid: body?.isValid, reason: body?.errorReason ?? body?.invalidReason ?? body?.error, tx: body?.transaction });
    if (f?.action === "drop-response") {
      res.socket?.destroy();
      return;
    }
    res.status(status).type("application/json").send(text);
  };
  app.post("/verify", (req, res) => forward("verify", req, res));
  app.post("/settle", (req, res) => forward("settle", req, res));
  app.get("/supported", async (req, res) => {
    const f = take("supported", undefined);
    if (await before(f, res, { event: "forward", op: "supported" })) return;
    for (const t of TARGETS) {
      try {
        const r = await fetch(`${t}/supported`);
        return res.status(r.status).type("application/json").send(await r.text());
      } catch { /* thử bản sao kế */ }
    }
    res.status(502).json({ error: "no replica" });
  });
}

// ---------------- client ↔ merchant ----------------
const HOP = new Set(["host", "connection", "content-length", "transfer-encoding", "keep-alive"]);
if (ROLE === "merchant") {
  app.use(express.raw({ type: () => true, limit: "2mb" }));
  app.use(async (req, res) => {
    const op = req.path;
    const paid = Boolean(req.header("payment-signature") ?? req.header("x-payment"));
    const f = take(op, paid ? "paid" : "unpaid");
    const entry = { event: "forward", op, method: req.method, orderId: req.header("x-order-id") ?? null, paid };
    const t0 = performance.now();
    if (await before(f, res, entry)) return;
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && typeof v === "string") headers[k] = v;
    let status = 502;
    let buf = Buffer.from(JSON.stringify({ error: "merchant_unreachable" }));
    const out: [string, string][] = [];
    try {
      const r = await fetch(`${TARGETS[0]}${req.originalUrl}`, { method: req.method, headers,
        body: ["GET", "HEAD"].includes(req.method) ? undefined : (req.body as Buffer) });
      status = r.status;
      buf = Buffer.from(await r.arrayBuffer());
      r.headers.forEach((v, k) => { if (!HOP.has(k) && k !== "content-encoding") out.push([k, v]); });
    } catch (e) {
      buf = Buffer.from(JSON.stringify({ error: `merchant_unreachable: ${e instanceof Error ? e.message : String(e)}` }));
    }
    log({ ...entry, status, ms: Number((performance.now() - t0).toFixed(1)), fault: f?.action ?? null,
      paymentResponse: out.some(([k]) => k === "payment-response") });
    if (f?.action === "drop-response") {
      res.socket?.destroy();
      return;
    }
    for (const [k, v] of out) res.setHeader(k, v);
    res.status(status).send(buf);
  });
}

app.listen(PORT, "127.0.0.1", () => {
  log({ event: "start", role: ROLE, port: PORT, targets: TARGETS });
  console.log(`proxy ${ROLE} http://127.0.0.1:${PORT} → ${TARGETS.join(", ")}`);
});
