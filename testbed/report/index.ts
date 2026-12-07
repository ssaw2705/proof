// Reporter: sinh lại mọi bảng của campaign từ dữ liệu của các lượt trong results/runs/: verdict.json, và cho tổng theo
// vai trò, obligations.jsonl (nhãn oracle từng nghĩa vụ) ghép với scenario.json (vai trò từng kênh). Không ghi vào
// thư mục lượt. Cách gọi (trong testbed/):
//   node --import tsx report/index.ts [--runs ../results/runs] [--campaign <specs.json>] [--tag <tag>] [--out <file.md>] [--latex <thư mục>]
// Có thể lặp --campaign khi danh sách spec được chia thành nhiều phần. --tag v2 dùng danh sách protocol v2.
// --latex: thêm các bảng LaTeX (tabular) cho bài, mỗi câu hỏi một file eval-q<k>.tex.
// Mỗi ô (scenario, config, profile, params) báo: số lượt theo phân loại, số vi phạm P2, phần lộ chưa trả lúc finalize,
// tổn thất theo nhãn oracle, request phục vụ theo vai trò, từ chối của cổng, claim và gas, landing và τ đo được.
// Không gộp lượt ngoài giả định vào lượt trong giả định; lượt aborted được liệt kê riêng.
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Spec } from "../harness/run.js";
import { canonicalJson, specKey } from "../harness/spec-key.js";

