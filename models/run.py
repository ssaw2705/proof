"""Run the WP2 model-checking campaign for BatchSettlement.tla with TLC.

Usage (from the repository root or from models/):
    python models/run.py list
    python models/run.py run <name> [<name> ...]     # or: run all
    python models/run.py summary

Each run writes an immutable folder models/results/<UTC timestamp>_<name>/ with the generated
TLC config, the full TLC log, a compact counterexample (if any), summary.json and SHA256SUMS.
Nothing is overwritten. The tools are local copies under tools/ (ignored by Git).
"""
import datetime as dt
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
JAVA = os.path.join(ROOT, "tools", "jdk", "jdk-21.0.12.1+1", "bin", "java.exe")
TLA_JAR = os.path.join(ROOT, "tools", "tla", "tla2tools.jar")
SPEC = "BatchSettlement.tla"
RESULTS = os.path.join(HERE, "results")

# MAIN_V1: rule set v1 (02 section 5.4 as written before 29/10/2026) that the model can express
# (E3 isolation). MAIN: the same set with the WP2 refinements: the demand-bound time mode
# (SR4dbf replaces SR4a), EDF on the unsafe part (EDFu), and XLOW (class-X rows get no deadline
# priority and never share a transaction with an urgent PA != 0 row; added after run XC-DU-E3).
# BIND (30/11/2026): K and T hold at the commit of a two-step request, as rule (T) of 09 section 2 says
# ("the check and the queue update are one atomic step"). It only matters for families with CONCURRENT.
MAIN_V1 = ["SR2", "SR3", "SR4a", "SR4b", "SR5", "SR6", "SR8", "SR10", "SR12", "SR16", "SR17", "EDF"]
MAIN = ["SR2", "SR3", "SR4dbf", "SR4b", "SR5", "SR6", "SR8", "SR10", "SR12", "SR16", "SR17",
        "EDF", "EDFu", "XLOW", "BIND"]

BASE = dict(NChan=2, XtxSet=[], XctxSet=[], Dep=2, Dep1=None, D=4, Lmax=1, TauObs=0, M=1, B=1,
            Hmax=8, Rmax=2, Rmax1=None, Wmax=1, Cap=1, GammaX=1, Kq=1, Rho=2, XReserve=0, ModeX="CAP",
            EnvFailFrom=0, EnvFailTo=0, LateLand=0)

