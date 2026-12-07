// Harness: chạy MỘT lượt thí nghiệm trong một thư mục mới, rồi oracle và phán quyết (04 mục 14, protocol v2).
// Cách gọi (từ gốc repository):  npm run experiment -- <spec.json> [--slot N]
// hoặc:                           node --import tsx testbed/harness/run.ts <spec.json> --slot N
// spec: { scenario, config, profile, seed, params?, env?, tag? } — xem harness/scenarios.ts và PROFILES dưới đây.
// Mỗi slot có bộ cổng riêng (Anvil, facilitator, proxy, merchant), nên nhiều lượt chạy song song được.
// Thư mục: results/runs/<UTC>_<scenario>_<config>_<profile>_s<seed>[_<tag>]_p<băm params>_k<slot>/ — manifest.json, spec.json, log JSONL của mọi
// tiến trình, env-chain.json, oracle.json, obligations.jsonl, verdict.json, STATUS (completed | aborted: lý do).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, createWriteStream } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TESTBED = fileURLToPath(new URL("../", import.meta.url));
const ROOT = resolve(TESTBED, "..");
const ANVIL = process.env.ANVIL ?? join(ROOT, "tools", "foundry", "v1.5.1", process.platform === "win32" ? "anvil.exe" : "anvil");
const FIXTURE = join(TESTBED, "fixtures", "base-sepolia-47591000.json");

export type Spec = {
  scenario: string; config: string; profile: string; seed: number;
  params?: Record<string, unknown>; env?: Record<string, string>; tag?: string;
};

// Quyền điều khiển mà harness trao cho kịch bản (harness/scenarios.ts): lỗi ở proxy merchant ↔ facilitator, ảnh chụp
// kho merchant, khởi động lại merchant (kill, tùy chọn lùi kho về ảnh chụp). Client không dùng các quyền này.
export type Control = {
  storeDir: string;
  proxyFault(body: Record<string, unknown>): Promise<void>;
  snapshotStore(name: string): string;
  restartMerchant(opts?: { rollbackTo?: string }): Promise<{ killedAtMs: number; downAtMs: number; upAtMs: number }>;
};

// Hồ sơ môi trường (04 mục 14.2). landingDelayMs: proxy giữ mỗi /settle loại claim chừng ấy trước khi chuyển tiếp,
// tức giao dịch claim vào khối trong khoảng [delay, delay + nhịp khối + xử lý] kể từ lúc worker gửi.
export const PROFILES: Record<string, { blockS: number; landingDelayMs: number; env: Record<string, string> }> = {
  fast: { blockS: 2, landingDelayMs: 0, env: { XG_LMAX: "10", XG_TAU: "5", XG_B: "25", XG_PERIOD: "60" } },
  capacity: { blockS: 2, landingDelayMs: 24_000, env: { XG_LMAX: "30", XG_TAU: "5", XG_B: "1", XG_PERIOD: "60" } },
  stress: { blockS: 2, landingDelayMs: 40_000, env: { XG_LMAX: "30", XG_TAU: "5", XG_B: "1", XG_PERIOD: "60" } },
};
const COMMON_ENV = { XG_M: "60", XG_D: "900", XG_KQ: "2", XG_CAP: "20000", XG_GAMMA: "60000", XG_WATCH_MS: "1000" };

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function hashTree(dir: string, filter: (p: string) => boolean): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) { if (f !== "node_modules" && f !== "out" && f !== "cache") walk(p); }
      else if (filter(p)) out[relative(ROOT, p).replace(/\\/g, "/")] = sha(readFileSync(p));
    }
  };
  walk(dir);
  return out;
}

function git(args: string[]) {
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  return (r.stdout ?? "").trim();
}