const args = process.argv.slice(2);
const opt = (k: string, d?: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const runsDir = resolve(opt("--runs", "../results/runs")!);
const tag = opt("--tag");
const out = opt("--out");
const latexDir = opt("--latex");
const explicitCampaigns = args.flatMap((arg, i) => arg === "--campaign" ? [args[i + 1]] : []);
if (explicitCampaigns.some(path => !path || path.startsWith("--"))) throw new Error("--campaign cần đường dẫn file spec");
const campaigns = explicitCampaigns.length ? explicitCampaigns.map(path => resolve(path)) : tag === "v2"
  ? ["campaign-v2.json", "campaign-v2b.json", "campaign-v2-q4eval.json"]
    .map(name => fileURLToPath(new URL(`../harness/specs/${name}`, import.meta.url))).filter(path => existsSync(path)) : [];
if (tag && !campaigns.length) throw new Error(`Thiếu --campaign cho tag ${tag}`);
const allowed = campaigns.length ? new Set(campaigns.flatMap(file => (JSON.parse(readFileSync(file, "utf8")) as Spec[]).map(specKey))) : undefined;

type V = Record<string, any>;
type R = { dir: string; v: V; status: string; rule: string; code: string };
const selected = new Map<string, R>();
// Lượt bị thay thế (results/runs/_superseded.json): không vào bảng, liệt kê cuối báo cáo.
const superseded = existsSync(join(runsDir, "_superseded.json")) ? JSON.parse(readFileSync(join(runsDir, "_superseded.json"), "utf8")) : { runs: [], note: "" };
// groups: các nhóm lượt bị thay thế vì lý do khác, mỗi nhóm một ghi chú.
const supGroups: { note: string; runs: string[] }[] = [{ note: String(superseded.note), runs: superseded.runs }, ...(superseded.groups ?? [])];
const supSet = new Set<string>(supGroups.flatMap(g => g.runs));
const preference = (r: R) => r.status !== "completed" || r.v.classification === "aborted" ? 0
  : r.v.classification === "inconclusive" ? 1 : 2;
for (const d of readdirSync(runsDir).sort()) {
  const p = join(runsDir, d);
  if (supSet.has(d)) continue;
  if (!existsSync(join(p, "spec.json"))) continue;
  const spec = JSON.parse(readFileSync(join(p, "spec.json"), "utf8")) as Spec;
  if (tag && spec.tag !== tag) continue;
  const key = specKey(spec);
  if (allowed && !allowed.has(key)) continue;
  const statusFile = join(p, "STATUS");
  if (!existsSync(statusFile)) continue;
  // Bảng dùng verdict.json của chính lượt. Phân tích lại (verdict-v3.json) của lượt chạy trước khi có các mốc v3 thiếu
  // mốc đo, nên chỉ dùng khi được yêu cầu rõ bằng --use-reanalysis.
  const path = (args.includes("--use-reanalysis") ? ["verdict-v3.json", "verdict.json"] : ["verdict.json"]).map(file => join(p, file)).find(existsSync);
  const v: V = path ? JSON.parse(readFileSync(path, "utf8")) : {};
  const status = readFileSync(statusFile, "utf8").trim();
  const pause = join(p, "host-pauses.json");
  const pauses = existsSync(pause) ? JSON.parse(readFileSync(pause, "utf8")).pauses : v.hostPauses;
  if (status !== "completed" || !path || pauses?.some((entry: { ms: number }) => entry.ms >= 5_000)) v.classification = "aborted";
  const manifestPath = join(p, "manifest.json");
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : {};
  const code = manifest.codeSha256 ?? (manifest.code ? createHash("sha256").update(canonicalJson(manifest.code)).digest("hex") : "chưa ghi");
  const run = { dir: d, v: { ...v, ...spec, params: spec.params ?? {} }, status, rule: manifest.ruleVersion ?? "chưa ghi", code };
  const previous = selected.get(key);
  if (!previous || preference(run) > preference(previous)) selected.set(key, run);
}
const runs = [...selected.values()];

const big = (x: unknown) => BigInt(String(x ?? 0));
const calib = (v: V) => [101, 102].includes(Number(v.seed));
const cellKey = (v: V) => JSON.stringify([`${v.scenario}${calib(v) ? " (hiệu chỉnh Q4)" : ""}`, v.profile,
  canonicalJson(Object.fromEntries(Object.entries(v.params).filter(([k]) => !["accounts", "tail"].includes(k))))]);
const provenance = (rs: R[]) => [...new Set(rs.map(r => `${r.rule} / ${r.code}`))].join(", ");
const gasOf = (v: V) => v.claims?.missingReceipts > 0 ? null : v.claims?.gasUsed ?? null;
const g4Definition = (v: V) => v.assumptions?.g4Definition ?? "landing v2";
const g4MaxMs = (v: V) => {
  const assumptions = v.assumptions;
  if (g4Definition(v) === "G4_env") return assumptions.g4EnvMaxMs ?? NaN;
  return assumptions?.lEffMaxMs ?? assumptions?.landingMaxMs ?? NaN;
};
const groups = new Map<string, Map<string, R[]>>();
for (const r of runs) {
  const g = groups.get(cellKey(r.v)) ?? groups.set(cellKey(r.v), new Map()).get(cellKey(r.v))!;
  (g.get(r.v.config) ?? g.set(r.v.config, []).get(r.v.config)!).push(r);
}
const range = (xs: bigint[]) => (xs.length ? (xs.length === 1 ? xs[0].toString() : `${[...xs].sort((a, b) => (a < b ? -1 : 1))[0]}–${[...xs].sort((a, b) => (a < b ? 1 : -1))[0]}`) : "—");
const nums = (xs: number[]) => (xs.length ? (xs.length === 1 ? String(xs[0]) : `${Math.min(...xs)}–${Math.max(...xs)}`) : "—");
// Đo thêm của protocol v2.3: F (bỏ quyền do kho), lệch sổ phí với log client, B-SR11/B-SR13, recovery, refund-late.
const extra = (v: V) => {
  const parts: string[] = [];
  if (v.forfeited != null) parts.push(`F=${v.forfeited}`);
  if (v.clientLedger) parts.push(v.clientLedger.ok ? "sổ=log" : `lệch sổ ${v.clientLedger.servedNotCommitted}/${v.clientLedger.committedNotServed}`);
  if (v.claims?.noOp) parts.push(`no-op=${v.claims.noOp}`);
  if (v.claims?.successWithoutEffect) parts.push(`báo-thành-công-không-hiệu-ứng=${v.claims.successWithoutEffect}`);
  if (v.claims?.gasOnFailedOrNoOp && v.claims.gasOnFailedOrNoOp !== "0") parts.push(`gas lỗi/no-op=${v.claims.gasOnFailedOrNoOp}`);
  if (v.recovery) parts.push(`dùng lại=${v.recovery.reusedPositions}, kẹt=${v.recovery.stuckChannels}, tĩnh lặng=${v.recovery.quiet?.ms == null ? "—" : `${Math.round(v.recovery.quiet.ms / 100) / 10}s`}`);
  if (v.refunds) parts.push(`refund cổng=${(v.refunds.gate ?? []).map((g: V) => (g.ok ? "nhận" : g.reason)).join("/") || "—"}, giữ=${v.refunds.withheld}, relay=${v.refunds.lateRelay ?? "—"}`);
  return parts.join("; ") || "—";
};
const served = (v: V, roles: string[]) => {
  let ok = 0, sent = 0;
  for (const r of roles) { ok += v.requests?.[r]?.ok ?? 0; sent += v.requests?.[r]?.sent ?? 0; }
  return sent ? `${ok}/${sent}` : "—";
};

const lines: string[] = [`# Bảng campaign${tag ? ` \`${tag}\`` : ""}`, "", `Sinh bởi \`testbed/report/index.ts\` từ ${runs.length} thư mục trong \`${runsDir.replace(/\\/g, "/").split("/").slice(-2).join("/")}\`. Mỗi dòng là một cấu hình trong một ô; số liệu là khoảng min–max qua các lượt trong giả định (lượt ngoài giả định và aborted đếm riêng). Tiền tính bằng đơn vị nhỏ nhất của USDC (giá 1 000 mỗi request).`, ""];
for (const [ck, g] of groups) {
  const [scenario, profile, params] = JSON.parse(ck) as string[];
  lines.push(`## ${scenario} — ${profile} — ${params}`, "");
  lines.push(`Bộ rule / SHA-256 của mã ${provenance([...g.values()].flat())}`, "");
  lines.push("| Cấu hình | Lượt (trong / ngoài / không kết luận / aborted) | Vi phạm P2 (vai trò) | Kênh rút / có phí lộ lúc rút | Phần lộ chưa trả lúc finalize | Tổn thất (oracle) | Q (còn thu) | Phục vụ trung thực / nạn nhân | Phục vụ kênh khác | Từ chối của cổng | Claim gửi / thành công | Thất bại claim | Gas đã dùng | Gas / 1 000 đơn vị C | G4 max (s) | τ max (s) | Đo thêm |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const [config, rs] of [...g].sort()) {
    const inA = rs.filter(r => r.v.classification === "in-assumption"), outA = rs.filter(r => r.v.classification === "out-of-assumption");
    const inc = rs.filter(r => r.v.classification === "inconclusive");
    const ab = rs.filter(r => r.v.classification === "aborted");
    const use = inA.length ? inA : outA;
    const p2 = use.map(r => Number(r.v.p2Violations ?? 0));
    const loss = use.filter(r => r.v.loss != null).map(r => big(r.v.loss));
    const expU = use.map(r => big(r.v.exposedUnpaidAtFinalize));
    const q = use.filter(r => r.v.oracle).map(r => big(r.v.oracle.totals.Q));
    // gasUsed = null khi thiếu receipt (verdict: missingReceipts): thiếu dữ liệu, không tính là 0 (04 mục 14.4).
    const withGas = use.filter(r => gasOf(r.v) !== null);
    const gas = withGas.map(r => big(gasOf(r.v)));
    const missing = use.reduce((sum, r) => sum + Number(r.v.claims?.missingReceipts ?? 0), 0);
    const gasCell = `${range(gas)}${missing ? ` (thiếu ${missing} receipt)` : ""}`;
    const gpu = withGas.filter(r => r.v.oracle && big(r.v.oracle.totals.C) > 0n).map(r => Number(big(gasOf(r.v)) * 1000n / big(r.v.oracle.totals.C)));
    const methods = [...new Set(use.map(r => g4Definition(r.v)))];
    const measured = methods.map(method => {
      const values = use.filter(r => g4Definition(r.v) === method).map(r => Math.round(g4MaxMs(r.v) / 100) / 10).filter(Number.isFinite);
      return `${method} ${nums(values)}`;
    }).join(", ");
    const rej = use.map(r => Object.entries(r.v.gateRejects ?? {}).map(([k, n]) => `${k}:${n}`).join(", ") || "0");
    const fails = use.map(r => Object.entries(r.v.claims?.failures ?? {}).map(([k, n]) => `${k.replace("invalid_batch_settlement_evm_", "")}:${n}`).join(", ") || "0");
    const sub = use.map(r => `${r.v.claims?.submitted ?? "—"}/${r.v.claims?.succeeded ?? "—"}`);
    const p2roles = use.map(r => { const m: Record<string, number> = {}; for (const x of r.v.deadline ?? []) if (x.p2Violated) m[x.role ?? "?"] = (m[x.role ?? "?"] ?? 0) + 1; return Object.entries(m).map(([k, n]) => `${k}:${n}`).join(",") || "0"; });
    const wex = use.map(r => `${r.v.withdrawals ?? "—"}/${r.v.exposedAtTwChannels ?? "—"}`);
    lines.push(`| ${config}${!inA.length && outA.length ? " (ngoài giả định)" : ""} | ${inA.length} / ${outA.length} / ${inc.length} / ${ab.length} | ${nums(p2)} (${p2roles.join("; ")}) | ${wex.join("; ")} | ${range(expU)} | ${range(loss)} | ${range(q)} | ${use.map(r => served(r.v, ["honest", "victim"])).join("; ") || "—"} | ${use.map(r => served(r.v, ["chaser", "adversary", "xclass", "burst", "cap", "withdrawer"])).join("; ") || "—"} | ${[...new Set(rej)].join("; ")} | ${sub.join("; ")} | ${[...new Set(fails)].join("; ")} | ${gasCell} | ${nums(gpu)} | ${measured || "—"} | ${nums(use.map(r => Math.round((r.v.assumptions?.tauMaxMs ?? NaN) / 100) / 10).filter(Number.isFinite))} | ${use.map(r => extra(r.v)).join("; ")} |`);
  }
  lines.push("", "Lượt: " + [...g.values()].flat().map(r => `\`${r.dir}\` (${r.status.split(":")[0]}, ${r.v.classification})`).join("; "), "");
}
if (supSet.size) {
  lines.push("## Lượt bị thay thế (không vào bảng)", "");
  // reasons: lý do riêng của từng lượt (nếu có), in sau tên lượt.
  const why = (d: string) => superseded.reasons?.[d] ? ` — ${superseded.reasons[d]}` : "";
  for (const g of supGroups) if (g.runs.length) lines.push(g.note, "", ...g.runs.map(d => `- \`${d}\`${why(d)}`), "");
}
const text = lines.join("\n") + "\n";
if (out) { mkdirSync(dirname(resolve(out)), { recursive: true }); writeFileSync(resolve(out), text); console.log(resolve(out)); }
else if (!latexDir) console.log(text);

