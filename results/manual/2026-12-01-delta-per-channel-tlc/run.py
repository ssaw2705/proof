# Chạy TLC trên CQ5.tla: cổng chỉ ràng buộc (N), DBF trên phí đã ghi, Δ theo từng kênh, τ và D khác nhau giữa các kênh.
# Kỳ vọng của từng lượt ghi trong danh sách RUNS trước khi chạy. Dùng: python -X utf8 run.py [tên …]
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

H = os.path.dirname(os.path.abspath(__file__))
R = os.path.abspath(os.path.join(H, "..", "..", ".."))
J = os.path.join(R, "tools", "jdk", "jdk-21.0.12.1+1", "bin", "java.exe")
T = os.path.join(R, "tools", "tla", "tla2tools.jar")
LIMIT = 1500
BASE = dict(NChan=2, Dep=2, Lmax=1, M=1, B=1, Late=1, DA=7, DB=7, TauA=0, TauB=0, Delta=1, TwoStep=True, Hgap=2,
            Lchk=2, Bind=True, GateN=True, TauN=0)
REACH = "P2 Covered Counter J1D J2D WaitOK"


def r(name, expect, kind="reach", inv=REACH, **p):
    q = dict(BASE)
    if kind == "ind":
        q.update(TwoStep=False, Hgap=0, DA=6, DB=6)
        inv = "IndInv"
    q.update(p)
    return dict(name=name, expect=expect, kind=kind, inv=inv, p=q)


RUNS = [
    # (1) request hai bước, cổng chỉ ràng buộc (N), Δ theo từng kênh
    r("ts-d1", "hold"),
    r("ts-d0-L2", "hold", Delta=0, Lmax=2, Lchk=2, DA=8, DB=8),
    r("ts-d1-L2", "hold", Lmax=2, Lchk=3, DA=10, DB=10),
    r("ts-d2", "hold", Delta=2, Lchk=3, DA=10, DB=10, Hgap=3),
    r("ts-d1-B2", "hold", Dep=3, B=2),
    r("ts-d1-tau", "hold", TauA=1, TauB=0, TauN=1, DA=8, DB=8),
    r("ts-d1-D", "hold", DA=8, DB=7),
    r("ts-d1-tau-D", "hold", TauA=2, TauB=0, TauN=2, DA=10, DB=9),
    r("ts-d1-3ch", "hold", NChan=3, Hgap=1, DA=7, DB=7),
    r("ts-d1-3ch-N", "hold", NChan=3, Dep=1, Hgap=1, DA=7, DB=7),
    # (2) quy nạp, request một bước
    r("ind-d1", "hold", "ind"),
    r("ind-d2", "hold", "ind", Delta=2, Lchk=3, DA=7, DB=7),
    r("ind-d1-L2", "hold", "ind", Lmax=2, Lchk=3, DA=7, DB=7),
    r("ind-d1-tau", "hold", "ind", TauA=1, TauB=0, TauN=1, DA=7, DB=7),
    r("ind-d1-D", "hold", "ind", DA=7, DB=6),
    r("ind-d1-tau-D", "hold", "ind", TauA=0, TauB=2, TauN=2, DA=9, DB=8),
    r("ind-d1-3ch", "hold", "ind", NChan=3, DA=5, DB=5),
    r("ind-d1-B2-3ch", "hold", "ind", NChan=3, B=2, DA=5, DB=5),
    # (3) đối chứng âm
    r("neg-L", "violate", Dep=3, DA=4, DB=4, Lchk=1, Hgap=1),
    r("neg-ind-L", "violate", "ind", Lchk=1),
    r("neg-noBind", "violate", NChan=1, Dep=3, DA=8, DB=8, Lmax=2, Delta=0, Lchk=2, Hgap=0, Bind=False),
    r("neg-noN", "violate", NChan=3, Dep=1, DA=5, DB=5, Hgap=0, Delta=0, Lmax=2, Lchk=2, GateN=False),
    r("neg-tau", "violate", "ind", TauA=0, TauB=2, TauN=0, DA=7, DB=7),
    # neg-tau giữ trái kỳ vọng (khoảng dư của L = 1, Δ = 1); hai lượt dưới thêm sau khi thấy điều đó: cùng bộ tham số sát cận,
    # thiếu τ trong (N) thì vỡ, có τ thì giữ
    r("neg-tau2", "violate", "ind", Delta=0, Lchk=1, TauA=0, TauB=2, TauN=0, DA=4, DB=4),
    r("ind-d0-tau2", "hold", "ind", Delta=0, Lchk=1, TauA=0, TauB=2, TauN=2, DA=6, DB=6),
    r("neg-tau2-D6", "violate", "ind", NChan=3, Dep=1, Delta=0, Lchk=1, TauA=0, TauB=3, TauN=0, DA=6, DB=6),
    r("ind-d0-tau2-D6", "hold", "ind", NChan=3, Dep=1, Delta=0, Lchk=1, TauA=0, TauB=3, TauN=3, DA=6, DB=6),
    # (4) nhân chứng: trạng thái cần xét thật sự tới được
    r("wit-exposed", "violate", inv="NoExposedPaid"),
    r("wit-refused", "violate", inv="NoRefused"),
]


