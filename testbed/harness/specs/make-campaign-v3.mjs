// Sinh ba file spec của campaign v3 (docs/reports/protocol_v2_3.md mục "Campaign v3"), mỗi file cho một máy.
//   node harness/specs/make-campaign-v3.mjs [--q4 <μ*>]   (mặc định μ* = 60, chốt từ phần hiệu chỉnh của campaign v2)
// Kết quả: harness/specs/campaign-v3-p1.json, -p2.json, -p3.json. Thứ tự trong mỗi file là thứ tự chạy.
// Ràng buộc chia máy (protocol v2.3):
//  - Phần 1 chạy trọn trên một máy: khối Q4 (hiệu chỉnh seed 101–102, đánh giá seed 3–4) cùng hai ô gốc của nó
//    (reservice-time, burst ở hồ sơ capacity, không tham số thêm) và wload. μ* là một biên chung cho hai workload hiệu
//    chỉnh và được đánh giá trên ba workload (04 mục 14.4), nên hiệu chỉnh và đánh giá phải ở cùng môi trường.
//  - Chuỗi capacity (phần 2) chạy trên một máy: n* là n lớn nhất không vi phạm khi tắt bộ đếm.
//  - Mỗi ô còn lại nằm trọn trong một phần: các cấu hình của một ô được so trên cùng lịch.
//  - benign, recovery, refund-late, crash-e, stress không ràng buộc máy: dự đoán đúng/sai trên từng lượt, hoặc số đo
//    tất định; chúng chỉ dùng để cân thời gian giữa các phần.
// Nếu phần hiệu chỉnh Q4 (seed 101–102) của campaign v3 cho μ* khác 60: node harness/specs/make-campaign-v3.mjs --q4 <μ*>.
// Lệnh này không ghi lại ba file trên (mã đóng băng giữ nguyên). Nó chỉ ghi results/runs/_specs/campaign-v3-q4eval-M<μ*>.json:
// sáu spec đánh giá CM-perM<μ*> (seed 3–4; reservice-time, burst, wload), chạy trên cùng máy với phần 1. Lượt CM của các
// seed đó đã có trong phần 1; các lượt đánh giá với μ* = 60 vẫn được báo cáo riêng.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const tag = "v3";
const q4 = 60;
const q4New = process.argv.includes("--q4") ? Number(process.argv[process.argv.indexOf("--q4") + 1]) : q4;
if (![0, 30, 60, 120].includes(q4New)) throw new Error(`μ* phải thuộc lưới {0, 30, 60, 120} của 04 mục 14.4, nhận ${q4New}`);
const perMu = mu => (mu === 0 ? "CM-per" : `CM-perM${mu}`);
const S = (scenario, config, profile, seed, params = {}, env) => ({
  scenario, config: config === "B1" || config === "B3a" ? config : `ENGINE:${config}`, profile, seed,
  params: { accounts: 64, ...params }, ...(env ? { env } : {}), tag,
});
const key = s => JSON.stringify([s.scenario, s.config, s.profile, s.seed, s.params, s.env ?? {}]);
const all = new Set();
const part = () => {
  const list = [], seen = new Set();
  return {
    list,
    add: s => {
      if (seen.has(key(s))) return;
      if (all.has(key(s))) throw new Error(`spec nằm ở hai phần: ${key(s)}`);
      seen.add(key(s)); all.add(key(s)); list.push(s);
    },
  };
};

// ---------- phần 1: khối Q4 và hai ô gốc của nó (một máy, cùng số slot từ đầu tới cuối) ----------
const p1 = part();
// Hiệu chỉnh trước, để biết μ* sớm.
for (const w of ["reservice-time", "burst"]) for (const seed of [101, 102]) for (const mu of [0, 30, 60, 120]) p1.add(S(w, perMu(mu), "capacity", seed));
// Đánh giá Q4: an toàn trên reservice-time và burst, tỷ lệ nhận trên wload.
for (const seed of [3, 4]) for (const c of ["CM", perMu(q4)]) for (const w of ["reservice-time", "burst", "wload"]) p1.add(S(w, c, "capacity", seed));
// Seed 3–4 của các cấu hình khác; lượt CM dùng chung với phần đánh giá.
for (const seed of [3, 4]) for (const c of ["CM", "CM-per", "B1", "B5"]) for (const w of ["reservice-time", "burst"]) p1.add(S(w, c, "capacity", seed));
// Seed 1–2 của hai ô gốc.
for (const seed of [1, 2]) {
  for (const c of ["CM", "CM-per", "CM-edf", "B5", "B1"]) p1.add(S("reservice-time", c, "capacity", seed));
  for (const c of ["CM", "CM-per", "B5"]) p1.add(S("burst", c, "capacity", seed));
}

