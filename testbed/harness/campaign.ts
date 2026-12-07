// Chạy một campaign: danh sách spec trong một file JSON (mảng Spec), song song trên SLOTS slot cổng.
// Tiếp tục được: bỏ qua spec đã có lượt với STATUS "completed" trong results/runs/ và cùng khóa spec.
// Lượt aborted hoặc lỗi phân tích vẫn được giữ và spec đó được chạy lại.
// Cách gọi (trong testbed/):  node --import tsx harness/campaign.ts harness/specs/<campaign>.json [--slots 3] [--slot-base 0] [--only <regex>]
// --slot-base k: dùng slot k+1..k+slots (cổng 20000 + 100·slot), để hai campaign chạy song song không trùng cổng.
// Tiến độ ghi vào results/runs/_campaign-<tên>.jsonl.
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import type { Spec } from "./run.js";
import { specKey } from "./spec-key.js";

const TESTBED = fileURLToPath(new URL("../", import.meta.url));
const RUNS = resolve(TESTBED, "..", "results", "runs");
const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith("--"))!;
const slots = Number(args[args.indexOf("--slots") + 1] ?? 3) || 3;
const slotBase = args.includes("--slot-base") ? Number(args[args.indexOf("--slot-base") + 1]) || 0 : 0;
const only = args.includes("--only") ? new RegExp(args[args.indexOf("--only") + 1]) : undefined;
const selected = (JSON.parse(readFileSync(resolve(file), "utf8")) as Spec[]).filter(s => !only || only.test(`${s.scenario} ${s.config} ${s.profile} ${s.tag ?? ""}`));
const specs = [...new Map(selected.map(spec => [specKey(spec), spec])).values()];
const name = basename(file, ".json");
const progress = join(RUNS, `_campaign-${name}.jsonl`);

function done(): Set<string> {
  const out = new Set<string>();
  if (!existsSync(RUNS)) return out;
  // Lượt bị thay thế (results/runs/_superseded.json) không tính là đã xong.
  const supFile = existsSync(join(RUNS, "_superseded.json")) ? JSON.parse(readFileSync(join(RUNS, "_superseded.json"), "utf8")) : { runs: [] };
  const sup = new Set<string>([...supFile.runs, ...(supFile.groups ?? []).flatMap((g: { runs: string[] }) => g.runs)]);
  for (const d of readdirSync(RUNS)) {
    if (sup.has(d)) continue;
    const st = join(RUNS, d, "STATUS"), sp = join(RUNS, d, "spec.json");
    if (!existsSync(st) || !existsSync(sp)) continue;
    if (readFileSync(st, "utf8").trim() === "completed") out.add(specKey(JSON.parse(readFileSync(sp, "utf8"))));
  }
  return out;
}

const log = (e: Record<string, unknown>) => appendFileSync(progress, JSON.stringify({ ts: new Date().toISOString(), ...e }) + "\n");

async function runOnSlot(spec: Spec, slot: number, path: string) {
  return new Promise<string>(res => {
    const p = spawn(process.execPath, ["--import", "tsx", "harness/run.ts", path, "--slot", String(slot)], { cwd: TESTBED, windowsHide: true });
    let out = "";
    p.stdout.on("data", d => (out += d));
    p.stderr.on("data", d => (out += d));
    p.on("close", code => res(`${code}: ${out.trim().split("\n").at(-1)}`));
  });
}

async function main() {
  const finished = done();
  const queue = specs.filter(s => !finished.has(specKey(s)));
  log({ event: "start", file, total: specs.length, todo: queue.length, slots });
  console.log(`campaign ${name}: ${specs.length} spec, ${queue.length} cần chạy, ${slots} slot`);
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const tmp = join(RUNS, "_specs");
  mkdirSync(tmp, { recursive: true });
  let i = 0;
  const worker = async (slot: number) => {
    for (;;) {
      const s = queue[i++];
      if (!s) return;
      const path = join(tmp, `${name}-${slot}.json`);
      writeFileSync(path, JSON.stringify(s));
      log({ event: "run", slot, spec: s });
      const r = await runOnSlot(s, slot, path);
      log({ event: "done", slot, spec: s, result: r });
      console.log(`[slot ${slot}] ${s.scenario} ${s.config} ${s.profile} s${s.seed} -> ${r}`);
    }
  };
  await Promise.all(Array.from({ length: slots }, (_, k) => worker(slotBase + k + 1)));
  log({ event: "end" });
}

main().catch(e => { console.error(e); process.exit(1); });