async function waitHttp(url: string, body?: unknown, ms = 60_000) {
  const t0 = Date.now();
  for (;;) {
    try {
      const r = await fetch(url, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
      if (r.status < 500) return;
    } catch { /* chưa lên */ }
    if (Date.now() - t0 > ms) throw new Error(`không lên: ${url}`);
    await sleep(300);
  }
}

export async function runOne(spec: Spec, slot: number): Promise<string> {
  const profile = PROFILES[spec.profile];
  if (!profile) throw new Error(`profile không có: ${spec.profile}`);
  const base = 20_000 + 100 * slot;
  const ports = { anvil: base + 45, proxy: base, facilitator: base + 1, merchant: base + 10 };
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  // Tên gồm slot và băm ngắn của params: hai spec chỉ khác params (ví dụ n, nA) khởi động cùng giây trên hai slot
  // từng ghi chung một thư mục (26/11/2026). Tạo thư mục độc quyền: đã tồn tại thì dừng, không ghi chung.
  const ph = sha(JSON.stringify(spec.params ?? {})).slice(0, 6);
  const id = `${stamp}_${spec.scenario}_${spec.config.replace(":", "-")}_${spec.profile}_s${spec.seed}${spec.tag ? "_" + spec.tag : ""}_p${ph}_k${slot}`;
  const dir = join(ROOT, "results", "runs", id);
  mkdirSync(dirname(dir), { recursive: true });
  mkdirSync(dir);
  const rpc = `http://127.0.0.1:${ports.anvil}`;
  const [mconfig, policy] = spec.config.startsWith("ENGINE:") ? ["ENGINE", spec.config.slice(7)] : [spec.config, ""];
  const xgEnv: Record<string, string> = { ...COMMON_ENV, ...profile.env, ...(spec.env ?? {}) };
  const childEnv = {
    ...process.env, ...xgEnv, RPC_URL: rpc, LOG_DIR: dir, PORT_FAC: String(ports.facilitator), PORT_MERCHANT: String(ports.merchant),
    PORT_PROXY: String(ports.proxy), FACILITATOR_URL: `http://127.0.0.1:${ports.proxy}`, MERCHANT_CONFIG: mconfig,
    XG_POLICY: policy, MERCHANT_STORE: "file", MERCHANT_STORE_DIR: join(dir, "merchant-store"),
    MAX_CLAIMS_PER_BATCH: xgEnv.XG_B, TRUTH_LOG: join(dir, "truth-observe.jsonl"),
  };
  writeFileSync(join(dir, "spec.json"), JSON.stringify(spec, null, 2));
  // Bộ rule và công tắc ablation của cấu hình (docs/reports/protocol_v2_3.md); tham số số tính
  // với đúng biến môi trường của lượt.
  const policies = await import("../mechanisms/policies.js");
  const savedEnv = Object.fromEntries(Object.keys(xgEnv).map(k => [k, process.env[k]]));
  Object.assign(process.env, xgEnv);
  const enginePolicy = policy ? policies.policy(policy) : null;
  for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  const x402Dir = join(TESTBED, "node_modules", "@x402");
  const manifest: Record<string, unknown> = {
    ruleVersion: policies.RULE_SET_VERSION, host: hostname(),
    policy: enginePolicy ? { name: enginePolicy.name, ablations: policies.ablationsOf(enginePolicy), gate: enginePolicy.gate ?? null,
      worker: enginePolicy.worker, queue: enginePolicy.queue, protections: enginePolicy.protections ?? null, reactionBoundS: enginePolicy.reactionBoundS ?? null } : null,
    mechanismsSha256: sha(Object.entries(hashTree(join(TESTBED, "mechanisms"), p => p.endsWith(".ts"))).sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${k} ${v}`).join("\n")),
    x402Packages: Object.fromEntries(readdirSync(x402Dir).map(n => [`@x402/${n}`, JSON.parse(readFileSync(join(x402Dir, n, "package.json"), "utf8")).version])),
    id, spec, slot, ports, profile: { name: spec.profile, ...profile }, env: xgEnv, startedAt: new Date().toISOString(),
    git: { head: git(["rev-parse", "HEAD"]), dirty: git(["status", "--porcelain"]).split("\n").filter(Boolean) },
    node: process.version, anvil: spawnSync(ANVIL, ["--version"], { encoding: "utf8" }).stdout.split("\n")[0],
    code: hashTree(TESTBED, p => /\.(ts|sol|json)$/.test(p) && !p.endsWith("package-lock.json") && !p.includes("fixtures")),
    vendor: Object.fromEntries(readdirSync(join(TESTBED, "vendor")).filter(f => f.endsWith(".tgz")).map(f => [f, sha(readFileSync(join(TESTBED, "vendor", f)))])),
    fixtureSha256: sha(readFileSync(FIXTURE)),
  };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));

  const procs: ChildProcess[] = [];
  const startNode = (name: string, script: string, extra: Record<string, string> = {}) => {
    const out = createWriteStream(join(dir, `${name}.stdout`));
    const p = spawn(process.execPath, ["--import", "tsx", script], { cwd: TESTBED, env: { ...childEnv, ...extra }, windowsHide: true });
    p.stdout?.pipe(out); p.stderr?.pipe(out);
    procs.push(p);
    return p;
  };
  let status = "completed";
  // Phát hiện máy tạm dừng (Modern Standby, ngủ, treo vòng lặp sự kiện): nhịp 1 s; khoảng giữa hai nhịp >= 5 s được
  // ghi vào host-pauses.json. Mốc thời gian của Anvil theo đồng hồ thật nên một lần tạm dừng làm lệch mọi deadline;
  // lượt có tạm dừng bị đánh dấu aborted (verdict.ts đọc file này) và campaign chạy lại spec đó.
  const pauses: { at: string; ms: number }[] = [];
  let beat = Date.now();
  const hb = setInterval(() => { const now = Date.now(); if (now - beat >= 5_000) pauses.push({ at: new Date(beat).toISOString(), ms: now - beat }); beat = now; }, 1_000);
  const writePauses = () => writeFileSync(join(dir, "host-pauses.json"), JSON.stringify({ thresholdMs: 5_000, pauses }, null, 2));
  try {
    // 1. Chuỗi
    const alog = createWriteStream(join(dir, "anvil.log"));
    const anvil = spawn(ANVIL, ["--load-state", FIXTURE, "--chain-id", "84532", "--hardfork", "prague", "--no-mining",
      "--host", "127.0.0.1", "--port", String(ports.anvil)], { windowsHide: true });
    anvil.stdout.pipe(alog); anvil.stderr.pipe(alog);
    procs.push(anvil);
    await waitHttp(rpc, { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] });
    const nAcct = Number(spec.params?.accounts ?? 64);
    const setup = spawnSync(process.execPath, ["--import", "tsx", "chain/setup.ts"], {
      cwd: TESTBED, env: { ...childEnv, SEEDED: `run${spec.seed}:${nAcct}`, BLOCK_INTERVAL_S: String(profile.blockS),
        FORGE: join(ROOT, "tools", "foundry", "v1.5.1", process.platform === "win32" ? "forge.exe" : "forge") },
      encoding: "utf8", maxBuffer: 64 << 20 });
    // spawnSync chặn vòng lặp sự kiện (khoảng 7–10 s); khoảng đó không phải máy tạm dừng, đặt lại mốc nhịp.
    beat = Date.now();
    writeFileSync(join(dir, "env-chain.json"), setup.stdout ?? "");
    writeFileSync(join(dir, "chain-setup.err"), setup.stderr ?? "");
    if (setup.status !== 0) throw new Error(`chain:setup thất bại (${setup.status})`);
    const startBlock = JSON.parse(setup.stdout).block as string;
    // 2. Facilitator, proxy, merchant
    startNode("facilitator", "facilitator/index.ts");
    await waitHttp(`http://127.0.0.1:${ports.facilitator}/health`);
    startNode("proxy", "proxy/index.ts", { PROXY_ROLE: "facilitator", REPLICAS: `http://127.0.0.1:${ports.facilitator}` });
    await waitHttp(`http://127.0.0.1:${ports.proxy}/_health`);
    if (profile.landingDelayMs > 0) {
      const r = await fetch(`http://127.0.0.1:${ports.proxy}/_fault`, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "settle", type: "claim", action: "delay", ms: profile.landingDelayMs, times: 1_000_000 }) });
      if (!r.ok) throw new Error("không đặt được độ trễ landing");
    }
    let merchant = startNode("merchant", "merchant/index.ts", { WATCH_FROM_BLOCK: startBlock });
    await waitHttp(`http://127.0.0.1:${ports.merchant}/_status`, undefined, 120_000);
    const storeDir = join(dir, "merchant-store");
    let restarts = 0;
    const control: Control = {
      storeDir,
      async proxyFault(body) {
        const r = await fetch(`http://127.0.0.1:${ports.proxy}/_fault`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        if (!r.ok) throw new Error(`không đặt được lỗi proxy: ${JSON.stringify(body)}`);
      },
      // Bỏ file khóa và file tạm của FileChannelStorage: khóa còn sót trong kho khôi phục làm mọi lần ghi kênh đó đợi mãi.
      snapshotStore(name) {
        const to = join(dir, name);
        cpSync(storeDir, to, { recursive: true, filter: src => !/\.(lock|tmp)$/.test(src) });
        return to;
      },
      async restartMerchant(opts = {}) {
        const killedAtMs = Date.now();
        await new Promise<void>(done => {
          if (merchant.exitCode !== null || merchant.signalCode !== null) return done();
          merchant.once("exit", () => done());
          merchant.kill("SIGKILL");
        });
        const downAtMs = Date.now();
        if (opts.rollbackTo) {
          rmSync(storeDir, { recursive: true, force: true });
          cpSync(opts.rollbackTo, storeDir, { recursive: true });
        }
        restarts++;
        merchant = startNode(`merchant-restart${restarts}`, "merchant/index.ts", { WATCH_FROM_BLOCK: startBlock });
        await waitHttp(`http://127.0.0.1:${ports.merchant}/_status`, undefined, 120_000);
        return { killedAtMs, downAtMs, upAtMs: Date.now() };
      },
    };
    // 3. Workload (cùng tiến trình): biến môi trường phải có trước khi nạp shared/config.ts
    Object.assign(process.env, { RPC_URL: rpc, LOG_DIR: dir, PORT_MERCHANT: String(ports.merchant) });
    const { runScenario } = await import("./scenarios.js");
    const res = await runScenario(spec, { dir, rpc, merchantUrl: `http://127.0.0.1:${ports.merchant}`, seedName: `run${spec.seed}`, env: xgEnv,
      control, ports });
    writeFileSync(join(dir, "scenario.json"), JSON.stringify(res, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
    const endBlock = await (await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }) })).json() as { result: string };
    // 4. Dừng merchant trước (không flush), rồi oracle khi chuỗi còn chạy
    const horizonMs = Date.now();
    for (const p of procs.slice(1)) p.kill();
    await sleep(1500);
    writeFileSync(join(dir, "oracle-params.json"), JSON.stringify({ startBlock: Number(startBlock), endBlock: Number(BigInt(endBlock.result)), horizonMs,
      thetaLateMs: 600_000, sigInvalidAtH: res.sigInvalidAtH ?? [] }));
    const oracle = spawnSync(process.execPath, ["--import", "tsx", "oracle/index.ts"], {
      cwd: TESTBED, env: { ...childEnv, RUN_DIR: dir, LEDGER_FROM: "observe" }, encoding: "utf8", maxBuffer: 64 << 20 });
    writeFileSync(join(dir, "oracle.stdout"), (oracle.stdout ?? "") + (oracle.stderr ?? ""));
    writePauses();
    const verdict = spawnSync(process.execPath, ["--import", "tsx", "harness/verdict.ts", dir, "--live"], {
      cwd: TESTBED, env: { ...childEnv }, encoding: "utf8", maxBuffer: 64 << 20 });
    writeFileSync(join(dir, "verdict.stdout"), (verdict.stdout ?? "") + (verdict.stderr ?? ""));
    if (oracle.status !== 0 || verdict.status !== 0) status = `completed-analysis-error: oracle=${oracle.status} verdict=${verdict.status}`;
    if (pauses.length) status = `aborted: host pause ${pauses.map(p => `${p.at} ${Math.round(p.ms / 1000)}s`).join(", ")}`;
  } catch (e) {
    status = `aborted: ${(e as Error).message}`;
  } finally {
    clearInterval(hb);
    writePauses();
    for (const p of procs) { try { p.kill(); } catch { /* đã dừng */ } }
    manifest.endedAt = new Date().toISOString();
    manifest.status = status;
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
    writeFileSync(join(dir, "STATUS"), status + "\n");
    seal(dir);
  }
  return dir;
}

