// Sinh spec của campaign v4 (docs/reports/protocol_v2_3.md, mục "Campaign v4"): một file, chạy trọn trên một máy.
//   node harness/specs/make-campaign-v4.mjs [--q4 <μ*>]   (mặc định μ* = 60)
// Gồm: (1) tám ô của campaign v3 có cấu hình CM đổi quyết định trên mã v4, chép nguyên tham số từ spec v3, trọn ô kèm mọi
// baseline; (2) các ô mới bind, outage (GT-10), xclass xMode number (GT-11(a)). Thứ tự trong file là thứ tự chạy.
// Nếu phần hiệu chỉnh Q4 (seed 101–102) cho μ* khác 60: chạy lại với --q4 <μ*>; lệnh chỉ ghi
// results/runs/_specs/campaign-v4-q4eval-M<μ*>.json (sáu spec đánh giá), chạy trên cùng máy.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const tag = "v4";
const q4New = process.argv.includes("--q4") ? Number(process.argv[process.argv.indexOf("--q4") + 1]) : 60;
if (![0, 30, 60, 120].includes(q4New)) throw new Error(`μ* phải thuộc lưới {0, 30, 60, 120} của 04 mục 14.4, nhận ${q4New}`);
const perMu = mu => (mu === 0 ? "CM-per" : `CM-perM${mu}`);
const S = (scenario, config, profile, seed, params = {}) => ({
  scenario, config: config === "B1" || config === "B3a" ? config : `ENGINE:${config}`, profile, seed, params: { accounts: 64, ...params }, tag,
});

if (q4New !== 60) {
  const extra = [];
  for (const seed of [3, 4]) for (const w of ["reservice-time", "burst", "wload"]) extra.push(S(w, perMu(q4New), "capacity", seed));
  const out = resolve(here, "..", "..", "..", "results", "runs", "_specs", `campaign-v4-q4eval-M${q4New}.json`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(extra, null, 1) + "\n");
  console.log(`${out}: ${extra.length} spec`);
} else {
  const v3 = ["p1", "p2", "p3"].flatMap(p => JSON.parse(readFileSync(`${here}campaign-v3-${p}.json`, "utf8")));
  const cell = (scenario, profile, params = {}) => {
    const want = JSON.stringify(Object.entries({ accounts: 64, ...params }).sort());
    const found = v3.filter(s => s.scenario === scenario && s.profile === profile && !s.env && JSON.stringify(Object.entries(s.params).sort()) === want);
    if (!found.length) throw new Error(`không có ô v3: ${scenario} ${profile} ${want}`);
    return found.map(s => ({ ...s, tag }));
  };
  const list = [
    // Ô mới trước, để biết sớm nếu một dự đoán sai.
    ...[1, 2].flatMap(seed => ["CM", "CM-noBind"].map(c => S("bind", c, "capacity", seed, { mode: "pair", stagS: 115 }))),
    ...[1, 2].flatMap(seed => ["CM", "CM-noDelta"].map(c => S("bind", c, "fast", seed, { mode: "edge", k: 12, stagS: 20 }))),
    ...[1, 2].flatMap(seed => [930, 300].map(outS => S("outage", "B1", "fast", seed, { outS }))),
    ...[1, 2].flatMap(seed => [1, 4].flatMap(nA => ["B4", "B4q", "B4q-ctx", "CM", "CM-E2"].map(c => S("xclass", c, "fast", seed, { nA, xMode: "number", durationS: 480 })))),
    ...cell("mixed", "fast"),
    ...cell("capacity", "capacity", { n: 34 }),
    // Khối Q4 và hai ô gốc của nó, cùng thứ tự với phần 1 của v3 (hiệu chỉnh trước).
    ...v3.filter(s => ["reservice-time", "burst", "wload"].includes(s.scenario) && s.profile === "capacity" && !s.env && Object.keys(s.params).length === 1)
      .map(s => ({ ...s, tag })),
    ...cell("reservice-time", "capacity", { victims: 6 }),
    ...cell("reservice-time", "stress"),
  ];
  const keys = new Set(list.map(s => JSON.stringify([s.scenario, s.config, s.profile, s.seed, s.params, s.env ?? {}])));
  if (keys.size !== list.length) throw new Error("spec trùng");
  writeFileSync(`${here}campaign-v4.json`, JSON.stringify(list, null, 1) + "\n");
  console.log(`campaign-v4.json: ${list.length} spec`);
}
