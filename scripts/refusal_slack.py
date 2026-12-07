"""Classify the withdrawal-time refusals of rule T in the campaign runs of CM.

For each gate refusal the engine logs now (t), lhs and d of the row u that
failed (dbf1) or (dbf2).  By Proposition slack (Appendix app:slack), accepting
would violate P2 in some continuation that satisfies the hypotheses of
Theorem 1 when lhs - d >= sigma_t + one time unit, where
    sigma_t = Delta             if no claim is in flight at t,
    sigma_t = (t - s) + Delta   if the claim in flight, marked at s, carries no
                                row of (Tr_t(kappa(u)) u {u}) minus {c},
    sigma_t = (t - s) + Delta + L'  if it carries a row of Tr_t(kappa(u))
                                minus {c} but none of u (u != c).
A row belongs to Tr_t(kappa(u)) only if a withdrawal of its channel has been
seen by t with a key below that of u; we count every such row as exposed.
A claim in flight that carries the row of u != c is left unclassified: u may
then leave the queue at its landing, and the test may be conservative by more.  The time unit of the engine clock
is one millisecond.  Commit refusals carry no lhs and are only counted.

Only published runs (official-runs.json, publish = ok) labeled in-assumption
are used; withheld runs are not counted.

Column lambda_ok counts gate refusals during a landing that the test with
lambda_t (s + L for a claim in flight, marked at s) would have accepted in the
same state; later decisions would differ, so this is no rerun.

Usage: python -I scripts/refusal_slack.py results/runs
"""
import glob
import json
import os
import sys

UNIT = 0.001
KEYS = ("gate", "necessary", "band_idle", "band_busy", "unclassified", "commit", "lambda_ok")


def load(path):
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                try:
                    yield json.loads(line)
                except ValueError:
                    pass


def main(root):
    with open(os.path.join(root, "..", "report", "official-runs.json"), encoding="utf-8") as f:
        published = {r["run"] for r in json.load(f) if r.get("publish") == "ok"}
    runs = sorted(d for d in glob.glob(os.path.join(root, "*_ENGINE-CM_*"))
                  if "_v4_p" in d and os.path.basename(d) in published)
    tot = dict.fromkeys(KEYS, 0)
    per_wl = {}
    for run in runs:
        wl = os.path.basename(run).split("_")[1]
        with open(os.path.join(run, "verdict.json"), encoding="utf-8") as f:
            cls = json.load(f).get("classification")
        if (cls.get("label") if isinstance(cls, dict) else cls) != "in-assumption":
            continue  # the proposition extends prefixes that satisfy the hypotheses
        ev = []
        for f in glob.glob(os.path.join(run, "engine-*.jsonl")):
            ev.extend(load(f))
        params = next((e for e in ev if e.get("event") == "engine-start"), None)
        if params is None:
            continue
        delta = float(params["policy"]["queue"].get("delta", 0))
        L = float(params["policy"]["queue"]["L"])
        marks = {e["claimId"]: (e["sMarkMs"] / 1000, [r["id"] for r in e.get("rows", [])])
                 for e in ev if e.get("event") == "claim-mark"}
        obs = {e["claimId"]: e["oMs"] / 1000 for e in ev
               if e.get("event") == "claim-observed"}
        seen = {}
        for e in ev:
            if e.get("event") == "withdraw-seen":
                cid = e["channelId"]
                seen.setdefault(cid, []).append((e["seenAtMs"] / 1000, float(e["d"])))
        w = per_wl.setdefault(wl, dict(dict.fromkeys(KEYS, 0), runs=0))
        w["runs"] += 1

        def add(k):
            w[k] += 1
            tot[k] += 1

        for e in ev:
            if e.get("event") == "voucher-commit-refused" and e.get("reason") == "withdrawal-time":
                add("commit")
            if not (e.get("event") == "gate" and e.get("ok") is False
                    and e.get("reason") == "withdrawal-time"):
                continue
            add("gate")
            t = float(e["now"])
            c = e["channelId"]
            excess = float(e["detail"]["lhs"]) - float(e["detail"]["d"])
            inflight = [(s, rows) for cid, (s, rows) in marks.items()
                        if s <= t and obs.get(cid, float("inf")) > t]
            if not inflight:
                add("necessary" if excess >= delta + UNIT else "band_idle")
                continue
            s, rows = min(inflight)
            # Test with lambda_t = s + L in place of t + L' for the claim in flight:
            # its left side is smaller by (t - s) + Delta.  Counted at the same state only.
            if excess - ((t - s) + delta) < 0:
                add("lambda_ok")
            u, du = e["detail"]["y"], float(e["detail"]["d"])
            if u != c and u in rows:
                add("unclassified")
                continue

            def ahead(r):
                ds = [d for (sa, d) in seen.get(r, []) if sa <= t]
                return bool(ds) and (ds[-1] < du or (ds[-1] == du and r < u))

            extra = L + delta if any(r != c and ahead(r) for r in rows) else 0.0
            add("necessary" if excess >= (t - s) + delta + extra + UNIT else "band_busy")
    print("workload        runs  gate  necessary  band_idle  band_busy  unclassified  commit  lambda_ok")
    for wl, w in sorted(per_wl.items()):
        print(f"{wl:15s} {w['runs']:4d} {w['gate']:5d} {w['necessary']:10d} "
              f"{w['band_idle']:10d} {w['band_busy']:10d} {w['unclassified']:13d} {w['commit']:7d} {w['lambda_ok']:10d}")
    print("total", tot)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "results/runs")
