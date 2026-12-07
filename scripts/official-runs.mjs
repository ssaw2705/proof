// Danh sách lượt chính thức cho phần đánh giá: ô của campaign v4 lấy lượt v4, ô còn lại lấy lượt v3; campaign v5 (review vòng 2)
// thêm các spec của nó như một campaign riêng, không thay ô nào của v3 hay v4.
//   node scripts/official-runs.mjs      → results/report/official-runs.json và official-runs.md
// Quy tắc chọn lượt của mỗi spec: protocol v2.3, mục "Chọn lượt và báo cáo gas" (lượt hoàn tất sớm nhất có verdict trong hoặc
// ngoài giả định, không bị thay thế, không có khoảng tạm dừng máy từ 5 giây; nếu thiếu thì "không kết luận", rồi aborted).
// Cột công bố: "giữ kín" là spec có trong results/runs/_withheld.json (bản artifact không có file này và không có các spec đó).
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RUNS = join(ROOT, "results", "runs"), SPECS = join(ROOT, "testbed", "harness", "specs");
const read = p => JSON.parse(readFileSync(p, "utf8"));
const canon = v => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x));
const specKey = s => canon([s.scenario, s.config, s.profile, s.seed, s.tag ?? "", s.params ?? {}, s.env ?? {}]);
const cellKey = s => canon([s.scenario, s.profile, s.params ?? {}, s.env ?? {}]);

const v3 = ["p1", "p2", "p3"].flatMap(p => read(join(SPECS, `campaign-v3-${p}.json`)));
const extra = existsSync(join(RUNS, "_specs")) ? readdirSync(join(RUNS, "_specs")).filter(f => /^campaign-v4-q4eval-M\d+\.json$/.test(f)).flatMap(f => read(join(RUNS, "_specs", f))) : [];
const v4 = [...read(join(SPECS, "campaign-v4.json")), ...extra];
const v4Cells = new Set(v4.map(cellKey));
// Một ô chia theo seed giữa hai campaign sẽ gộp hai bản mã, nên ô v3 bị thay trọn vẹn.
const v5 = read(join(SPECS, "campaign-v5.json"));
const specs = [...v4, ...v3.filter(s => !v4Cells.has(cellKey(s))), ...v5];

const sup = read(join(RUNS, "_superseded.json"));
const superseded = new Set([...(sup.runs ?? []), ...(sup.groups ?? []).flatMap(g => g.runs)]);
const byKey = new Map();
for (const dir of readdirSync(RUNS).sort()) {
  const d = join(RUNS, dir);
  if (superseded.has(dir) || !existsSync(join(d, "spec.json")) || !existsSync(join(d, "STATUS"))) continue;
  const k = specKey(read(join(d, "spec.json")));
  (byKey.get(k) ?? byKey.set(k, []).get(k)).push(dir);
}
function choose(dirs) {
  const rated = dirs.map(dir => {
    const d = join(RUNS, dir);
    const status = readFileSync(join(d, "STATUS"), "utf8").split(":")[0].trim();
    const pauses = existsSync(join(d, "host-pauses.json")) ? read(join(d, "host-pauses.json")).pauses : [];
    const v = existsSync(join(d, "verdict.json")) ? read(join(d, "verdict.json")) : undefined;
    const bad = status !== "completed" || !v || pauses?.some(p => p.ms >= 5000);
    return { dir, v, rank: bad ? 0 : v.classification === "inconclusive" ? 1 : 2 };
  });
  return rated.sort((a, b) => b.rank - a.rank || (a.dir < b.dir ? -1 : 1))[0];
}
const withheld = existsSync(join(RUNS, "_withheld.json")) ? new Set(read(join(RUNS, "_withheld.json")).map(specKey)) : new Set();
const embargo = s => withheld.has(specKey(s));
const rows = specs.map(s => {
  const c = choose(byKey.get(specKey(s)) ?? []);
  const m = c ? read(join(RUNS, c.dir, "manifest.json")) : undefined;
  return { campaign: s.tag, scenario: s.scenario, profile: s.profile, params: s.params ?? {}, env: s.env ?? {}, config: s.config, seed: s.seed,
    run: c?.dir ?? null, classification: !c ? "missing" : c.rank === 0 ? "aborted" : c.v.classification, p2: c?.rank ? c.v.p2Violations : null, loss: c?.rank ? c.v.lossInclForfeit : null,
    host: m?.host ?? null, gitHead: m?.git?.head ?? null, mechanismsSha256: m?.mechanismsSha256 ?? null, calibration: s.seed >= 101, publish: embargo(s) ? "withheld" : "ok" };
});
const count = f => Object.entries(rows.reduce((o, r) => { const k = f(r); o[k] = (o[k] ?? 0) + 1; return o; }, {})).sort();
const out = join(ROOT, "results", "report");
writeFileSync(join(out, "official-runs.json"), JSON.stringify(rows, null, 1) + "\n");
const md = ["# Danh sách lượt chính thức", "", "Sinh bởi `scripts/official-runs.mjs`. Ô của campaign v4 lấy lượt v4; ô còn lại lấy lượt v3. Không gộp v3 và v4 trong một ô. Campaign v5 là một nhóm riêng. Lượt smoke, lượt v2 và lượt bị thay thế không nằm trong danh sách. Chi tiết từng lượt: `official-runs.json`.", "",
  `Tổng ${rows.length} spec: ${count(r => `${r.campaign} ${r.classification}`).map(([k, n]) => `${k} ${n}`).join("; ")}.`, "",
  "| Ô | Campaign | Cấu hình (số lượt) | Thiếu hoặc hỏng | Công bố |", "| --- | --- | --- | --- | --- |"];
const cells = new Map();
for (const r of rows) { const k = canon([r.campaign, r.scenario, r.profile, r.params, r.env]); (cells.get(k) ?? cells.set(k, []).get(k)).push(r); }
for (const [, rs] of cells) {
  const p = Object.entries(rs[0].params).filter(([k]) => k !== "accounts").map(([k, v]) => `${k} = ${v}`).concat(Object.entries(rs[0].env).map(([k, v]) => `${k} = ${v}`)).join(", ");
  const cfg = Object.entries(rs.reduce((o, r) => { o[r.config] = (o[r.config] ?? 0) + 1; return o; }, {})).map(([c, n]) => `${c.replace("ENGINE:", "")} (${n})`).join(", ");
  md.push(`| ${rs[0].scenario}, ${rs[0].profile}${p ? `, ${p}` : ""} | ${rs[0].campaign} | ${cfg} | ${rs.filter(r => r.classification === "missing" || r.classification === "aborted").length} | ${rs.every(r => r.publish === "withheld") ? "giữ kín" : rs.some(r => r.publish === "withheld") ? "giữ kín một phần (B1)" : "được"} |`);
}
md.push("", "| Mã (`mechanismsSha256`) | Số lượt |", "| --- | --- |", ...count(r => r.mechanismsSha256 ?? "chưa có lượt").map(([k, n]) => `| \`${k}\` | ${n} |`), "");
writeFileSync(join(out, "official-runs.md"), md.join("\n"));
console.log(md.slice(4, 5).join(""), "| hash:", count(r => (r.mechanismsSha256 ?? "—").slice(0, 8)).map(([k, n]) => `${k} ${n}`).join(", "));