# Families: shared parameters, behaviours and invariants.
FAMILIES = {
    "R": dict(doc="Rút tiền, thời gian, năng lực claim (lớp F/R)",
              params=dict(NChan=3, Hmax=9, Wmax=2),
              features=["WITHDRAW"],
              invariants=["P3_Collect", "P2_Deadline", "NoStuck"]),
    "R1": dict(doc="Chỉ chế độ lượng (B-SR3, rho = 1): nhiều kênh cùng chờ claim",
               params=dict(NChan=3, D=5, Rho=1, Hmax=9, Wmax=1),
               features=["WITHDRAW"],
               invariants=["P3_Collect", "P2_Deadline", "NoStuck"]),
    "R6": dict(doc="Chế độ thời gian với năng lực rộng hơn (D = 6, N_max = 4): hai kênh cùng chờ claim",
               params=dict(NChan=3, D=6, Hmax=10, Wmax=1),
               features=["WITHDRAW"],
               invariants=["P3_Collect", "P2_Deadline", "NoStuck"]),
    "RSA": dict(doc="Phục vụ lại nhiều lần ở chế độ lượng: kênh 1 ký quỹ 5, ba kênh cùng hạn",
                params=dict(NChan=3, Dep=1, Dep1=5, Rmax=1, Rmax1=4, D=5, Rho=1, Hmax=7, Wmax=1),
                features=["WITHDRAW"],
                invariants=["P3_Collect", "P2_Deadline", "NoStuck"]),
    "RST": dict(doc="Phục vụ lại nhiều lần ở chế độ thời gian: kênh 1 ký quỹ 6, ba kênh cùng hạn",
                params=dict(NChan=3, Dep=1, Dep1=6, Rmax=1, Rmax1=6, D=8, Hmax=9, Wmax=1),
                features=["WITHDRAW"],
                invariants=["P3_Collect", "P2_Deadline", "NoStuck"]),
    "S": dict(doc="Lỗi kho và server: nạp chưa xác nhận, crash, lùi kho, refund, request đồng thời (lớp S)",
              params=dict(NChan=2, Hmax=6, Wmax=1),
              features=["DEPOSIT_PENDING", "CRASH", "ROLLBACK", "REFUND", "CONCURRENT", "WITHDRAW"],
              invariants=["P3_Collect", "P2_Deadline", "NoStuck"]),
    "X": dict(doc="Lớp X_ctx (kênh 1) dùng chung pipeline với lớp F (kênh 2)",
              params=dict(NChan=2, XctxSet=[1], D=6, B=2, Hmax=8, XReserve=1),
              features=["WITHDRAW"],
              invariants=["P3_Collect", "P2_Deadline", "NoStuck", "P4_XExposure", "FailBound"]),
    "XC": dict(doc="Hai kênh lớp X_ctx (1, 2) cùng một kênh lớp F (3), request đồng thời; Gamma_X = 1 ràng buộc",
               params=dict(NChan=3, XctxSet=[1, 2], D=6, B=2, Hmax=8, XReserve=2, Cap=1, GammaX=1),
               features=["WITHDRAW", "CONCURRENT"],
               invariants=["P3_Collect", "P2_Deadline", "NoStuck", "P4_XExposure", "FailBound"]),
    "XT": dict(doc="Lớp X_tx (kênh 1, thu hồi chữ ký bằng một giao dịch) cùng lớp F (kênh 2)",
               params=dict(NChan=2, XtxSet=[1], D=6, B=2, Hmax=8, XReserve=1),
               features=["WITHDRAW", "REVOKE"],
               invariants=["P3_Collect", "P2_Deadline", "NoStuck", "P4_XExposure", "FailBound"]),
    "G4": dict(doc="Kiểm giả định G4: worker ngừng từ t = 2 tới t = 5",
               params=dict(NChan=2, Hmax=9, Wmax=1, EnvFailFrom=2, EnvFailTo=5),
               features=["WITHDRAW", "ENVFAIL"],
               invariants=["P3_Collect", "P2_Deadline", "NoStuck"]),
    # G4L (14/11/2026, SC-04): G4 broken by LATE LANDING of a submitted claim (not by a worker stall as in
    # G4). A row submitted with s + Lmax <= d - m keeps its full target and may land after finalizeWithdraw.
    "G4L": dict(doc="Kiểm G4 bị phá theo kiểu landing trễ: giao dịch đã gửi có thể vào khối trễ tới 2 tick sau L_max",
                params=dict(NChan=2, Hmax=9, Wmax=1, LateLand=2),
                features=["WITHDRAW", "LATELAND"],
                invariants=["P3_Collect", "P2_Deadline", "NoStuck"]),
    "TAU": dict(doc="Thăm dò: server thấy lệnh rút trễ một tick (tau_obs = 1)",
                params=dict(NChan=3, D=5, TauObs=1, Hmax=9, Wmax=1),
                features=["WITHDRAW"],
                invariants=["P3_Collect", "P2_Deadline", "NoStuck"]),
    "TAUS": dict(doc="Thăm dò: tau_obs = 1 cùng phục vụ lại nhiều lần, năng lực sát (N_max = 2 < 3 kênh)",
                 params=dict(NChan=3, Dep=1, Dep1=5, Rmax=1, Rmax1=4, D=5, TauObs=1, Rho=1, Hmax=8, Wmax=1),
                 features=["WITHDRAW"],
                 invariants=["P3_Collect", "P2_Deadline", "NoStuck"]),
    # TS (30/11/2026): two-step requests with L_max = 2. Every earlier run with CONCURRENT has L_max = 1,
    # where the one-tick slack of the strict "<" in DBF hides a batch submitted between Begin and Commit.
    "TS": dict(doc="Request hai bước (kiểm, rồi ghi), worker được gửi xen giữa; L_max = 2 (30/11/2026)",
               params=dict(NChan=1, Dep=3, Rmax=3, D=8, Lmax=2, Hmax=12, Wmax=1),
               features=["WITHDRAW", "CONCURRENT"],
               invariants=["P3_Collect", "P2_Deadline", "NoStuck"]),
    # XL2 / XLT (30/11/2026): PH-08 with L_max = 2, one-step and two-step requests (see XC-DU-E3-noXLOW).
    "XL2": dict(doc="Lớp X_ctx (kênh 1) dùng chung pipeline với lớp F (kênh 2), L_max = 2 (30/11/2026)",
                params=dict(NChan=2, XctxSet=[1], D=10, Lmax=2, B=2, Hmax=13, XReserve=1),
                features=["WITHDRAW"],
                invariants=["P3_Collect", "P2_Deadline", "NoStuck", "P4_XExposure", "FailBound"]),
    "XLT": dict(doc="Như XL2 với request hai bước (30/11/2026)",
                params=dict(NChan=2, XctxSet=[1], D=10, Lmax=2, B=2, Hmax=13, XReserve=1),
                features=["WITHDRAW", "CONCURRENT"],
                invariants=["P3_Collect", "P2_Deadline", "NoStuck", "P4_XExposure", "FailBound"]),
    # Larger sizes (docs/reports/2026-10-29_plan_to_draft.md section 6): every rule on, expectation
    # "hold"; parameters not listed per run follow BASE. Budget per run: 30 min and -Xmx4g
    # (set TLC_TIMEOUT_MIN=30); a run over budget is recorded as such, nothing is inferred.
    "SZ": dict(doc="Kích thước lớn hơn: mọi rule bật; không thay chứng minh",
               params=dict(),
               features=["WITHDRAW"],
               invariants=["P3_Collect", "P2_Deadline", "NoStuck"]),
}


def run_def(name, family, rules, expect, purpose, maps, invariants=None, params=None):
    return dict(name=name, family=family, rules=sorted(rules), expect=expect, purpose=purpose,
                maps=maps, invariants=invariants, params=params or {})


def without(*rs, base=None):
    return [r for r in (base or MAIN) if r not in rs]