// ---------- Bảng LaTeX cho bài ----------
// Tổng theo vai trò từ obligations.jsonl (nhãn oracle) và scenario.json (vai trò kênh); đơn vị: số phí (giá 1 000).
type RT = Record<string, Record<string, bigint>>;
function roleTotals(dir: string): RT | null {
  const p = join(runsDir, dir);
  if (!existsSync(join(p, "obligations.jsonl")) || !existsSync(join(p, "scenario.json"))) return null;
  const roles = new Map<string, string>();
  for (const r of JSON.parse(readFileSync(join(p, "scenario.json"), "utf8")).roles ?? []) if (r.channelId) roles.set(String(r.channelId).toLowerCase(), r.role);
  const t: RT = {};
  for (const l of readFileSync(join(p, "obligations.jsonl"), "utf8").split("\n")) {
    if (!l.trim()) continue;
    const o = JSON.parse(l);
    const role = roles.get(String(o.channelId).toLowerCase()) ?? "?";
    (t[role] ??= {})[o.label] = (t[role][o.label] ?? 0n) + BigInt(o.amount);
  }
  return t;
}
const PRICE = 1000n;
const fee = (x: bigint) => (x % PRICE === 0n ? (x / PRICE).toString() : (Number(x) / 1000).toFixed(1));
const rngB = (xs: bigint[]) => {
  if (!xs.length) return "--";
  const a = [...xs].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  return a[0] === a.at(-1) ? fee(a[0]) : `${fee(a[0])}--${fee(a.at(-1)!)}`;
};
const rngN = (xs: number[], d = 0) => {
  const f = xs.filter(x => Number.isFinite(x));
  if (!f.length) return "--";
  const lo = Math.min(...f).toFixed(d), hi = Math.max(...f).toFixed(d);
  return lo === hi ? lo : `${lo}--${hi}`;
};
const texCfg = (c: string) => c.replace(/^ENGINE:/, "").replace(/^CM-perM(\d+)$/, "CM-per$_{$1}$");
const CFG_ORDER = ["ENGINE:CM", "ENGINE:CM-E2", "ENGINE:CM-per", "ENGINE:CM-perM30", "ENGINE:CM-perM60", "ENGINE:CM-perM120", "ENGINE:CM-edf", "ENGINE:CM-nocnt",
  "ENGINE:B5", "ENGINE:B4q", "ENGINE:B4", "ENGINE:B3b", "B3a", "ENGINE:B2", "B1"];
