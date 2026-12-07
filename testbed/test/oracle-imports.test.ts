// Oracle phải độc lập với hệ được thử (08 mục 2; 08_sdk_and_environment.md): không file nào trong oracle/, kể cả qua
// import tương đối bắc cầu, được import mechanisms/, @x402/evm/batch-settlement/server hay .../facilitator.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FORBIDDEN = [/(^|\/)mechanisms\//, /^@x402\/evm\/batch-settlement\/server/, /^@x402\/evm\/batch-settlement\/facilitator/];

function specifiers(file: string): string[] {
  const src = readFileSync(file, "utf8");
  return [...src.matchAll(/(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)].map(m => m[1] ?? m[2]);
}

function resolveLocal(from: string, spec: string): string | undefined {
  const base = resolve(dirname(from), spec);
  for (const cand of [base, base.replace(/\.js$/, ".ts"), `${base}.ts`, join(base, "index.ts")]) if (existsSync(cand) && cand.endsWith(".ts")) return cand;
  return undefined;
}

test("oracle/ không import cơ chế hay mã server/facilitator của SDK, kể cả bắc cầu", () => {
  const dir = join(ROOT, "oracle");
  const queue = readdirSync(dir).filter(f => f.endsWith(".ts")).map(f => join(dir, f));
  assert.ok(queue.length > 0, "oracle/ rỗng");
  const seen = new Set<string>();
  const violations: string[] = [];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of specifiers(file)) {
      const rel = spec.startsWith(".") ? resolve(dirname(file), spec).slice(ROOT.length + 1).replace(/\\/g, "/") : spec;
      if (FORBIDDEN.some(r => r.test(rel))) violations.push(`${file.slice(ROOT.length + 1)} → ${spec}`);
      if (spec.startsWith(".")) {
        const next = resolveLocal(file, spec);
        if (next) queue.push(next);
      }
    }
  }
  assert.deepEqual(violations, []);
});
