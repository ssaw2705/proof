import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Spec } from "../harness/run.js";

test("reporter chỉ dùng một lượt đủ điều kiện cho mỗi spec đã khai báo", t => {
  const dir = mkdtempSync(join(tmpdir(), "x402guard-report-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file: string, data: object) => writeFileSync(file, JSON.stringify(data));
  const base: Spec = { scenario: "benign", config: "ENGINE:CM", profile: "fast", seed: 1, tag: "v3", params: { k: 2, tail: 10 } };
  const campaign = join(dir, "campaign.json");
  write(campaign, [base, { ...base, seed: 102 }, { ...base, seed: 103 }]);

  function run(id: string, spec: Spec, classification: string, hostPause: number | null = null) {
    const path = join(dir, id);
    mkdirSync(path);
    write(join(path, "spec.json"), spec);
    writeFileSync(join(path, "STATUS"), "completed\n");
    if (hostPause !== null) write(join(path, "host-pauses.json"), { pauses: [{ ms: hostPause }] });
    write(join(path, "manifest.json"), { ruleVersion: "v3", codeSha256: "test-code-sha" });
    write(join(path, "verdict.json"), { classification, claims: { gasUsed: "0", missingReceipts: 1 },
      assumptions: { g4Definition: "L_eff", lEffMaxMs: 1200 } });
  }

  run("001-inconclusive", base, "inconclusive");
  run("002-paused", base, "in-assumption", 5000);
  run("003-selected", { ...base, params: { tail: 10, k: 2 } }, "out-of-assumption");
  run("004-duplicate", base, "in-assumption");
  run("005-off-list", { ...base, seed: 2 }, "in-assumption");
  run("006-calibration", { ...base, seed: 102 }, "in-assumption");
  run("007-evaluation", { ...base, seed: 103 }, "in-assumption");

  const report = execFileSync(process.execPath, ["--import", "tsx", "report/index.ts", "--runs", dir, "--campaign", campaign, "--tag", "v3"], {
    cwd: fileURLToPath(new URL("../", import.meta.url)), encoding: "utf8",
  });
  for (const id of ["003-selected", "006-calibration", "007-evaluation"]) assert.ok(report.includes(id));
  for (const id of ["001-inconclusive", "002-paused", "004-duplicate", "005-off-list"]) assert.ok(!report.includes(id));
  assert.match(report, /benign \(hiệu chỉnh Q4\).*\n[\s\S]*006-calibration/);
  assert.match(report, /v3 \/ test-code-sha/);
  assert.match(report, /— \(thiếu 1 receipt\)/);
  assert.match(report, /L_eff 1\.2/);
});
