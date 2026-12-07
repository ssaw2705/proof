// Chạy mutation testing trên bản sao của testbed: node mutation/run.mjs [--check] [--only id,id] [--out dir]
// Bản sao ở x402guard/.mutwork/testbed (node_modules là junction tới bản gốc), nên mã trong repo không bị đụng tới.
// Mỗi đột biến: áp phép thay (mỗi chuỗi phải khớp đúng một lần), chạy toàn bộ test, ghi killed/survived, khôi phục.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { MUTATIONS } from "./mutations.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, "..");
const ROOT = resolve(SRC, "..");
const args = process.argv.slice(2);
const flag = n => args.includes(n);
const opt = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const only = opt("--only")?.split(",");
const list = only ? MUTATIONS.filter(x => only.includes(x.id)) : MUTATIONS;
const TIMEOUT = Number(opt("--timeout") ?? 600) * 1000;

const count = (s, f) => { let n = 0, i = 0; while ((i = s.indexOf(f, i)) >= 0) { n++; i += f.length; } return n; };
const norm = s => s.replace(/\r\n/g, "\n");

// Kiểm tra trước: mọi chuỗi find khớp đúng một lần trong mã gốc.
let bad = 0;
const ids = new Set();
for (const mu of list) {
  if (ids.has(mu.id)) { console.log(`DUP ${mu.id}`); bad++; }
  ids.add(mu.id);
  for (const e of mu.edits) {
    const n = count(norm(readFileSync(join(SRC, e.file), "utf8")), e.find);
    if (n !== 1) { console.log(`MISMATCH ${mu.id}: ${e.file} khớp ${n} lần: ${JSON.stringify(e.find.slice(0, 80))}`); bad++; }
  }
}
console.log(`${list.length} đột biến, ${bad} lỗi khớp`);
if (bad || flag("--check")) process.exit(bad ? 1 : 0);

// Dựng bản sao.
const WORK = join(ROOT, ".mutwork", "testbed");
rmSync(join(ROOT, ".mutwork"), { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
cpSync(SRC, WORK, { recursive: true, filter: p => !/[\\/](node_modules|mutation|\.mutwork)([\\/]|$)/.test(p.slice(SRC.length)) });
symlinkSync(join(SRC, "node_modules"), join(WORK, "node_modules"), "junction");
const LOG = join(tmpdir(), `x402mut-${process.pid}`);
mkdirSync(LOG, { recursive: true });

const runTests = () => {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ["--import", "tsx", "--test", "--test-reporter=tap", ...testFiles], {
    cwd: WORK, env: { ...process.env, LOG_DIR: LOG }, encoding: "utf8", timeout: TIMEOUT, maxBuffer: 256 << 20,
  });
  const out = (r.stdout ?? "") + (r.stderr ?? "");
  const num = k => Number(out.match(new RegExp(`^# ${k} (\\d+)`, "m"))?.[1] ?? NaN);
  const failedNames = [...out.matchAll(/^\s*not ok \d+ - (.+)$/gm)].map(m => m[1].trim());
  return { code: r.status, signal: r.signal, timedOut: r.error?.code === "ETIMEDOUT", tests: num("tests"), pass: num("pass"),
    fail: num("fail"), ms: Date.now() - t0, failedNames, out };
};
import { readdirSync } from "node:fs";
const testFiles = readdirSync(join(WORK, "test")).filter(f => f.endsWith(".test.ts")).sort().map(f => `test/${f}`);

const outDir = resolve(opt("--out") ?? join(ROOT, "results", "manual", "2026-12-07-mutation-v5"));
mkdirSync(outDir, { recursive: true });
const sha = f => createHash("sha256").update(readFileSync(join(SRC, f))).digest("hex");

console.log(`baseline: ${testFiles.length} file test`);
const base = runTests();
console.log(`baseline: tests ${base.tests} pass ${base.pass} fail ${base.fail} (${(base.ms / 1000).toFixed(0)} s)`);
if (base.code !== 0 || base.fail !== 0) {
  writeFileSync(join(outDir, "baseline.log"), base.out);
  console.log("baseline không qua, dừng"); process.exit(2);
}

const results = [];
for (const mu of list) {
  const orig = new Map();
  for (const e of mu.edits) {
    const p = join(WORK, e.file);
    if (!orig.has(p)) orig.set(p, readFileSync(p, "utf8"));
    const s = norm(readFileSync(p, "utf8"));
    if (count(s, e.find) !== 1) throw new Error(`${mu.id}: lệch khi áp`);
    writeFileSync(p, s.replace(e.find, () => e.replace));
  }
  const r = runTests();
  for (const [p, s] of orig) writeFileSync(p, s);
  const killed = r.code !== 0 || r.fail > 0 || r.timedOut;
  results.push({ id: mu.id, rule: mu.rule, what: mu.what, files: [...new Set(mu.edits.map(e => e.file))], killed,
    timedOut: r.timedOut, tests: r.tests, fail: r.fail, seconds: Math.round(r.ms / 1000), failed: r.failedNames.slice(0, 12) });
  console.log(`${killed ? "KILLED  " : "SURVIVED"} ${mu.id.padEnd(20)} fail ${r.fail} (${(r.ms / 1000).toFixed(0)} s)`);
  if (!killed) writeFileSync(join(outDir, `survived-${mu.id}.log`), r.out);
}

const files = [...new Set(MUTATIONS.flatMap(x => x.edits.map(e => e.file)))].sort();
const summary = { date: new Date().toISOString(), node: process.version, baseline: { tests: base.tests, pass: base.pass, seconds: Math.round(base.ms / 1000) },
  mutations: results.length, killed: results.filter(r => r.killed).length, survived: results.filter(r => !r.killed).map(r => r.id),
  sourceSha256: Object.fromEntries(files.map(f => [f, sha(f)])), results };
writeFileSync(join(outDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
console.log(`killed ${summary.killed}/${summary.mutations}; survived: ${summary.survived.join(", ") || "không"}`);
rmSync(LOG, { recursive: true, force: true });