def v1_without(*rs):
    return without(*rs, base=MAIN_V1)


RUNS = [
    # Family R
    run_def("R-DU", "R", MAIN, "hold", "Đủ: mọi rule bật", "GT-12 a; Đ6, ĐK-L"),
    run_def("R-P5", "R", MAIN, "violate", "Không rỗng: có phí được claim (nhân chứng)", "P5",
            invariants=["W_P5_NoPaid"]),
    run_def("R-off-SR3", "R", without("SR3"), "?", "Tắt B-SR3 (chế độ lượng)", "B-SR3; T1"),
    run_def("R-off-SR4a", "R", without("SR4dbf"), "?", "Tắt chế độ thời gian", "B-SR4(a); T1"),
    run_def("R-off-SR3-SR4a", "R", without("SR3", "SR4dbf"), "violate",
            "Tắt cả hai chế độ của vế T", "T1"),
    run_def("R-off-SR4b", "R", without("SR4b"), "violate", "Tắt bộ đếm năng lực", "B-SR4(b); ĐK-L; TC-15"),
    run_def("R-off-SR16", "R", without("SR16"), "?", "Tắt đích bền", "B-SR16; Đ9 (a)"),
    run_def("R-off-EDF", "R", without("EDF", "EDFu"), "?", "Thứ tự theo id thay vì hạn sớm nhất", "I1 (EDF)"),
    run_def("R-off-SR10", "R", without("SR10"), "?", "Pipeline kiểu SDK cho lớp F", "B-SR10; Đ2"),
    run_def("R-DU-rho1", "R", MAIN, "?", "Đủ khi bộ đếm dùng rho = 1 (chế độ thời gian kiểu demand bound)",
            "ĐK-L v2: rho = 1", params=dict(Rho=1)),
    # Family R1 (amount mode only)
    run_def("R1-DU", "R1", without("SR4dbf"), "hold", "Đủ ở chế độ lượng", "GT-12 a; Đ6, ĐK-L với rho = 1"),
    run_def("R1-off-EDF", "R1", without("SR4dbf", "EDF", "EDFu"), "violate", "Thứ tự theo id", "I1 (EDF)"),
    run_def("R1-off-SR4b", "R1", without("SR4dbf", "SR4b"), "?", "Tắt bộ đếm năng lực", "B-SR4(b); TC-15"),
    # Family R6 (time mode, wider capacity)
    run_def("R6-DU", "R6", MAIN, "hold", "Đủ ở chế độ thời gian, hai kênh cùng chờ", "GT-12 a; Đ6, ĐK-L"),
    run_def("R6-off-EDF", "R6", without("EDF", "EDFu"), "?", "Thứ tự theo id", "I1 (EDF)"),
    # First run (20261028T080743Z, expectation "violate") held: N_max = 4 >= 3 channels, so with the
    # refined rules (rho = 1 suffices) the counter never matters here. Expectation updated to "hold"
    # before the rerun on the next model version. See RESULTS.md section 4.3.
    run_def("R6-off-SR4b", "R6", without("SR4b"), "hold", "Tắt bộ đếm năng lực khi N_max ≥ số kênh",
            "B-SR4(b); TC-15; 09 Hệ quả 5.1"),
    # Families RSA, RST: repeated re-service (WP2 finding on DK-L)
    run_def("RSA-v1", "RSA", v1_without("SR4a"), "violate", "Bộ rule v1, chế độ lượng",
            "ĐK-L; I1"),
    run_def("RSA-DU", "RSA", without("SR4dbf"), "hold", "Bộ rule v2 (EDFu), chế độ lượng", "ĐK-L v2; I1 v2"),
    run_def("RSA-off-EDFu", "RSA", without("SR4dbf", "EDFu"), "violate", "Bỏ EDFu", "I1 v2"),
    run_def("RST-v1", "RST", MAIN_V1, "violate", "Bộ rule v1, chế độ thời gian", "ĐK-L; B-SR4(a)"),
    run_def("RST-DU", "RST", MAIN, "hold", "Bộ rule v2 (SR4dbf)", "ĐK-L v2; B-SR4(a) v2"),
    run_def("RST-DU-rho1", "RST", MAIN, "?", "Bộ rule v2, rho = 1", "ĐK-L v2: rho = 1", params=dict(Rho=1)),
    run_def("RST-off-SR4dbf-v1time", "RST", without("SR4dbf") + ["SR4a"], "violate",
            "Chế độ thời gian kiểm từng kênh (bản v1) trong bộ v2", "B-SR4(a)"),
    # Family S
    run_def("S-DU", "S", MAIN, "hold", "Đủ: mọi rule bật", "GT-12 a; Đ6 (E, I2)"),
    run_def("S-off-SR5", "S", without("SR5"), "violate", "Dùng số dư gồm khoản nạp chưa xác nhận", "B-SR5; T8"),
    run_def("S-off-SR6", "S", without("SR6"), "violate", "Phát hành trước khi ghi bền", "B-SR6; T4"),
    run_def("S-off-SR8", "S", without("SR8"), "violate", "Không tuần tự theo kênh", "B-SR8; T3, T7"),
    run_def("S-off-SR12", "S", without("SR12"), "violate", "Khôi phục không nâng baseline lên tc", "B-SR12; T4"),
    run_def("S-SR12r", "S", without("SR12") + ["SR12r"], "violate",
            "B-SR12 chỉ đồng bộ lúc khôi phục (cách đọc hẹp của 02)", "B-SR12; claim đang bay khi khôi phục"),
    # Family X (X_ctx)
    run_def("X-DU-E3", "X", MAIN, "hold", "Đủ cho lớp X, cô lập E3", "GT-12 a; Đ8 (a); Đ9′ (b)"),
    run_def("X-DU-E2", "X", MAIN + ["SR15"], "hold", "Đủ cho lớp X, cô lập E2", "Đ9′ (c)"),
    run_def("X-Cap", "X", MAIN, "violate", "Hạn mức đạt được (nhân chứng)", "Đ8 (b)",
            invariants=["W_XCapNotReached"]),
    run_def("X-off-SR2", "X", without("SR2"), "violate", "Không hạn mức lớp X", "B-SR2; T2b"),
    run_def("X-off-SR10", "X", without("SR10"), "?", "Bỏ mô phỏng từng hàng, giữ quy lỗi sau gửi", "B-SR10 (E1); Đ9 (b)"),
    run_def("X-no-isolation", "X", without("SR10", "SR17"), "violate", "Pipeline kiểu SDK, không cô lập", "B-SR10; Đ2; T9"),
    run_def("X-off-SR17", "X", without("SR17"), "violate", "Chỉ E1 (mô phỏng từng hàng)", "B-SR17; Đ9′ (a); T9"),
    # The two "-P2" runs held on model 795491b6 (folders 20261028T081829Z, 20261028T081833Z), against the recorded
    # expectation "violate": with XLOW in MAIN an urgent PA != 0 row never shares a transaction
    # with a class-X row, so deadlines hold even without isolation (09 Corollary 5.2 (b) does not
    # use quarantine). Expectations updated to "hold" before the rerun; the "-noXLOW" runs below keep
    # the original question. See RESULTS.md section 4.3.
    run_def("X-off-SR17-P2", "X", without("SR17"), "hold", "Chỉ E1, có XLOW: kênh lớp F có trễ hạn không", "Đ9′ (a); GT-11",
            invariants=["P3_Collect", "P2_Deadline"]),
    run_def("X-no-isolation-P2", "X", without("SR10", "SR17"), "hold", "Không cô lập, có XLOW: kênh lớp F có trễ hạn không", "Đ2; T9; GT-1",
            invariants=["P3_Collect", "P2_Deadline"]),
    run_def("X-off-SR17-P2-noXLOW", "X", without("SR17", "XLOW"), "violate", "Chỉ E1, không XLOW: kênh lớp F trễ hạn",
            "Đ9′ (a); GT-11", invariants=["P3_Collect", "P2_Deadline"]),
    run_def("X-no-isolation-P2-noXLOW", "X", without("SR10", "SR17", "XLOW"), "violate",
            "Không cô lập, không XLOW: kênh lớp F trễ hạn (Đ2)", "Đ2; T9; GT-1", invariants=["P3_Collect", "P2_Deadline"]),
    run_def("X-DU-E2-r0", "X", MAIN + ["SR15"], "hold", "E2 không trừ khe cho lớp X (XReserve = 0)",
            "09 Hệ quả 5.2 (E2: r = 0)", params=dict(XReserve=0)),
    run_def("X-DU-E3-r0", "X", MAIN, "hold", "E3 với XLOW, không trừ khe cho lớp X (XReserve = 0)",
            "09 Hệ quả 5.2 (E3 với XLOW: r = 0)", params=dict(XReserve=0)),
    # Family XC (two X_ctx channels, concurrent requests)
    run_def("XC-DU-E3", "XC", MAIN, "hold", "Đủ với hai kênh lớp X và request đồng thời, cô lập E3",
            "Đ8 (a), (d); Đ9′ (b) với n_A = 2; 09 Hệ quả 5.2; TC-20 một phần"),
    run_def("XC-DU-E2", "XC", MAIN + ["SR15"], "hold", "Như trên, cô lập E2", "Đ9′ (c); 09 Hệ quả 5.2"),
    run_def("XC-off-SR2", "XC", without("SR2"), "violate", "Không hạn mức lớp X", "B-SR2; Đ8 (d)"),
    # With BIND (model f0ac0b69, 30/11/2026) this run held against the recorded expectation "violate". The trace
    # of 28/10 (795491b6) needs a batch submitted between Begin and Commit; with L_max = 1 the one-tick slack of
    # DBF leaves room to resend after one failure. PH-08 itself is kept by the XL2-noXLOW and XLT-noXLOW runs
    # (L_max = 2). Expectation updated to "hold" after that run. See RESULTS.md section 10.
    run_def("XC-DU-E3-noXLOW", "XC", without("XLOW"), "hold",
            "E3 cho hàng lớp X đi chung lô với hàng gấp của kênh PA ≠ 0 (phản ví dụ PH-08)",
            "09 Hệ quả 5.2; 07 mục 11 PH-08"),
    run_def("XC-DU-E3-DBFR", "XC", without("XLOW") + ["DBFR"], "hold",
            "Cách thứ hai cho PH-08: phép kiểm DBF trừ thêm XReserve khe", "09 Hệ quả 5.2 (E3, cách b)"),
    run_def("XC-DU-E3-r0", "XC", MAIN, "hold", "E3 với XLOW, không trừ khe cho lớp X (XReserve = 0)",
            "09 Hệ quả 5.2 (E3 với XLOW: r = 0)", params=dict(XReserve=0)),
    # Family XT (X_tx)
    run_def("XT-DU-E3", "XT", MAIN, "hold", "Đủ cho lớp X_tx, cô lập E3", "GT-12 a; Đ8; Đ9 (b)"),
    run_def("XT-off-SR2", "XT", without("SR2"), "violate", "Không hạn mức lớp X", "B-SR2; T2b"),
    # Family G4
    run_def("G4-DU", "G4", MAIN, "violate", "Vi phạm G4 làm mất tiền dù mọi rule bật", "G4; T6; GT-10"),
    run_def("G4-SR16-on", "G4", MAIN, "hold", "Claim muộn không revert nhờ đích bền", "B-SR16; Đ9 (a)",
            invariants=["NoRevert"]),
    run_def("G4-SR16-off", "G4", without("SR16"), "violate", "Claim muộn revert khi đích = ch", "B-SR16; Đ9 (a); T1 bước 8",
            invariants=["NoRevert"]),
    # Family G4L (SC-04): late landing of a submitted claim
    run_def("G4L-DU", "G4L", MAIN, "violate", "Landing trễ quá L_max làm mất phí dù mọi rule bật", "G4; SC-04"),
    run_def("G4L-SR16-on", "G4L", MAIN, "violate", "Landing trễ: đích bền không ngăn revert của hàng gửi khi s + L <= d - m",
            "B-SR16; SC-04", invariants=["NoRevert"]),
    # Family TAU
    run_def("TAU-DU", "TAU", MAIN, "?", "Đủ khi tau_obs = 1", "ĐK-L (iii)"),
    run_def("TAUS-DU", "TAUS", MAIN, "?", "Đủ khi tau_obs = 1 và một kênh được phục vụ lại nhiều lần",
            "ĐK-L v2, mở rộng tau_obs > 0 (09 mục 4)"),
    # Family TS (two-step requests; expectations written after trial runs outside the repository, 30/11/2026)
    run_def("TS-DU", "TS", MAIN, "hold", "Request hai bước, (K) và (T) ràng buộc lúc ghi", "09 (T), Đ6"),
    run_def("TS-off-BIND", "TS", without("BIND"), "violate", "Chỉ kiểm lúc Begin, không kiểm lại lúc ghi",
            "09 (T), câu nguyên tử"),
    run_def("TS-off-BIND-P3", "TS", without("BIND"), "violate", "Như trên, chỉ kiểm mất phí", "09 (T); P3",
            invariants=["P3_Collect"]),
    run_def("TS-off-BIND-L1", "TS", without("BIND"), "hold", "Như TS-off-BIND với L_max = 1: khoảng dư một tick che lỗi",
            "09 mục 4, khoảng dư một tick", params=dict(Lmax=1, D=6, Hmax=10)),
    run_def("TS-DU-2ch", "TS", MAIN, "hold", "Hai kênh, B = 2, rho = 1", "09 (T), Đ6",
            params=dict(NChan=2, B=2, Rho=1, Dep=2, Rmax=2, Hmax=10)),
    run_def("TS-off-BIND-2ch", "TS", without("BIND"), "violate", "Hai kênh, B = 2, không kiểm lại lúc ghi",
            "09 (T), câu nguyên tử", params=dict(NChan=2, B=2, Rho=1, Dep=2, Rmax=2, Hmax=10)),
    run_def("TS-DU-2ch-B1", "TS", MAIN, "hold", "Hai kênh, B = 1, rho = 1", "09 (T), Đ6",
            params=dict(NChan=2, B=1, Rho=1, Dep=2, Rmax=2, Hmax=10)),
    run_def("TS-DU-L3", "TS", MAIN, "hold", "Một kênh, L_max = 3", "09 (T), Đ6", params=dict(Lmax=3, D=11, Hmax=15)),
    # Families XL2, XLT (PH-08 at L_max = 2)
    run_def("XL2-DU", "XL2", MAIN, "hold", "Đủ cho lớp X với L_max = 2, cô lập E3", "09 Hệ quả 5.2 (b)"),
    run_def("XL2-noXLOW", "XL2", without("XLOW"), "violate", "E3 không XLOW, nhận nguyên tử (PH-08)",
            "09 Hệ quả 5.2; 07 mục 11 PH-08"),
    run_def("XL2-noXLOW-DBFR", "XL2", without("XLOW") + ["DBFR"], "hold", "PH-08: phép kiểm DBF trừ thêm XReserve khe",
            "09 Hệ quả 5.2 (E3, cách b)"),
    run_def("XLT-DU", "XLT", MAIN, "hold", "Như XL2-DU, request hai bước", "09 (T), Hệ quả 5.2 (b)"),
    run_def("XLT-noXLOW", "XLT", without("XLOW"), "violate", "Như XL2-noXLOW, request hai bước", "07 mục 11 PH-08"),
    # Family SZ (larger sizes)
    run_def("SZ-R-4ch", "SZ", MAIN, "hold", "Đủ với 4 kênh cùng rút", "Đ6, ĐK-L; kích thước",
            params=dict(NChan=4, D=5, Hmax=10, Wmax=1)),
    run_def("SZ-R-5ch", "SZ", MAIN, "hold", "Đủ với 5 kênh cùng rút", "Đ6, ĐK-L; kích thước",
            params=dict(NChan=5, D=6, Hmax=11, Wmax=1)),
    run_def("SZ-B3", "SZ", MAIN, "hold", "Lô 3 hàng", "Đ6, ĐK-L với B = 3; kích thước",
            params=dict(NChan=3, B=3, D=6, Hmax=10)),
    run_def("SZ-L2", "SZ", MAIN, "hold", "Độ trễ chốt 2 tick ở mô hình chính", "Đ6, ĐK-L với L_max = 2; kích thước",
            params=dict(NChan=3, Lmax=2, D=7, Hmax=11)),
    # "Như RSA": the RSA family parameters and the rule set of RSA-DU (amount mode only).
    run_def("SZ-RSA-4ch", "SZ", without("SR4dbf"), "hold", "Như RSA-DU (phục vụ lại nhiều lần, chế độ lượng) với 4 kênh",
            "ĐK-L v2; I1 v2; kích thước",
            params=dict(NChan=4, Dep=1, Dep1=5, Rmax=1, Rmax1=4, D=6, Rho=1, Hmax=9, Wmax=1)),
    run_def("SZ-X-2x2", "SZ", MAIN, "hold", "Lớp X: 2 kênh X_ctx, 2 kênh lành, E3 với XLOW",
            "Đ8; Đ9′ (b); 09 Hệ quả 5.2 (b); kích thước",
            invariants=["P3_Collect", "P2_Deadline", "NoStuck", "P4_XExposure", "FailBound"],
            params=dict(NChan=4, XctxSet=[1, 2], B=2, D=6, Hmax=9, XReserve=2, Cap=1, GammaX=2)),
    # One step down in Hmax for the runs above that went over budget (plan section 6)
    run_def("SZ-R-4ch-H9", "SZ", MAIN, "hold", "Như SZ-R-4ch với chân trời 9", "Đ6, ĐK-L; kích thước",
            params=dict(NChan=4, D=5, Hmax=9, Wmax=1)),
    run_def("SZ-R-5ch-H10", "SZ", MAIN, "hold", "Như SZ-R-5ch với chân trời 10", "Đ6, ĐK-L; kích thước",
            params=dict(NChan=5, D=6, Hmax=10, Wmax=1)),
    run_def("SZ-X-2x2-H8", "SZ", MAIN, "hold", "Như SZ-X-2x2 với chân trời 8",
            "Đ8; Đ9′ (b); 09 Hệ quả 5.2 (b); kích thước",
            invariants=["P3_Collect", "P2_Deadline", "NoStuck", "P4_XExposure", "FailBound"],
            params=dict(NChan=4, XctxSet=[1, 2], B=2, D=6, Hmax=8, XReserve=2, Cap=1, GammaX=2)),
]