const rank = (c: string) => (CFG_ORDER.includes(c) ? CFG_ORDER.indexOf(c) : 100);
const sel = (f: (v: V) => boolean) => runs.filter(r => f(r.v));
const groupCfg = (rs: R[]) => {
  const m = new Map<string, R[]>();
  for (const r of rs) (m.get(r.v.config) ?? m.set(r.v.config, []).get(r.v.config)!).push(r);
  return [...m].sort(([a], [b]) => rank(a) - rank(b));
};
const counts = (rs: R[]) => ["in-assumption", "out-of-assumption", "inconclusive", "aborted"]
  .map(kind => rs.filter(r => r.v.classification === kind).length).join("/");
// Lượt dùng cho số liệu: trong giả định nếu có; nếu không có lượt nào trong giả định thì lượt ngoài giả định (đánh dấu †).
const usable = (rs: R[]) => {
  const i = rs.filter(r => r.v.classification === "in-assumption");
  const o = rs.filter(r => r.v.classification === "out-of-assumption");
  return i.length ? { use: i, mark: "" } : { use: o, mark: o.length ? "$^\\dagger$" : "" };
};
const servedPair = (v: V, roles: string[]) => {
  let ok = 0, sent = 0;
  for (const r of roles) { ok += v.requests?.[r]?.ok ?? 0; sent += v.requests?.[r]?.sent ?? 0; }
  return sent ? `${ok}/${sent}` : "--";
};
const uniq = (xs: string[]) => [...new Set(xs)].join("; ");
const sumRej = (v: V) => Object.values(v.gateRejects ?? {}).reduce((s: number, n) => s + Number(n), 0);
const collected = (v: V) => big(v.oracle?.totals?.C) + big(v.oracle?.totals?.["C_trễ"]);
const gasPerFee = (v: V) => (gasOf(v) !== null && collected(v) > 0n ? Number((big(gasOf(v)) * PRICE) / collected(v)) : NaN);
const BR = "\\\\";
type Cell = { label: string; set?: string; f: (v: V) => boolean };