def go(x, out):
    p = x["p"]
    name = x["name"]
    W = os.path.join(tempfile.gettempdir(), "xg-cq5")
    os.makedirs(W, exist_ok=True)
    shutil.copyfile(os.path.join(H, "CQ5.tla"), os.path.join(W, "CQ5.tla"))
    cfg = f"SPECIFICATION {'IndSpec' if x['kind'] == 'ind' else 'Spec'}\nCONSTANTS\n"
    cfg += "".join(f"  {k} = {('TRUE' if v else 'FALSE') if isinstance(v, bool) else v}\n" for k, v in p.items())
    cfg += f"INVARIANTS {x['inv']}\n"
    for d in (W, H):
        open(os.path.join(d, name + ".cfg"), "w", newline="\n").write(cfg)
    log = os.path.join(W, name + ".log")
    meta = os.path.join(W, "meta_" + name)
    t0 = time.time()
    with open(log, "w", encoding="utf-8") as f:
        pr = subprocess.Popen([J, "-XX:+UseParallelGC", "-Xmx3g", "-cp", T, "tlc2.TLC", "-workers", "6", "-deadlock",
                               "-metadir", meta, "-config", name + ".cfg", "CQ5.tla"], cwd=W, stdout=f, stderr=f,
                              creationflags=0x00004000)          # ưu tiên thấp hơn bình thường
        timed = False
        try:
            pr.wait(timeout=LIMIT)
        except subprocess.TimeoutExpired:
            timed = True
            pr.kill()
            pr.wait()
    shutil.rmtree(meta, ignore_errors=True)
    o = open(log, encoding="utf-8", errors="replace").read()
    open(os.path.join(H, name + ".log"), "w", encoding="utf-8", newline="\n").write(o.replace("\r\n", "\n"))
    v = re.search(r"Invariant (\w+) is violated", o)
    st = re.findall(r"([\d,]+) distinct states found", o)
    init = re.findall(r"Finished computing initial states: ([\d,]+)", o)
    res = "violate" if v else ("hold" if "No error has been found" in o else ("timeout" if timed else "error"))
    row = dict(name=name, kind=x["kind"], expect=x["expect"], result=res, invariant=v.group(1) if v else None,
               distinct=st[-1] if st else None, initial=init[-1] if init else None, seconds=round(time.time() - t0),
               params={k: p[k] for k in p}, checked=x["inv"])
    out.append(row)
    json.dump(out, open(os.path.join(H, "summary.json"), "w", encoding="utf-8", newline="\n"), ensure_ascii=False, indent=1)
    print(f"{name:<14} kv {x['expect']:<8} -> {res:<8} {row['invariant'] or '':<10} {row['distinct'] or '?':>12} {row['seconds']:>5}s"
          f"{'' if res == x['expect'] else '   <<< KHÁC KỲ VỌNG'}", flush=True)
    if res == "error":
        print(o[-900:], flush=True)


want = sys.argv[1:]
old = []
sj = os.path.join(H, "summary.json")
if want and os.path.exists(sj):
    old = [x for x in json.load(open(sj, encoding="utf-8")) if x["name"] not in want]
out = old
for x in RUNS:
    if not want or x["name"] in want:
        go(x, out)
print("xong", len(out), flush=True)
