// Sinh spec của campaign v5 (review vòng 2): một file, chạy trọn trên MÁY ĐÃ CHẠY CAMPAIGN V4, cùng 3 slot, để các cấu hình
// mới so được với lượt v4 trong cùng ô.
//   node harness/specs/make-campaign-v5.mjs [--rerun-baselines] [--no-lambda]
// Gồm:
//   R1  CM-amt (chỉ amount mode) trên mọi ô có lệnh rút mà CM có trong v4, cùng seed với CM.
//   R2  CM-lambda (DBF với λ̂ = s + L, Corollary tight) trên reservice-time (kể cả 6 nạn nhân) và wload. --no-lambda: bỏ.
//   R3  ô có ràng buộc với B = 2 (XG_B qua spec.env): capacity n = 70 (N_max = 50), reservice-time và burst (2B + 1 kênh).
//   R4  xwithdraw (lệnh rút trong lúc lô có hàng lớp X đang bay và thất bại): CM (đã sửa) và CM-skipAll (worker của v4);
//       chạy lại các ô xclass của CM và CM-E2 trên mã đã sửa (chỉ các lượt có lô thất bại đổi hành vi).
//   --rerun-baselines: thêm CM và B5 vào các ô của R1 (khi không chạy được trên máy của v4).
// Thứ tự trong file là thứ tự chạy: ô mới trước, để biết sớm nếu kịch bản không chạy như dự kiến.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const tag = "v5";
const rerun = process.argv.includes("--rerun-baselines");
const lambda = !process.argv.includes("--no-lambda");
const S = (scenario, config, profile, seed, params = {}, env) => ({
  scenario, config: config === "B1" || config === "B3a" ? config : `ENGINE:${config}`, profile, seed,
  params: { accounts: 64, ...params }, ...(env ? { env } : {}), tag,
});
const B2 = { XG_B: "2" };
const each = (seeds, configs, f) => seeds.flatMap(seed => configs.map(c => f(c, seed)));

// Ô của R1 và seed của CM trong v4 (harness/specs/campaign-v4.json).
const r1Cells = [
  { w: "mixed", profile: "fast", params: {}, seeds: [1, 2, 3, 4, 5] },
  { w: "reservice-time", profile: "capacity", params: {}, seeds: [1, 2, 3, 4] },
  { w: "reservice-time", profile: "capacity", params: { victims: 6 }, seeds: [1, 2] },
  { w: "burst", profile: "capacity", params: {}, seeds: [1, 2, 3, 4] },
  { w: "wload", profile: "capacity", params: {}, seeds: [3, 4] },
];

const list = [
  // R4: kịch bản mới trước.
  ...each([1, 2, 3], ["CM", "CM-skipAll"], (c, s) => S("xwithdraw", c, "capacity", s, {}, B2)),
  // R3: B = 2.
  ...each([1, 2], ["CM", "CM-nocnt"], (c, s) => S("capacity", c, "capacity", s, { accounts: 80, n: 70 }, B2)),
  ...each([1, 2], ["CM", "CM-per"], (c, s) => S("reservice-time", c, "capacity", s, {}, B2)),
  ...each([1, 2], ["CM", "CM-per"], (c, s) => S("burst", c, "capacity", s, {}, B2)),
  // R1 (và CM, B5 nếu chạy lại).
  ...r1Cells.flatMap(({ w, profile, params, seeds }) =>
    each(seeds, rerun ? ["CM-amt", "CM", ...(w === "wload" ? [] : ["B5"])] : ["CM-amt"], (c, s) => S(w, c, profile, s, params))),
  // R2.
  ...(lambda ? [
    ...each([1, 2, 3, 4], ["CM-lambda"], (c, s) => S("reservice-time", c, "capacity", s)),
    ...each([1, 2], ["CM-lambda"], (c, s) => S("reservice-time", c, "capacity", s, { victims: 6 })),
    ...each([3, 4], ["CM-lambda"], (c, s) => S("wload", c, "capacity", s)),
  ] : []),
  // R4: xclass của họ CM trên mã đã sửa, cùng tham số với v4.
  ...[1, 4].flatMap(nA => each([1, 2], ["CM", "CM-E2"], (c, s) => S("xclass", c, "fast", s, { nA, xMode: "number", durationS: 480 }))),
];

const keys = new Set(list.map(s => JSON.stringify([s.scenario, s.config, s.profile, s.seed, s.params, s.env ?? {}])));
if (keys.size !== list.length) throw new Error("spec trùng");
const name = `campaign-v5${rerun ? "-rerun" : ""}${lambda ? "" : "-nolambda"}.json`;
writeFileSync(`${here}${name}`, JSON.stringify(list, null, 1) + "\n");
console.log(`${name}: ${list.length} spec`);