function block(head: string, cols: string, cells: Cell[], row: (cfg: string, rs: R[], use: R[], mark: string) => string[]): string {
  const included = runs.filter(r => cells.some(cell => cell.f(r.v)));
  const L: string[] = [`% Bộ rule / SHA-256: ${provenance(included) || "chưa ghi"}`, "% Lượt: trong / ngoài / không kết luận / aborted",
    `\\begin{tabular}{@{}${cols}@{}}`, "\\toprule", head + ` ${BR}`, "\\midrule"];
  let first = true;
  for (const c of cells) {
    const g = groupCfg(sel(c.f));
    if (!g.length) continue;
    if (!first) L.push("\\addlinespace");
    first = false;
    g.forEach(([cfg, rs], i) => {
      const { use, mark } = usable(rs);
      const lead = c.set !== undefined ? [i === 0 ? c.set : "", i === 0 ? c.label : ""] : [i === 0 ? c.label : ""];
      L.push([...lead, ...row(cfg, rs, use, mark)].join(" & ") + ` ${BR}`);
    });
  }
  L.push("\\bottomrule", "\\end{tabular}");
  return L.join("\n") + "\n";
}

// Bảng Q1, Q2 cho bài: bản gọn để vừa khổ chữ LNCS (12,2 cm) ở \scriptsize, không thu nhỏ. Cột bỏ khỏi bản gọn
// (phần lộ chưa trả lúc finalize, request của nạn nhân, landing lớn nhất, số kênh trung thực đã claim, giao dịch
// revert) vẫn có ở bảng Markdown; bài nêu giá trị của chúng trong chú thích hoặc thân bài.
const h2 = (a: string, b: string) => `\\begin{tabular}[b]{@{}c@{}}${a}${BR}${b}\\end{tabular}`;
const texQ1 = () => block(
  `Workload & Config. & Runs & ${h2("P2", "viol.")} & Loss & ${h2("Others", "served")} & Rejected`,
  "llccccc",
  [
    { label: "(b2), $B{+}1$ victims", f: v => v.scenario === "reservice-time" && v.profile === "capacity" && !calib(v) && !v.params?.victims && ![3, 4].includes(Number(v.seed)) },
    { label: "(b2), 6 victims", f: v => v.scenario === "reservice-time" && v.profile === "capacity" && Number(v.params?.victims) === 6 },
    { label: "(b1) burst", f: v => v.scenario === "burst" && v.profile === "capacity" && !calib(v) && ![3, 4].includes(Number(v.seed)) },
    { label: "(a), 1 victim", f: v => v.scenario === "reservice-amt" && !v.params?.victims },
    { label: "(a), 6 victims", f: v => v.scenario === "reservice-amt" && Number(v.params?.victims) === 6 },
    { label: "capacity, $n = 34$", f: v => v.scenario === "capacity" && Number(v.params?.n) === 34 },
    { label: "(b2), stress", f: v => v.scenario === "reservice-time" && v.profile === "stress" },
  ],
  (cfg, rs, use, mark) => [
    texCfg(cfg) + mark, counts(rs), rngN(use.map(r => Number(r.v.p2Violations ?? 0))),
    rngB(use.filter(r => r.v.loss != null).map(r => big(r.v.loss))),
    uniq(use.map(r => servedPair(r.v, ["chaser", "burst", "cap"]))), rngN(use.map(r => sumRej(r.v))),
  ]);

