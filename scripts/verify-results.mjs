// Kiểm toàn vẹn bằng chứng. Theo mẫu
// 5d156ee3:scripts/verify-artifacts.mjs; đây là kiểm bảo toàn byte và nhất quán, không phải oracle độc lập.
//  - results/<run-id>/manifest.json: {"files": {"<đường dẫn tương đối>": "<sha256>"}}; mọi file trong thư mục (trừ
//    manifest.json) phải có trong manifest và khớp băm; nếu có obligations.jsonl và summary.json thì số dòng
//    obligations.jsonl = summary.json.nObligations. results/manual/ là chạy thủ công, không có manifest, bỏ qua.
//  - models/results/<run-id>/SHA256SUMS (do models/run.py ghi): mọi file liệt kê phải khớp băm. Thư mục có
//    ABORTED.txt được bỏ qua; thư mục chưa có SHA256SUMS (lượt đang chạy) chỉ được cảnh báo.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const failures = [];
const warnings = [];
let checkedRuns = 0, checkedFiles = 0;

function walk(dir) {
  return readdirSync(dir).flatMap(n => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

// ---- results/<run-id>/ ----
const results = resolve(root, 'results');
if (existsSync(results)) {
  for (const id of readdirSync(results)) {
    const dir = join(results, id);
    if (id === 'manual' || id === 'runs' || id === 'report' || !statSync(dir).isDirectory()) continue;
    const manifestFile = join(dir, 'manifest.json');
    if (!existsSync(manifestFile)) { failures.push(`results/${id}: thiếu manifest.json`); continue; }
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    const listed = new Set(Object.keys(manifest.files ?? {}));
    for (const [rel, hash] of Object.entries(manifest.files ?? {})) {
      const f = join(dir, rel);
      if (!existsSync(f)) failures.push(`results/${id}: thiếu ${rel}`);
      else if (sha(f) !== hash) failures.push(`results/${id}: ${rel} đã đổi`);
      else checkedFiles++;
    }
    for (const f of walk(dir)) {
      const rel = relative(dir, f).replace(/\\/g, '/');
      if (rel !== 'manifest.json' && !listed.has(rel)) failures.push(`results/${id}: ${rel} không có trong manifest`);
    }
    const obl = join(dir, 'obligations.jsonl'), sum = join(dir, 'summary.json');
    if (existsSync(obl) && existsSync(sum)) {
      const n = readFileSync(obl, 'utf8').split(/\r?\n/).filter(Boolean).length;
      const expected = JSON.parse(readFileSync(sum, 'utf8')).nObligations;
      if (n !== expected) failures.push(`results/${id}: obligations.jsonl có ${n} dòng, summary.json ghi ${expected}`);
    }
    checkedRuns++;
  }
}

// ---- results/runs/<run-id>/ (harness, 14/11/2026) ----
// Lượt có STATUS phải có SHA256SUMS do testbed/harness/run.ts ghi (hoặc harness/seal.ts với SEALED_LATE); mọi file liệt
// kê phải khớp băm, và mọi file của thư mục (trừ *.sqlite*, bị .gitignore bỏ qua) phải được liệt kê. Thư mục chưa có
// STATUS là lượt đang chạy: chỉ cảnh báo. Mục bắt đầu bằng "_" là nhật ký campaign.
const runsDir = resolve(root, 'results/runs');
if (existsSync(runsDir)) {
  for (const id of readdirSync(runsDir)) {
    const dir = join(runsDir, id);
    if (id.startsWith('_') || !statSync(dir).isDirectory()) continue;
    if (!existsSync(join(dir, 'STATUS'))) { warnings.push(`results/runs/${id}: chưa có STATUS (lượt đang chạy?)`); continue; }
    const sums = join(dir, 'SHA256SUMS');
    if (!existsSync(sums)) { failures.push(`results/runs/${id}: thiếu SHA256SUMS`); continue; }
    const listed = new Set();
    for (const line of readFileSync(sums, 'utf8').split(/\r?\n/).filter(Boolean)) {
      const i = line.indexOf('  ');
      const hash = line.slice(0, i), name = line.slice(i + 2);
      listed.add(name);
      const f = join(dir, name);
      if (!existsSync(f)) failures.push(`results/runs/${id}: thiếu ${name}`);
      else if (sha(f) !== hash) failures.push(`results/runs/${id}: ${name} đã đổi`);
      else checkedFiles++;
    }
    for (const f of walk(dir)) {
      const rel = relative(dir, f).replace(/\\/g, '/');
      if (rel !== 'SHA256SUMS' && !/\.sqlite(-shm|-wal)?$/.test(rel) && !listed.has(rel)) failures.push(`results/runs/${id}: ${rel} không có trong SHA256SUMS`);
    }
    checkedRuns++;
  }
}

// ---- models/results/<run-id>/ ----
const models = resolve(root, 'models/results');
if (existsSync(models)) {
  for (const id of readdirSync(models)) {
    const dir = join(models, id);
    if (!statSync(dir).isDirectory() || existsSync(join(dir, 'ABORTED.txt'))) continue;
    const sums = join(dir, 'SHA256SUMS');
    if (!existsSync(sums)) { warnings.push(`models/results/${id}: chưa có SHA256SUMS (lượt đang chạy?)`); continue; }
    for (const line of readFileSync(sums, 'utf8').split(/\r?\n/).filter(Boolean)) {
      const [hash, name] = line.split(/\s+/, 2);
      const f = join(dir, name);
      if (!existsSync(f)) failures.push(`models/results/${id}: thiếu ${name}`);
      else if (sha(f) !== hash) failures.push(`models/results/${id}: ${name} đã đổi`);
      else checkedFiles++;
    }
    checkedRuns++;
  }
}

for (const w of warnings) console.log(`[cảnh báo] ${w}`);
if (failures.length) {
  for (const f of failures) console.error(`[LỖI] ${f}`);
  process.exit(1);
}
console.log(`verify-results: ${checkedRuns} thư mục, ${checkedFiles} file khớp băm.`);
