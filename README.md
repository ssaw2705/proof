# Artifact: collectability of deferred charges in x402 batch settlement

This repository holds the artifact of the paper. It contains the TLA+ models and their TLC records, the merchant
engine and the testbed, the oracle and verdict program, the campaign specifications, the logs of the 264 reported
runs, and the reporter that rebuilds the campaign tables from those logs.

The part that concerns the problems reported privately to the SDK's maintainers is not included. It will be added
after a fix is available.

Most source comments and the model notes are in Vietnamese. Identifiers, file names and log fields are in English.

## Layout

| Path | Contents |
| --- | --- |
| `models/` | TLA+ models (`*.tla`), the run driver `run.py`, and one folder per TLC run in `models/results/` with the generated configuration, the copy of the model that was checked, the log, the counterexample trace if any, and `summary.json` (sizes, hashes of the model and of `tla2tools.jar`). `RESULTS.md` tabulates the runs. |
| `results/manual/` | Four hand-run records that the code, the tests or the models refer to: two TLC records for the commit-queue variants and two SDK observations. |
| `testbed/mechanisms/` | The engine: gate, commit test and claim worker. |
| `testbed/merchant/`, `facilitator/`, `proxy/`, `clients/`, `chain/`, `contracts/` | The testbed processes and the contracts. |
| `testbed/oracle/`, `testbed/harness/verdict.ts` | The oracle and the verdict program. |
| `testbed/harness/` | Workloads (`scenarios.ts`), run driver (`run.ts`), campaign runner and specifications (`specs/`). |
| `testbed/report/` | The reporter that builds the tables. |
| `testbed/test/`, `testbed/mutation/` | Unit tests and mutation tests of the engine. |
| `results/runs/<run>/` | One folder per reported run: the spec, a manifest (rule version, policy, engine hash, commit), all process logs, the oracle output, `verdict.json`, and `SHA256SUMS`. |
| `results/report/official-runs.json` | The 264 reported runs: cell, configuration, seed, chosen run folder, verdict, build hash. |
| `scripts/` | `official-runs.mjs` (selects the reported run of each spec), `verify-results.mjs` (checks every hash), the task runner and helpers. |

## Checking the records

Requires Node.js 24 and Python 3.
On Windows, clone with `git -c core.longpaths=true clone ...`: some run folders have paths longer than 260 characters.

```sh
node scripts/verify-results.mjs     # every file of every run and TLC record against its SHA256SUMS
node scripts/official-runs.mjs      # reselects the reported runs; rewrites results/report/official-runs.json
```

`official-runs.mjs` should reproduce the shipped `official-runs.json` unchanged: 264 specs, of which 250 are in
assumption, 8 out of assumption and 6 inconclusive.

## Building and testing the engine

```sh
npm run setup        # installs testbed dependencies (npm ci); vendored SDK packages are in testbed/vendor/
npm run typecheck
npm test             # unit tests
npm run report -- results/runs/<run>   # rebuilds the report of one run
```

Running new campaigns also needs Foundry (Anvil) and an RPC endpoint for Base Sepolia to fork from; see
`testbed/harness/run.ts` and `scripts/env.sh`.

## Rechecking the models

TLC is not bundled. Use `tla2tools.jar` v1.7.4 (TLC 2.19) and a JDK 21; `models/README.md` lists the hashes.

```sh
python models/run.py list
python models/run.py run R-DU
```

## Differences from the working repository

- The runs and specifications of the withheld part are removed: the workload itself from
  `testbed/harness/scenarios.ts` and the campaign generators, its entries from the campaign specifications, and its
  row from the reporter. `scripts/official-runs.mjs` reads withheld specs from an optional
  `results/runs/_withheld.json`, which this repository does not contain.
- The manifests of the runs list the uncommitted files present at run time; entries naming withheld runs or
  hand-run folders are removed.
- User names in file paths and one host name are replaced (`user`, `host-a`).
- `REDACTIONS.tsv` lists every record file changed by the two previous steps, with its original and its published
  SHA-256 hash. The `SHA256SUMS` of the affected folders hold the published hashes.
- The `gitHead` of each run names a commit of the working repository, which is not public. The engine hash
  (`mechanismsSha256`) identifies the build; the paper's appendix gives the hash of each build.
