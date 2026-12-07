// Root task runner for the testbed. Taken from 5d156ee3:scripts/run.mjs; only the task names and the
// test/report entry points changed (testbed layout).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const testbed = resolve(root, 'testbed');
const [task = 'check', ...args] = process.argv.slice(2);
function run(argv, cwd = testbed) {
  const result = spawnSync(process.execPath, argv, { cwd, env: process.env, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const typecheck = () => run(['node_modules/typescript/bin/tsc', '--noEmit']);
const test = () => run(['--import', 'tsx', '--test', 'test/*.test.ts']);
switch (task) {
  case 'typecheck': typecheck(); break;
  case 'test': test(); break;
  case 'check': {
    typecheck(); test();
    // results/ verification
    const verify = resolve(root, 'scripts/verify-results.mjs');
    if (existsSync(verify)) run([verify], root);
    break;
  }
  case 'experiment': run(['--import', 'tsx', 'harness/run.ts', ...args]); break;
  case 'report': {
    if (!args.length) throw new Error('Usage: npm run report -- results/<run-id> [--out <dir>]');
    // Resolve CLI paths from the caller, then execute with testbed dependencies.
    run(['--import', 'tsx', 'report/index.ts', ...args.map(a => a === '--out' ? a : resolve(a))]); break;
  }
  default: throw new Error(`Unknown task: ${task}`);
}