// Niêm phong: SHA256SUMS của mọi file trong thư mục lượt (trừ cơ sở dữ liệu SQLite mà .gitignore bỏ qua và chính
// SHA256SUMS); scripts/verify-results.mjs kiểm lại các băm này. late = true: niêm phong sau khi lượt đã xong
// (lượt chạy trước khi harness có bước này), ghi kèm file SEALED_LATE.
export function seal(dir: string, late = false) {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (!/\.sqlite(-shm|-wal)?$/.test(f) && f !== "SHA256SUMS") files.push(p);
    }
  };
  if (late && !existsSync(join(dir, "SEALED_LATE"))) writeFileSync(join(dir, "SEALED_LATE"), `SHA256SUMS ghi sau khi lượt kết thúc, lúc ${new Date().toISOString()}\n`, { flag: "wx" });
  walk(dir);
  const lines = files.sort().map(f => `${sha(readFileSync(f))}  ${relative(dir, f).split("\\").join("/")}`);
  writeFileSync(join(dir, "SHA256SUMS"), lines.join("\n") + "\n", { flag: "wx" });
}

const entry = process.argv[1] ?? "";
if (entry.endsWith("run.ts")) {
  const args = process.argv.slice(2);
  const specPath = args.find(a => !a.startsWith("--"));
  const slot = Number(args[args.indexOf("--slot") + 1] ?? 0) || 0;
  if (!specPath) throw new Error("Usage: run.ts <spec.json> [--slot N]");
  const spec = JSON.parse(readFileSync(resolve(specPath), "utf8")) as Spec;
  runOne(spec, slot).then(d => { console.log(d); process.exit(0); }, e => { console.error(e); process.exit(1); });
}
void dirname; void existsSync;