def cfg_value(v):
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, str):
        return f'"{v}"'
    if isinstance(v, (list, set, tuple)):
        return "{" + ", ".join(cfg_value(x) for x in sorted(v)) + "}"
    raise TypeError(v)


def build(run):
    fam = FAMILIES[run["family"]]
    params = dict(BASE)
    params.update(fam["params"])
    params.update(run["params"])
    if params.get("Dep1") is None:
        params["Dep1"] = params["Dep"]
    if params.get("Rmax1") is None:
        params["Rmax1"] = params["Rmax"]
    params["Rules"] = run["rules"]
    params["Features"] = fam["features"]
    invariants = run["invariants"] or fam["invariants"]
    lines = ["SPECIFICATION Spec", "CONSTANTS"]
    lines += [f"  {k} = {cfg_value(v)}" for k, v in params.items()]
    lines.append("INVARIANTS " + " ".join(invariants))
    return params, invariants, "\n".join(lines) + "\n"


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_states(text):
    """Return [(header, {var: value})] for the counterexample in a TLC log."""
    steps = []
    cur = None
    var = None
    for line in text.splitlines():
        m = re.match(r"^State (\d+): (.*)$", line)
        if m:
            cur = (f"State {m.group(1)}: {m.group(2)}", {})
            steps.append(cur)
            var = None
            continue
        if cur is None:
            continue
        m = re.match(r"^/\\ (\w+) = (.*)$", line)
        if m:
            var = m.group(1)
            cur[1][var] = m.group(2).strip()
        elif var and line.startswith("   "):
            cur[1][var] += " " + line.strip()
        elif line.strip() == "" or line.startswith("Error") or re.match(r"^\d+ states generated", line):
            var = None
    return steps