const texQ2 = () => block(
  `Workload & Config. & Runs & ${h2("Honest", "unclaimed")} & ${h2("Claims", "ok/sent")} & ${h2("Adversary", "loss")} & ${h2("Gas", "per fee")}`,
  "llccccc",
  [
    { label: "class X, $\\nA = 1$", f: v => v.scenario === "xclass" && !v.params?.xMode && Number(v.params?.nA) === 1 },
    { label: "class X, $\\nA = 4$", f: v => v.scenario === "xclass" && !v.params?.xMode && Number(v.params?.nA) === 4 },
  ],
  (cfg, rs, use, mark) => {
    const rt = use.map(r => roleTotals(r.dir));
    const hq = rt.map(t => t?.honest?.Q ?? 0n);
    const xl = rt.map(t => Object.entries(t ?? {}).filter(([k]) => k === "xclass" || k === "adversary")
      .reduce((s, [, m]) => s + (m["L_chứng_cứ"] ?? 0n) + (m["L_rút"] ?? 0n) + (m["L_khác"] ?? 0n), 0n));
    return [texCfg(cfg) + mark, counts(rs), rngB(hq), uniq(use.map(r => `${r.v.claims?.succeeded ?? "--"}/${r.v.claims?.submitted ?? "--"}`)),
      rngB(xl), rngN(use.map(r => gasPerFee(r.v)))];
  });

