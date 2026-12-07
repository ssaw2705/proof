// Niêm phong muộn các lượt trong results/runs/ đã có STATUS mà chưa có SHA256SUMS (lượt chạy trước khi harness/run.ts
// tự niêm phong). Ghi kèm SEALED_LATE để phân biệt. Cách gọi (trong testbed/): node --import tsx harness/seal.ts
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { seal } from "./run.js";

const RUNS = resolve(fileURLToPath(new URL("../", import.meta.url)), "..", "results", "runs");
let n = 0;
for (const d of readdirSync(RUNS)) {
  const dir = join(RUNS, d);
  if (d.startsWith("_") || !existsSync(join(dir, "STATUS")) || existsSync(join(dir, "SHA256SUMS"))) continue;
  seal(dir, true);
  n++;
}
console.log(`seal: ${n} lượt niêm phong muộn`);