def compact_trace(text):
    steps = parse_states(text)
    out = []
    prev = {}
    for header, vals in steps:
        action = re.sub(r" line \d+, col \d+ to line \d+, col \d+ of module \w+", "", header)
        changed = {k: v for k, v in vals.items() if prev.get(k) != v}
        out.append(action)
        for k in sorted(changed, key=lambda x: (x != "now", x)):
            out.append(f"    {k} = {changed[k]}")
        prev = vals
    return "\n".join(out) + "\n"


def parse_log(text):
    res = {}
    if "Model checking completed. No error has been found." in text:
        res["outcome"] = "hold"
    m = re.search(r"Error: Invariant (\w+) is violated", text)
    if m:
        res["outcome"] = "violate"
        res["violated"] = m.group(1)
    if "outcome" not in res:
        res["outcome"] = "error"
    m = re.findall(r"([\d,]+) states generated, ([\d,]+) distinct states found, ([\d,]+) states left", text)
    if m:
        g, d_, left = m[-1]
        res.update(generated=int(g.replace(",", "")), distinct=int(d_.replace(",", "")),
                   left=int(left.replace(",", "")))
    m = re.search(r"The depth of the complete state graph search is (\d+)", text)
    if m:
        res["depth"] = int(m.group(1))
    m = re.search(r"Finished in (.*?) at", text)
    if m:
        res["time"] = m.group(1)
    if res["outcome"] == "violate":
        res["trace_length"] = len(parse_states(text))
    return res