// ---------- phần 2: chuỗi capacity, các ô reservice khác, và lượt không ràng buộc máy ----------
const p2 = part();
for (const seed of [1, 2]) for (const c of ["CM", "CM-nocnt"]) p2.add(S("capacity", c, "capacity", seed, { n: 34 }));
for (const n of [20, 26, 30, 31, 32, 33, 40]) p2.add(S("capacity", "CM-nocnt", "capacity", 1, { n }));
for (const seed of [1, 2]) {
  for (const c of ["CM", "CM-edf", "B5"]) p2.add(S("reservice-amt", c, "capacity", seed));
  for (const c of ["CM", "CM-per", "B5"]) p2.add(S("reservice-time", c, "capacity", seed, { victims: 6 }));
  for (const c of ["CM", "CM-edf", "B5"]) p2.add(S("reservice-amt", c, "capacity", seed, { victims: 6 }));
}
// Biến thể: kênh chen chỉ rút một phí (1000 đơn vị), phí của nó an toàn; CM khác được EDF thường.
for (const seed of [1, 2]) for (const c of ["CM", "CM-edf"]) p2.add(S("reservice-time", c, "capacity", seed, { chaserW: 1000 }));
p2.add(S("reservice-time", "CM", "stress", 1));
// recovery ở hồ sơ capacity: proxy giữ mỗi claim 24 s (trong G4, L_max = 30 s), nên claim gửi trước lần kill vào khối
// sau lần khởi động lại; XG_B = 3 để một claim phủ cả ba kênh.
for (const seed of [1, 2]) for (const c of ["CM", "CM-noR", "B1"]) p2.add(S("recovery", c, "capacity", seed, {}, { XG_B: "3" }));
// XG_PERIOD dài hơn lượt: không claim định kỳ nào vào khối trước finalize, như lịch của phản ví dụ PR2-01 A.
for (const seed of [1, 2]) for (const c of ["CM", "CM-noSprime", "B1"]) p2.add(S("refund-late", c, "fast", seed, {}, { XG_PERIOD: "3600" }));
for (const seed of [1, 2]) for (const c of ["CM", "CM-noE"]) p2.add(S("crash-e", c, "fast", seed));
for (const seed of [1, 2, 3, 4, 5]) for (const c of ["B1", "B2", "B5", "CM"]) p2.add(S("benign", c, "fast", seed));

// ---------- phần 3: xclass, mixed, burst với kL = 5 ----------
const p3 = part();
for (const seed of [1, 2]) for (const nA of [1, 4]) for (const c of ["B1", "B3a", "B3b", "B4", "B4q", "B5", "CM", "CM-E2"]) {
  p3.add(S("xclass", c, "fast", seed, { nA }));
}
for (const seed of [1, 2, 3, 4, 5]) for (const c of ["B1", "B5", "CM"]) p3.add(S("mixed", c, "fast", seed));
// Biến thể: t* = d − m − 5·L sớm hơn biên của B5 (m + Δ_cl + 2·L = 180 s), nên B5 nhận được các request burst.
for (const seed of [1, 2]) for (const c of ["B5", "CM"]) p3.add(S("burst", c, "capacity", seed, { kL: 5 }));

if (q4New !== q4) {
  const extra = [];
  for (const seed of [3, 4]) for (const w of ["reservice-time", "burst", "wload"]) extra.push(S(w, perMu(q4New), "capacity", seed));
  const out = resolve(here, "..", "..", "..", "results", "runs", "_specs", `campaign-v3-q4eval-M${q4New}.json`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(extra, null, 1));
  console.log(`${out}: ${extra.length} spec (chạy trên máy của phần 1, cùng số slot)`);
} else {
  for (const [name, p] of [["p1", p1], ["p2", p2], ["p3", p3]]) {
    writeFileSync(`${here}campaign-v3-${name}.json`, JSON.stringify(p.list, null, 1));
    console.log(`campaign-v3-${name}.json: ${p.list.length} spec`);
  }
}