const texQ3 = () => block(
  "Config. & Runs & Served & Claimed & Unclaimed at $H$ & Claim txs ok/sent & Gas per fee",
  "lcccccc",
  [{ label: "", f: v => v.scenario === "benign" }],
  (cfg, rs, use, mark) => [texCfg(cfg) + mark, counts(rs), uniq(use.map(r => servedPair(r.v, ["honest"]))), rngB(use.map(r => collected(r.v))),
    rngB(use.map(r => big(r.v.oracle?.totals?.Q))), uniq(use.map(r => `${r.v.claims?.succeeded ?? "--"}/${r.v.claims?.submitted ?? "--"}`)),
    rngN(use.map(r => gasPerFee(r.v)))]).replace(/^ & /gm, "");

const texQ4 = () => block(
  "Set & Workload & Config. & Runs & P2 viol. & Loss & Served (victims or honest) & Rejected",
  "lllccccc",
  [
    { set: "calibration", label: "(b2) re-service", f: v => v.scenario === "reservice-time" && calib(v) },
    { set: "", label: "(b1) burst", f: v => v.scenario === "burst" && calib(v) },
    { set: "evaluation", label: "(b2) re-service", f: v => v.scenario === "reservice-time" && v.profile === "capacity" && [3, 4].includes(Number(v.seed)) },
    { set: "", label: "(b1) burst", f: v => v.scenario === "burst" && [3, 4].includes(Number(v.seed)) },
    { set: "", label: "honest load", f: v => v.scenario === "wload" },
  ],
  (cfg, rs, use, mark) => [texCfg(cfg) + mark, counts(rs), rngN(use.map(r => Number(r.v.p2Violations ?? 0))),
    rngB(use.filter(r => r.v.loss != null).map(r => big(r.v.loss))), uniq(use.map(r => servedPair(r.v, ["victim", "honest"]))), rngN(use.map(r => sumRej(r.v)))]);

const texQ5 = () => {
  const ns = [...new Set(sel(v => v.scenario === "capacity").map(r => Number(r.v.params?.n)))].sort((a, b) => a - b);
  return block(
    "$n$ & Config. & Runs & Exposed at $t_w$ & P2 viol. & Unpaid at $d$ & Loss & Opens refused",
    "rlcccccc",
    ns.map(n => ({ label: String(n), f: (v: V) => v.scenario === "capacity" && Number(v.params?.n) === n })),
    (cfg, rs, use, mark) => [texCfg(cfg) + mark, counts(rs), uniq(use.map(r => String(r.v.exposedAtTwChannels ?? "--"))),
      rngN(use.map(r => Number(r.v.p2Violations ?? 0))), rngB(use.map(r => big(r.v.exposedUnpaidAtFinalize))),
      rngB(use.filter(r => r.v.loss != null).map(r => big(r.v.loss))), rngN(use.map(r => sumRej(r.v)))]);
};

if (latexDir) {
  mkdirSync(resolve(latexDir), { recursive: true });
  const head = `% Sinh bởi testbed/report/index.ts${tag ? ` --tag ${tag}` : ""} từ ${runs.length} thư mục lượt; không sửa tay.\n`;
  for (const [f, g] of [["eval-q1.tex", texQ1], ["eval-q2.tex", texQ2], ["eval-q3.tex", texQ3], ["eval-q4.tex", texQ4], ["eval-q5.tex", texQ5]] as const) {
    writeFileSync(join(resolve(latexDir), f), head + g());
    console.log(join(resolve(latexDir), f));
  }
}