def run_tlc(cmd, cwd):
    """Run TLC. If TLC_TIMEOUT_MIN is set, stop it after that many minutes (the per-run budget of
    docs/reports/2026-10-29_plan_to_draft.md section 6) and return (log, None, True).
    14/11/2026: the whole process tree is killed (taskkill /T on Windows); before this change a timed-out
    java process could keep running to completion (run 20261113T203943Z_Q-v1-time-B3-tw, see its NOTE.md)."""
    limit = os.environ.get("TLC_TIMEOUT_MIN")
    proc = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                            encoding="utf-8", errors="replace")
    try:
        out, err = proc.communicate(timeout=float(limit) * 60 if limit else None)
        return out + err, proc.returncode, False
    except subprocess.TimeoutExpired:
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True)
        else:
            proc.kill()
        out, err = proc.communicate()
        return (out or "") + (err or "") + f"\n[run.py] TLC stopped after {limit} min: over budget\n", None, True


def parse_budget(text, limit):
    """Outcome of a run stopped over budget: states and BFS depth from TLC's last progress line.
    Nothing is inferred about the property."""
    res = {"outcome": "budget", "time": f"> {limit} min"}
    m = re.findall(r"Progress\((\d+)\) at .*?: ([\d,]+) states generated \(.*?\), ([\d,]+) distinct states found "
                   r"\(.*?\), ([\d,]+) states left on queue", text)
    if m:
        depth, g, d_, left = m[-1]
        res.update(depth=int(depth), generated=int(g.replace(",", "")), distinct=int(d_.replace(",", "")),
                   left=int(left.replace(",", "")))
    else:
        # Stopped while TLC was still enumerating initial states (inductiveness runs: every state
        # satisfying IndInit is an initial state); record how far the enumeration got.
        m = re.findall(r"Computed (\d+) initial states", text)
        if m:
            res.update(stage="initial states", initial_states_computed=int(m[-1]))
    return res


