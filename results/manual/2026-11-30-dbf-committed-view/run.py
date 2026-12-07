# Bản sao ClaimQueueCommit.tla với DBF chỉ thấy phí đã ghi của kênh khác (09 mục 1.3, khóa theo Q), giữ chỗ chỉ tính vào (N).
import os
import re
import shutil
import subprocess
import tempfile

R = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", ".."))
H = os.path.join(tempfile.gettempdir(), "xg-dbf-committed-view")
os.makedirs(H, exist_ok=True)
s = open(os.path.join(R, "models", "ClaimQueueCommit.tla"), encoding="utf-8").read()
s = s.replace("MODULE ClaimQueueCommit", "MODULE CQC")
a = s.index("KeyA(c) == IF WVis(c)")
b = s.index("AccK(c, b) == b <= bal[c]")
new = """KeyA(c) == IF WVis(c) /\\ UnsafeA(c) THEN rem[c] ELSE Inf
\\* committed view of another channel (09 section 1.3): keys and queue membership use ch
CU(c) == ch[c] > tc[c]
CUnsafe(c) == /\\ ch[c] > Max(tc[c], fl[c]) /\\ w[c] > 0 /\\ ch[c] > bal[c] - w[c]
CKey(c) == IF WVis(c) /\\ CUnsafe(c) THEN rem[c] ELSE Inf
CBefore(x, y) == CKey(x) < CKey(y) \\/ (CKey(x) = CKey(y) /\\ x < y)
AheadAtC(k, c) == {x \\in Chan \\ {c} : CU(x) /\\ (CKey(x) < k \\/ (CKey(x) = k /\\ x < c))} \\cup {c}
AheadC(y, c) == {x \\in Chan \\ {c} : CU(x) /\\ CBefore(x, y)} \\cup {y, c}
BeforeAtC(k, x, y) == k < CKey(y) \\/ (k = CKey(y) /\\ x < y)
PerOK(c) == Lchk * (Busy + CeilDiv(Cardinality(AheadAtC(rem[c], c)), B)) + M < rem[c]
DbfOK(c) ==
    /\\ PerOK(c)
    /\\ \\A y \\in Chan \\ {c} :
         (CKey(y) < Inf /\\ CU(y) /\\ BeforeAtC(rem[c], c, y)) =>
            Lchk * (Busy + CeilDiv(Cardinality(AheadC(y, c)), B)) + M < rem[y]
"""
s = s[:a] + new + s[b:]
open(os.path.join(H, "CQC.tla"), "w", encoding="utf-8", newline="\n").write(s)
J = R + r"\tools\jdk\jdk-21.0.12.1+1\bin\java.exe"
T = R + r"\tools\tla\tla2tools.jar"


def go(name, expect, limit=400, **p):
    base = dict(NChan=2, Dep=2, D=7, Lmax=1, M=1, B=1, Late=1, Delta=0, TwoStep=True, Hgap=0, Lchk=1, Bind=True)
    base.update(p)
    cfg = "SPECIFICATION Spec\nCONSTANTS\n" + "".join(f"  {k} = {('TRUE' if v else 'FALSE') if isinstance(v, bool) else v}\n" for k, v in base.items()) + "INVARIANTS P2 Covered Counter J1D J2D\n"
    open(os.path.join(H, name + ".cfg"), "w").write(cfg)
    meta = os.path.join(H, "meta_" + name)
    log = os.path.join(H, name + ".log")
    with open(log, "w", encoding="utf-8") as out:
        pr = subprocess.Popen([J, "-XX:+UseParallelGC", "-Xmx2g", "-cp", T, "tlc2.TLC", "-workers", "6", "-deadlock", "-metadir", meta, "-config", name + ".cfg", "CQC.tla"], cwd=H, stdout=out, stderr=out)
        timed = False
        try:
            pr.wait(timeout=limit)
        except subprocess.TimeoutExpired:
            timed = True
            pr.kill()
            pr.wait()
    shutil.rmtree(meta, ignore_errors=True)
    o = open(log, encoding="utf-8", errors="replace").read()
    v = re.search(r"Invariant (\w+) is violated", o)
    st = re.findall(r"([\d,]+) distinct states found", o)
    res = "violate " + v.group(1) if v else ("hold" if "No error has been found" in o else ("timeout" if timed else "error"))
    print(f"{name:<16} kv {expect:<8} -> {res:<16} {st[-1] if st else '?':>12}  {p}", flush=True)
    if res == "error":
        print(o[-700:])


go("full", "hold", Delta=1, Lchk=2, Hgap=2)
go("full-B2", "hold", Dep=3, B=2, Delta=1, Lchk=2, Hgap=2)
go("full-L2", "hold", D=10, Lmax=2, Delta=1, Lchk=3, Hgap=2)
go("full-L2-B2", "hold", D=10, Lmax=2, B=2, Delta=1, Lchk=3, Hgap=2)
go("full-d2", "hold", D=10, Delta=2, Lchk=3, Hgap=3)
go("full-3ch", "hold", NChan=3, Delta=1, Lchk=2, Hgap=1)
go("noBind", "violate", NChan=1, Dep=3, D=8, Lmax=2, Lchk=2, Bind=False)
go("noDelta", "violate", Dep=3, D=4, Delta=1, Hgap=1, Lchk=1)