def run_one(run, workers=os.environ.get("TLC_WORKERS", "8"), heap=os.environ.get("TLC_HEAP", "4g")):
    params, invariants, cfg = build(run)
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    outdir = os.path.join(RESULTS, f"{stamp}_{run['name']}")
    os.makedirs(outdir, exist_ok=False)
    cfg_path = os.path.join(outdir, "config.cfg")
    with open(cfg_path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(cfg)
    # Archive the exact model checked: TLC runs on the copy inside the result folder, so the
    # result stays tied to the model text even if models/BatchSettlement.tla changes later.
    spec_copy = os.path.join(outdir, SPEC)
    with open(os.path.join(HERE, SPEC), "rb") as src, open(spec_copy, "wb") as dst:
        dst.write(src.read())
    spec_hash = sha256(spec_copy)
    # TLC scratch data (fingerprints, state queue) can reach many GB. Keep it outside the repository
    # (and outside any synced folder): system temp dir by default, or TLC_METADIR if set.
    meta_root = os.environ.get("TLC_METADIR") or tempfile.gettempdir()
    meta = os.path.join(meta_root, f"tlc_meta_{stamp}_{run['name']}")
    cmd = [JAVA, "-XX:+UseParallelGC", f"-Xmx{heap}", "-cp", TLA_JAR, "tlc2.TLC",
           "-workers", workers, "-deadlock", "-metadir", meta, "-config", "config.cfg", SPEC]
    started = dt.datetime.now(dt.timezone.utc)
    log, returncode, over = run_tlc(cmd, outdir)
    ended = dt.datetime.now(dt.timezone.utc)
    with open(os.path.join(outdir, "tlc.log"), "w", encoding="utf-8", newline="\n") as fh:
        fh.write(log)
    res = parse_budget(log, os.environ.get("TLC_TIMEOUT_MIN")) if over and "is violated" not in log else parse_log(log)
    if res["outcome"] == "violate":
        with open(os.path.join(outdir, "trace.txt"), "w", encoding="utf-8", newline="\n") as fh:
            fh.write(compact_trace(log))
    # remove TLC scratch data (fingerprints, queues); keep only the log and outputs
    if os.path.isdir(meta):
        for dirpath, dirnames, filenames in os.walk(meta, topdown=False):
            for f in filenames:
                os.remove(os.path.join(dirpath, f))
            for d_ in dirnames:
                os.rmdir(os.path.join(dirpath, d_))
        os.rmdir(meta)
    summary = dict(
        name=run["name"], family=run["family"], family_doc=FAMILIES[run["family"]]["doc"],
        purpose=run["purpose"], maps=run["maps"], expect=run["expect"],
        rules=run["rules"], features=FAMILIES[run["family"]]["features"], params=params,
        invariants=invariants, started=started.isoformat(), ended=ended.isoformat(),
        wall_seconds=round((ended - started).total_seconds(), 1), exit_code=returncode,
        spec_sha256=spec_hash, tla2tools_sha256=sha256(TLA_JAR),
        tlc_version=(re.search(r"TLC2 Version ([^\n]+)", log) or [None, None])[1] if re.search(r"TLC2 Version", log) else None,
        java="Temurin 21.0.12.1", command=" ".join(os.path.basename(c) if i < 1 else c for i, c in enumerate(cmd)),
        **res)
    summary["matches_expectation"] = (run["expect"] == "?" or run["expect"] == res["outcome"])
    with open(os.path.join(outdir, "summary.json"), "w", encoding="utf-8", newline="\n") as fh:
        json.dump(summary, fh, ensure_ascii=False, indent=2)
    with open(os.path.join(outdir, "SHA256SUMS"), "w", encoding="utf-8", newline="\n") as fh:
        for f in sorted(os.listdir(outdir)):
            if f != "SHA256SUMS":
                fh.write(f"{sha256(os.path.join(outdir, f))}  {f}\n")
    return summary


def latest_summaries():
    found = {}
    if not os.path.isdir(RESULTS):
        return found
    for d_ in sorted(os.listdir(RESULTS)):
        p = os.path.join(RESULTS, d_, "summary.json")
        # a folder marked ABORTED.txt was stopped by hand and is not evidence
        if os.path.isfile(os.path.join(RESULTS, d_, "ABORTED.txt")):
            continue
        if os.path.isfile(p):
            with open(p, encoding="utf-8") as fh:
                s = json.load(fh)
            # runs of the reduced model (run_queue.py, no "family") have their own table
            if "family" not in s:
                continue
            s["folder"] = d_
            found[s["name"]] = s
    return found


def fp_collision(folder):
    """TLC's optimistic estimate of a fingerprint collision for a completed run, from tlc.log."""
    try:
        with open(os.path.join(RESULTS, folder, "tlc.log"), encoding="utf-8") as fh:
            m = re.search(r"calculated \(optimistic\):\s+val = (\S+)", fh.read())
        return m.group(1) if m else "—"
    except OSError:
        return "—"


OUTCOME_LABEL = {"budget": "vượt ngân sách"}


def summary_table():
    found = latest_summaries()
    order = [r["name"] for r in RUNS]
    lines = ["| Lượt | Nhóm | Mục đích | Ánh xạ | Kỳ vọng | Kết quả | Bất biến vi phạm | Trạng thái phân biệt | Độ sâu | Độ dài trace | Thời gian | Va chạm FP | Mô hình | Thư mục |",
             "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
    for n in order + [n for n in found if n not in order]:
        s = found.get(n)
        if not s:
            continue
        row = dict(s)
        row.update(viol=s.get("violated", "—"), distinct=s.get("distinct", "—"), depth=s.get("depth", "—"),
                   tl=s.get("trace_length", "—"), time=s.get("time", "—"),
                   fp=fp_collision(s["folder"]) if s.get("outcome") == "hold" else "—",
                   spec=s.get("spec_sha256", "")[:8], outcome=OUTCOME_LABEL.get(s["outcome"], s["outcome"]))
        lines.append("| {name} | {family} | {purpose} | {maps} | {expect} | **{outcome}** | {viol} | {distinct} | {depth} | {tl} | {time} | {fp} | `{spec}` | `{folder}` |".format(**row))
    return "\n".join(lines) + "\n"


def main(argv):
    if not argv or argv[0] == "list":
        for r in RUNS:
            print(f"{r['name']:<18} {r['family']:<4} expect={r['expect']:<8} {r['purpose']}")
        return
    if argv[0] == "run":
        names = [r["name"] for r in RUNS] if argv[1:] == ["all"] else argv[1:]
        by = {r["name"]: r for r in RUNS}
        for n in names:
            s = run_one(by[n])
            flag = "" if s["matches_expectation"] else "  <-- KHÁC KỲ VỌNG"
            print(f"{n:<18} {s['outcome']:<8} {s.get('violated', ''):<18} distinct={s.get('distinct')} "
                  f"depth={s.get('depth')} time={s.get('time')}{flag}", flush=True)
        return
    if argv[0] == "summary":
        print(summary_table())
        return
    raise SystemExit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
