"""Run the checks of the reduced scheduling models models/ClaimQueue.tla and
models/ClaimQueueCommit.tla (runs named QC-*) with TLC.

Usage (from the repository root or from models/):
    python models/run_queue.py list
    python models/run_queue.py run <name> [<name> ...]     # or: run all
    python models/run_queue.py summary

Two kinds of run:
  reach : ordinary model checking from Init (Spec), invariants P2, J1, J2, Counter, ...
  ind   : inductiveness check of the proof's invariant: every state satisfying IndInit
          (= IndInv with enumerable domains) is an initial state, and every successor must
          satisfy IndInv again (Spec = IndSpec, INVARIANT IndInv). A violation here means
          the invariant of the hand proof is not inductive; "distinct states" is the number
          of states satisfying IndInv.

Result folders are models/results/<UTC timestamp>_<name>/ exactly as for run.py (config,
the checked modules, tlc.log, trace.txt, summary.json, SHA256SUMS); nothing is overwritten.
"""
import datetime as dt
import json
import os
import re
import sys
import tempfile

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from run import (JAVA, OUTCOME_LABEL, RESULTS, TLA_JAR, compact_trace, fp_collision, parse_budget,  # noqa: E402
                 parse_log, run_tlc, sha256)

SPEC = "ClaimQueue.tla"
MC = "MC.tla"
REFINED = ["EDFU", "CNT", "SR16"]
BASE = dict(NChan=3, Dep=2, D=4, Lmax=1, M=1, B=1, Late=1, Tau=(0, 0, 0),
            TimeMode="dbf", KeyMode="deadline", Rules=REFINED, Lazy=False)
REACH_INV = ["TypeOK", "Consistent", "Counter", "J1", "J2", "P2"]
IND_INV = ["IndInv", "P2"]

# ClaimQueueCommit.tla (30/11/2026): reaction bound Delta of the worker, two-step requests.
SPEC_C = "ClaimQueueCommit.tla"
BASE_C = dict(NChan=2, Dep=2, D=7, Lmax=1, M=1, B=1, Late=1, Delta=0, TwoStep=False, Hgap=0, Lchk=1, Bind=True)
REACH_INV_C = ["TypeOK", "Consistent", "Counter", "J1D", "J2D", "P2", "Covered"]
# Runs that break a hypothesis check the properties only, so that a violation names the property.
PROP_INV_C = ["P2", "Covered"]
# ClaimQueueV5.tla (06/12/2026, review round 2): general prices (Pmax) and the tighter test with lambda-hat (Lambda).
SPEC_V5 = "ClaimQueueV5.tla"
BASE_V5 = dict(BASE_C, Pmax=1, Lambda=False, LamCut=0)
# ClaimQueueEps.tla (07/12/2026, review round 2, R5): bounded offset Eps of the merchant's clock, margin EpsChk.
SPEC_E = "ClaimQueueEps.tla"
BASE_E = dict(BASE_V5, Eps=0, EpsChk=0, LimLate=True)


def run_def(name, mode, expect, purpose, maps, invariants=None, spec=SPEC, **params):
    return dict(name=name, mode=mode, expect=expect, purpose=purpose, maps=maps, params=params,
                invariants=invariants, spec=spec)


def run_c(name, mode, expect, purpose, maps, invariants=None, **params):
    return run_def(name, mode, expect, purpose, maps, invariants, spec=SPEC_C, **params)


def run_v(name, mode, expect, purpose, maps, invariants=None, **params):
    return run_def(name, mode, expect, purpose, maps, invariants, spec=SPEC_V5, **params)


def run_e(name, mode, expect, purpose, maps, invariants=None, **params):
    return run_def(name, mode, expect, purpose, maps, invariants, spec=SPEC_E, **params)


# The proof's invariants J1, J2 belong to the refined rule set; runs of 02's rule set
# check only the property P2 (and typing), so that a violation names the property.
V1_INV = ["TypeOK", "P2"]


RUNS = [
    # Reachability, refined rules (Lemma 5): the proof's invariant holds on reachable states
    run_def("Q-DU", "reach", "hold", "Mô hình rút gọn, bộ rule v2: P2 và bất biến J1, J2 trên mọi trạng thái tới được",
            "09 Bổ đề 5", NChan=3, Dep=3, D=5),
    run_def("Q-DU-B2", "reach", "hold", "Như Q-DU với B = 2", "09 Bổ đề 5", NChan=3, Dep=3, D=5, B=2),
    # Inductiveness of IndInv = TypeOK /\ Consistent /\ Counter /\ J1 /\ J2
    run_def("Q-IND-3x2", "ind", "hold", "J1, J2 (cùng bộ đếm và kiểu) là bất biến quy nạp: 3 kênh, ký quỹ 2, D = 4",
            "09 Bổ đề 5, chứng minh bước 3", NChan=3, Dep=2, D=4),
    run_def("Q-IND-2x3", "ind", "hold", "Quy nạp: 2 kênh, ký quỹ 3, D = 5", "09 Bổ đề 5", NChan=2, Dep=3, D=5),
    run_def("Q-IND-B2", "ind", "hold", "Quy nạp với B = 2: 3 kênh, ký quỹ 2, D = 4", "09 Bổ đề 5", NChan=3, Dep=2, D=4, B=2),
    run_def("Q-IND-L2", "ind", "hold", "Quy nạp với L_max = 2: 2 kênh, ký quỹ 2, D = 7", "09 Bổ đề 5", NChan=2, Dep=2, D=7, Lmax=2),
    # The counterexample families of 02's rule set, in the reduced model
    run_def("Q-v1-amt", "reach", "violate", "Bộ rule 02, chế độ lượng với EDF thường: kênh id nhỏ được phục vụ lại chen trước",
            "09 Bổ đề 6 (a); PH-01 a", invariants=V1_INV, NChan=2, Dep=5, D=5, TimeMode="none", Rules=["CNT", "SR16"]),
    run_def("Q-v1-time", "reach", "violate", "Phép kiểm thời gian từng kênh của 02 (đã có EDFu): kênh cuối trễ hạn",
            "09 Bổ đề 6 (b); PH-01 b", invariants=V1_INV, NChan=3, Dep=3, D=5, TimeMode="per"),
    run_def("Q-v1-time-D6", "reach", "violate", "Như Q-v1-time với D = 6, ký quỹ 4 (họ phản ví dụ theo D)",
            "09 Bổ đề 6 (b)", invariants=V1_INV, NChan=3, Dep=4, D=6, TimeMode="per"),
    # Search runs for family (b) with B = 2 (B + 2 = 4 channels); budget 30 min, -Xmx4g
    run_def("Q-v1-time-B2", "reach", "?", "Lượt tìm kiếm: phép kiểm thời gian từng kênh của 02 với B = 2, 4 kênh, ký quỹ 2",
            "09 Bổ đề 6 (b) với B = 2", invariants=V1_INV, NChan=4, Dep=2, D=5, B=2, TimeMode="per"),
    run_def("Q-v1-time-B2-D6", "reach", "?", "Lượt tìm kiếm: như Q-v1-time-B2 với D = 6, ký quỹ 3",
            "09 Bổ đề 6 (b) với B = 2", invariants=V1_INV, NChan=4, Dep=3, D=6, B=2, TimeMode="per"),
    # 09 Lemma 6 (b) for every B (14/11/2026): B chasers E_1..E_B (ids 1..B) and B + 1 victims, scenario
    # constraint "chaser" (see SCENARIOS). J = ceil((D - m - 2L)/L) - 1 = 1 at D = 5, so Dep = J + 2 = 3.
    run_def("Q-v1-time-B1-scn", "reach", "violate", "Họ (b), B = 1, ràng buộc kịch bản: 1 kênh chen, 2 nạn nhân",
            "09 Bổ đề 6 (b)", invariants=V1_INV, NChan=3, Dep=3, D=5, B=1, TimeMode="per", Scenario="chaser"),
    run_def("Q-v1-time-B2-scn", "reach", "violate", "Họ (b), B = 2, ràng buộc kịch bản: 2 kênh chen, 3 nạn nhân",
            "09 Bổ đề 6 (b) với B = 2", invariants=V1_INV, NChan=5, Dep=3, D=5, B=2, TimeMode="per",
            Scenario="chaser"),
    run_def("Q-v1-time-B3-scn", "reach", "violate", "Họ (b), B = 3, ràng buộc kịch bản: 3 kênh chen, 4 nạn nhân",
            "09 Bổ đề 6 (b) với B = 3", invariants=V1_INV, NChan=7, Dep=3, D=5, B=3, TimeMode="per",
            Scenario="chaser"),
    run_def("Q-v1-time-B1-tw", "reach", "violate", "Họ (b) phục vụ lại, B = 1: nạn nhân nhận phí lúc t_w (kịch bản chaser-tw)",
            "09 Bổ đề 6 (b-ii)", invariants=V1_INV, NChan=3, Dep=3, D=5, B=1, TimeMode="per", Scenario="chaser-tw"),
    run_def("Q-v1-time-B2-tw", "reach", "violate", "Họ (b) phục vụ lại, B = 2: 2 kênh chen, 3 nạn nhân nhận phí lúc t_w",
            "09 Bổ đề 6 (b-ii) với B = 2", invariants=V1_INV, NChan=5, Dep=3, D=5, B=2, TimeMode="per",
            Scenario="chaser-tw"),
    run_def("Q-v1-time-B3-tw", "reach", "violate", "Họ (b) phục vụ lại, B = 3: 3 kênh chen, 4 nạn nhân nhận phí lúc t_w",
            "09 Bổ đề 6 (b-ii) với B = 3", invariants=V1_INV, NChan=7, Dep=3, D=5, B=3, TimeMode="per",
            Scenario="chaser-tw"),
    run_def("Q-dbf-B2-tw", "reach", "hold", "Đối chứng: kịch bản chaser-tw, B = 2, với DBF; hold chỉ nói về kịch bản",
            "09 Bổ đề 5", invariants=REACH_INV, NChan=5, Dep=3, D=5, B=2, TimeMode="dbf", Scenario="chaser-tw"),
    # Worker that is non-idle only for urgent rows (14/11/2026): Lazy = TRUE lets time pass while every
    # candidate row has key Inf, i.e. the worker may batch non-urgent rows periodically.
    run_def("Q-DU-lazy", "reach", "hold", "Worker chỉ không nhàn rỗi với hàng gấp: P2, J1, J2 trên trạng thái tới được",
            "09 Bổ đề 5, ghi chú worker lười", NChan=3, Dep=3, D=5, Lazy=True),
    run_def("Q-IND-3x2-lazy", "ind", "hold", "Quy nạp với worker lười cho hàng không gấp: 3 kênh, ký quỹ 2, D = 4",
            "09 Bổ đề 5, ghi chú worker lười", NChan=3, Dep=2, D=4, Lazy=True),
    run_def("Q-IND-2x3-lazy", "ind", "hold", "Như Q-IND-2x3 với worker lười", "09 Bổ đề 5", NChan=2, Dep=3, D=5, Lazy=True),
    run_def("Q-IND-B2-lazy", "ind", "hold", "Như Q-IND-B2 với worker lười", "09 Bổ đề 5", NChan=3, Dep=2, D=4, B=2, Lazy=True),
    run_def("Q-IND-TAUH-dl-lazy", "ind", "?", "Như Q-IND-TAUH-dl với worker lười", "09 Bổ đề 5′", NChan=3, Dep=2, D=6,
            Tau=(2, 0, 0), Lazy=True),
    run_def("Q-dbf-B2-scn", "reach", "hold", "Đối chứng: cùng kịch bản B = 2 với phép kiểm DBF; hold chỉ nói về kịch bản",
            "09 Bổ đề 5 (điều 2 của DBF chặn họ (b))", invariants=REACH_INV, NChan=5, Dep=3, D=5, B=2, TimeMode="dbf",
            Scenario="chaser"),
    # Observation delays (Lemma 5'): per-channel Tau, two priority keys
    run_def("Q-TAUH-dl", "reach", "?", "Độ trễ quan sát khác nhau (kênh 1 trễ 2 tick), khóa theo hạn",
            "09 Bổ đề 5′; PH-06", NChan=3, Dep=2, D=6, Tau=(2, 0, 0)),
    run_def("Q-TAUH-obs", "reach", "hold", "Độ trễ khác nhau, khóa theo thứ tự thấy lệnh rút",
            "09 Bổ đề 5′ (b)", NChan=3, Dep=2, D=6, Tau=(2, 0, 0), KeyMode="obs"),
    run_def("Q-IND-TAUH-dl", "ind", "?", "Quy nạp với độ trễ khác nhau, khóa theo hạn",
            "09 Bổ đề 5′", NChan=3, Dep=2, D=6, Tau=(2, 0, 0)),
    run_def("Q-IND-TAUH-obs", "ind", "hold", "Quy nạp với độ trễ khác nhau, khóa theo thứ tự thấy",
            "09 Bổ đề 5′ (b)", NChan=3, Dep=2, D=6, Tau=(2, 0, 0), KeyMode="obs"),
    run_def("Q-IND-TAU-hom", "ind", "hold", "Quy nạp với độ trễ như nhau (1 tick), khóa theo hạn",
            "09 Bổ đề 5′ (a)", NChan=3, Dep=2, D=5, Tau=(1, 1, 1)),
    # Negative controls: the inductiveness check must fail when a rule the proof relies on is removed
    run_def("Q-IND-noCNT", "ind", "violate", "Đối chứng âm: bỏ bộ đếm B-SR4(b) thì bất biến không còn quy nạp",
            "09 Bổ đề 5, bước thiết lập (i)", NChan=3, Dep=2, D=4, Rules=["EDFU", "SR16"]),
    run_def("Q-IND-noEDFU", "ind", "?", "Đối chứng âm: EDF thường thay cho ưu tiên chỉ phí lộ",
            "09 Bổ đề 5, bước 4", NChan=3, Dep=2, D=4, Rules=["CNT", "SR16"]),
    # Larger sizes (docs/reports/2026-10-29_plan_to_draft.md section 6); budget 30 min, -Xmx4g
    run_def("Q-IND-4x2", "ind", "hold", "Quy nạp: 4 kênh, ký quỹ 2, D = 5", "09 Bổ đề 5; kích thước",
            NChan=4, Dep=2, D=5),
    run_def("Q-IND-5x2", "ind", "hold", "Quy nạp: 5 kênh, ký quỹ 2, D = 6", "09 Bổ đề 5; kích thước",
            NChan=5, Dep=2, D=6),
    run_def("Q-IND-B3", "ind", "hold", "Quy nạp với B = 3: 3 kênh, ký quỹ 2, D = 5", "09 Bổ đề 5; kích thước",
            NChan=3, Dep=2, D=5, B=3),
    run_def("Q-IND-L2-3ch", "ind", "hold", "Quy nạp với L_max = 2: 3 kênh, ký quỹ 2, D = 8", "09 Bổ đề 5; kích thước",
            NChan=3, Dep=2, D=8, Lmax=2),
    run_def("Q-IND-TAUH-4ch", "ind", "hold", "Quy nạp với độ trễ khác nhau (2, 1, 0, 0), khóa theo hạn: 4 kênh",
            "09 Bổ đề 5′; kích thước", NChan=4, Dep=2, D=6, Tau=(2, 1, 0, 0)),
    # One step down for the three runs above that went over budget. The reduced model has no
    # horizon (Hmax) and no request bound (Rmax); D is the parameter that sizes the time domain.
    run_def("Q-IND-4x2-D4", "ind", "hold", "Như Q-IND-4x2 với D = 4", "09 Bổ đề 5; kích thước",
            NChan=4, Dep=2, D=4),
    run_def("Q-IND-5x2-D5", "ind", "hold", "Như Q-IND-5x2 với D = 5", "09 Bổ đề 5; kích thước",
            NChan=5, Dep=2, D=5),
    run_def("Q-IND-TAUH-4ch-D5", "ind", "hold", "Như Q-IND-TAUH-4ch với D = 5 (cận dưới D ≥ τ_max + m + 2·L_max)",
            "09 Bổ đề 5′; kích thước", NChan=4, Dep=2, D=5, Tau=(2, 1, 0, 0)),
    # ClaimQueueCommit.tla. The expectations of the runs without "IND" were written after trial runs of a
    # draft of the module outside the repository (30/11/2026); those of the QC-IND-* runs before any run.
    # (1) one-step requests, worker that reacts within Delta ticks
    run_c("QC-AT-d0", "reach", "hold", "Đối chứng: một bước, worker gửi ngay, dùng L", "09 Hệ quả 5.5", D=5),
    run_c("QC-AT-d1-L", "reach", "violate", "Worker trễ tới 1 tick mà (T), (N) vẫn dùng L", "09 Hệ quả 5.5, Bổ đề 5-Δ",
          invariants=PROP_INV_C, Dep=3, D=4, Delta=1),
    run_c("QC-AT-d1", "reach", "hold", "Worker trễ tới 1 tick, (T), (N) dùng L + Δ", "09 Bổ đề 5-Δ", Delta=1, Lchk=2),
    run_c("QC-IND-d1", "ind", "hold", "Quy nạp (J1-Δ), (J2-Δ) với worker trễ bị chặn: 2 kênh", "09 Bổ đề 5-Δ",
          D=6, Delta=1, Lchk=2),
    run_c("QC-IND-d1-3ch", "ind", "hold", "Như QC-IND-d1 với 3 kênh", "09 Bổ đề 5-Δ", NChan=3, D=5, Delta=1, Lchk=2),
    run_c("QC-IND-d1-B2", "ind", "hold", "Như QC-IND-d1 với B = 2, 3 kênh", "09 Bổ đề 5-Δ", NChan=3, D=5, B=2, Delta=1, Lchk=2),
    run_c("QC-IND-d2", "ind", "hold", "Quy nạp với Δ = 2", "09 Bổ đề 5-Δ", D=7, Delta=2, Lchk=3),
    run_c("QC-IND-d1-L2", "ind", "hold", "Quy nạp với L_max = 2, Δ = 1", "09 Bổ đề 5-Δ", D=7, Lmax=2, Delta=1, Lchk=3),
    run_c("QC-IND-d1-L", "ind", "violate", "Đối chứng âm: Δ = 1 mà (T), (N) dùng L", "09 Bổ đề 5-Δ", D=6, Delta=1, Lchk=1),
    # (2) two-step requests without a check at the commit
    run_c("QC-TS-noBind", "reach", "violate", "Nhận và ghi cùng tick, worker gửi ngay: chỉ khác ở chỗ worker gửi xen giữa",
          "09 (T), câu nguyên tử", invariants=PROP_INV_C, NChan=1, Dep=3, D=8, Lmax=2, Lchk=2, TwoStep=True, Bind=False),
    run_c("QC-TS-noBind-2ch", "reach", "violate", "Như trên với 2 kênh, B = 2", "09 (T), câu nguyên tử",
          invariants=PROP_INV_C, D=8, Lmax=2, B=2, Lchk=2, TwoStep=True, Bind=False),
    run_c("QC-TS-noBind-d1", "reach", "violate", "Chỉ thêm Δ vào (T), (N), không kiểm lại lúc ghi", "09 (T), câu nguyên tử",
          invariants=PROP_INV_C, NChan=1, Dep=3, D=10, Lmax=3, Delta=1, Lchk=4, TwoStep=True, Bind=False),
    run_c("QC-TS-hmax", "reach", "violate", "Cộng cận thời gian handler vào (T), (N), không kiểm lại lúc ghi (giả mã cũ của 03)",
          "03 mục 6.4", invariants=PROP_INV_C, NChan=1, Dep=3, D=10, Lmax=2, Hgap=1, Lchk=3, TwoStep=True, Bind=False),
    # (3) two-step requests with the check at the commit
    run_c("QC-TS-bind-d0", "reach", "hold", "Kiểm lại lúc ghi, worker gửi ngay, dùng L", "09 (T), Hệ quả 5.5",
          D=5, Hgap=2, TwoStep=True),
    run_c("QC-TS-bind-d0-L2", "reach", "hold", "Như trên với L_max = 2, B = 2", "09 (T), Hệ quả 5.5",
          D=8, Lmax=2, B=2, Lchk=2, TwoStep=True),
    run_c("QC-TS-bind-d1-L", "reach", "violate", "Kiểm lại lúc ghi, worker trễ tới 1 tick mà dùng L", "09 Bổ đề 5-Δ",
          invariants=PROP_INV_C, Dep=3, D=4, Delta=1, Hgap=1, TwoStep=True),
    run_c("QC-TS-full", "reach", "hold", "Kiểm lại lúc ghi và L + Δ", "09 (T), Bổ đề 5-Δ", Delta=1, Lchk=2, Hgap=2, TwoStep=True),
    run_c("QC-TS-full-B2", "reach", "hold", "Như trên, B = 2, ký quỹ 3", "09 (T), Bổ đề 5-Δ",
          Dep=3, B=2, Delta=1, Lchk=2, Hgap=2, TwoStep=True),
    run_c("QC-TS-full-L2", "reach", "hold", "Như QC-TS-full với L_max = 2", "09 (T), Bổ đề 5-Δ",
          D=10, Lmax=2, Delta=1, Lchk=3, Hgap=2, TwoStep=True),
    run_c("QC-TS-full-d2", "reach", "hold", "Như QC-TS-full với Δ = 2, handler tới 3 tick", "09 (T), Bổ đề 5-Δ",
          D=10, Delta=2, Lchk=3, Hgap=3, TwoStep=True),
    run_c("QC-TS-full-3ch", "reach", "hold", "Như QC-TS-full với 3 kênh, handler tới 1 tick", "09 (T), Bổ đề 5-Δ",
          NChan=3, Delta=1, Lchk=2, Hgap=1, TwoStep=True),
    # ClaimQueueV5.tla (review round 2). Expectations written before any run. QV-SAME repeats QC-AT-d1 and must
    # report the same number of distinct states.
    run_v("QV-SAME", "reach", "hold", "Đối chứng: Pmax = 1, không λ̂, phải trùng số trạng thái của QC-AT-d1",
          "bản sao ClaimQueueCommit", Delta=1, Lchk=2),
    # (4) general prices, Corollary "General prices"
    run_v("QV-P2-AT-d1", "reach", "hold", "Giá 1 hoặc 2, worker trễ tới 1 tick, L + Δ", "Cor. prices",
          Dep=3, Delta=1, Lchk=2, Pmax=2),
    run_v("QV-P2-IND-d1", "ind", "hold", "Quy nạp (J1-Δ), (J2-Δ) với giá 1 hoặc 2", "Cor. prices",
          Dep=3, D=6, Delta=1, Lchk=2, Pmax=2),
    run_v("QV-P2-IND-B2-3ch", "ind", "hold", "Như trên, 3 kênh, B = 2", "Cor. prices",
          NChan=3, D=5, B=2, Delta=1, Lchk=2, Pmax=2),
    run_v("QV-P2-TS-full", "reach", "hold", "Hai bước, kiểm lại lúc ghi, L + Δ, giá 1 hoặc 2", "Cor. prices",
          Dep=3, Delta=1, Lchk=2, Hgap=2, TwoStep=True, Pmax=2),
    run_v("QV-P3-IND-L2", "ind", "hold", "Quy nạp với giá 1 đến 3, L_max = 2", "Cor. prices",
          Dep=3, D=7, Lmax=2, Delta=1, Lchk=3, Pmax=3),
    # (5) tighter test with lambda-hat, Corollary "Tighter test"
    run_v("QV-LAM-AT-d1", "reach", "hold", "Test với λ̂, worker trễ tới 1 tick", "Cor. tight",
          Delta=1, Lchk=2, Lambda=True),
    run_v("QV-LAM-IND-d1", "ind", "hold", "Quy nạp (J1-Δ), (J2-Δ) với test λ̂", "Cor. tight",
          D=6, Delta=1, Lchk=2, Lambda=True),
    run_v("QV-LAM-IND-L2", "ind", "hold", "Như trên, L_max = 2 (λ̂ khác slot nhiều hơn)", "Cor. tight",
          D=7, Lmax=2, Delta=1, Lchk=3, Lambda=True),
    run_v("QV-LAM-IND-B2-3ch", "ind", "hold", "Như QV-LAM-IND-d1, 3 kênh, B = 2", "Cor. tight",
          NChan=3, D=5, B=2, Delta=1, Lchk=2, Lambda=True),
    run_v("QV-LAM-TS-L2", "reach", "hold", "Hai bước, kiểm lại lúc ghi với λ̂, L_max = 2", "Cor. tight",
          D=10, Lmax=2, Delta=1, Lchk=3, Hgap=2, TwoStep=True, Lambda=True),
    run_v("QV-LAMP2-IND-L2", "ind", "hold", "λ̂ và giá 1 hoặc 2 cùng lúc, L_max = 2", "Cor. tight, Cor. prices",
          Dep=3, D=7, Lmax=2, Delta=1, Lchk=3, Lambda=True, Pmax=2),
    run_v("QV-LAM-cut1", "reach", "violate", "Đối chứng âm: λ̂ trừ thêm 1 tick (chặt hơn chứng minh cho phép)",
          "Cor. tight", invariants=PROP_INV_C, Dep=3, D=7, Lmax=2, Delta=1, Lchk=3, Lambda=True, LamCut=1),
    run_v("QV-LAM-cut1-IND", "ind", "violate", "Đối chứng âm, quy nạp: λ̂ trừ thêm 1 tick", "Cor. tight",
          D=7, Lmax=2, Delta=1, Lchk=3, Lambda=True, LamCut=1),
    # Added after the two cut1 runs held (06/12/2026): the strict inequality of (T) leaves one tick against (J1), so a
    # cut of one tick is still sound; the expectations of cut1 are kept as written. A cut of two ticks must violate.
    run_v("QV-LAM-cut2", "reach", "violate", "Đối chứng âm: λ̂ trừ thêm 2 tick", "Cor. tight",
          invariants=PROP_INV_C, Dep=3, D=7, Lmax=2, Delta=1, Lchk=3, Lambda=True, LamCut=2),
    run_v("QV-LAM-cut2-IND", "ind", "violate", "Đối chứng âm, quy nạp: λ̂ trừ thêm 2 tick", "Cor. tight",
          D=7, Lmax=2, Delta=1, Lchk=3, Lambda=True, LamCut=2),
    # ClaimQueueEps.tla (R5, 07/12/2026). Expectations written before any run. Sufficient condition under test: with
    # |offset| <= Eps, the merchant runs (T) and (N) with M + EpsChk, EpsChk >= Eps, on its own clock. Since (T) is
    # strict and (J1) is not, EpsChk = Eps - 1 is expected to hold as well (as QV-LAM-cut1); EpsChk = Eps - 2 must not.
    # LimLate = FALSE (the (W) threshold on the merchant's clock with M + EpsChk) is open: expectation "?".
    run_e("QE-SAME", "reach", "hold", "Đối chứng: Eps = 0, phải trùng số trạng thái của QV-SAME", "bản sao ClaimQueueV5",
          Delta=1, Lchk=2),
    run_e("QE-E1", "reach", "hold", "Lệch đồng hồ tới 1 tick, biên M + 1", "R5", D=8, Delta=1, Lchk=2, Eps=1, EpsChk=1),
    run_e("QE-E1-IND", "ind", "hold", "Quy nạp (J1-Δ), (J2-Δ) theo thời gian chuỗi, lệch 1, biên M + 1", "R5",
          D=7, Delta=1, Lchk=2, Eps=1, EpsChk=1),
    run_e("QE-E2", "reach", "hold", "Lệch tới 2 tick, biên M + 2", "R5", D=9, Delta=1, Lchk=2, Eps=2, EpsChk=2),
    run_e("QE-E2-IND", "ind", "hold", "Quy nạp, lệch 2, biên M + 2", "R5", D=8, Delta=1, Lchk=2, Eps=2, EpsChk=2),
    run_e("QE-E1-TS", "reach", "hold", "Hai bước, kiểm lại lúc ghi, lệch 1, biên M + 1", "R5",
          D=8, Delta=1, Lchk=2, Hgap=1, TwoStep=True, Eps=1, EpsChk=1),
    run_e("QE-E1-B2-3ch", "ind", "hold", "Quy nạp, 3 kênh, B = 2, lệch 1, biên M + 1", "R5",
          NChan=3, D=6, B=2, Delta=1, Lchk=2, Eps=1, EpsChk=1),
    run_e("QE-E1-LAMP2-L2", "ind", "hold", "Lệch 1 cùng λ̂ và giá 1 hoặc 2, L_max = 2", "R5, Cor. tight, Cor. prices",
          Dep=3, D=8, Lmax=2, Delta=1, Lchk=3, Lambda=True, Pmax=2, Eps=1, EpsChk=1),
    run_e("QE-E2-chk1", "reach", "hold", "Biên M + Eps − 1: bất đẳng thức chặt của (T) bù một tick", "R5",
          invariants=PROP_INV_C, Dep=3, D=8, Delta=1, Lchk=2, Eps=2, EpsChk=1),
    run_e("QE-E2-chk0", "reach", "violate", "Đối chứng âm: lệch 2 mà không thêm biên", "R5",
          invariants=PROP_INV_C, Dep=3, D=7, Delta=1, Lchk=2, Eps=2, EpsChk=0),
    run_e("QE-E2-chk0-IND", "ind", "violate", "Đối chứng âm, quy nạp: lệch 2 mà không thêm biên", "R5",
          D=7, Delta=1, Lchk=2, Eps=2, EpsChk=0),
    run_e("QE-E3-chk1", "reach", "violate", "Đối chứng âm: lệch 3, biên M + 1", "R5",
          invariants=PROP_INV_C, Dep=3, D=8, Delta=1, Lchk=2, Eps=3, EpsChk=1),
    run_e("QE-E1-early", "reach", "?", "(W) cắt đích theo đồng hồ merchant với M + EpsChk", "R5, (W)",
          D=8, Delta=1, Lchk=2, Eps=1, EpsChk=1, LimLate=False),
    run_e("QE-E1-early-IND", "ind", "?", "Như trên, quy nạp", "R5, (W)",
          D=7, Delta=1, Lchk=2, Eps=1, EpsChk=1, LimLate=False),
    # Added after QE-E1-early violated J1D (07/12/2026), to see whether P2 itself fails. Expectation written before it ran.
    run_e("QE-E1-early-P2", "reach", "?", "Như QE-E1-early, chỉ kiểm P2 và Covered", "R5, (W)",
          invariants=PROP_INV_C, D=8, Delta=1, Lchk=2, Eps=1, EpsChk=1, LimLate=False),
]


def cfg_value(v):
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, str):
        return f'"{v}"'
    if isinstance(v, (list, set)):
        return "{" + ", ".join(cfg_value(x) for x in sorted(v)) + "}"
    raise TypeError(v)


# Scenario constraints (added 14/11/2026, docs/reports/theory_evaluation_completion.md, T3). A scenario is a
# TLC state CONSTRAINT written in MC.tla; ClaimQueue.tla itself is unchanged. A constraint only prunes the
# behaviours of Spec that TLC explores, so every violation found under it is a behaviour of the unconstrained
# Spec; a "hold" under a constraint says nothing about the unconstrained Spec.
#   chaser(k): channels 1..k are the chasers E_1..E_k of 09 Lemma 6 (b), the others are victims. Every
#   withdrawal takes the full deposit Dep, all withdrawals start in the same tick, no fee is admitted before
#   that tick, and each victim takes at most one fee.
SCENARIOS = {
    "chaser": lambda p: (
        f"Chasers == 1..{p['B']}\n"
        "Victims == Chan \\ Chasers\n"
        "ScenarioConstraint ==\n"
        "    /\\ \\A c \\in Chan : w[c] \\in {0, Dep}\n"
        "    /\\ \\A c \\in Chan : w[c] = 0 => ch[c] = 0\n"
        "    /\\ \\A c \\in Victims : ch[c] <= 1\n"
        "    /\\ (\\E c \\in Chan : w[c] > 0 /\\ rem[c] < D) => \\A c \\in Chan : w[c] > 0\n"),
    #   chaser-tw(k): as chaser(k), and every victim has taken its fee before the first tick after the
    #   withdrawals (rem = D). This excludes the reverse-priority admission of run Q-v1-time (all fees admitted
    #   late in decreasing id order), so a violation must come from the chasers being re-served.
    "chaser-tw": lambda p: (
        SCENARIOS["chaser"](p) +
        "    /\\ \\A c \\in Victims : (w[c] > 0 /\\ rem[c] < D) => ch[c] = 1\n"),
}


def build_c(run, base=BASE_C, module="ClaimQueueCommit"):
    params = dict(base)
    params.update(run["params"])
    invariants = run["invariants"] or (IND_INV if run["mode"] == "ind" else REACH_INV_C)
    lines = ["SPECIFICATION " + ("IndSpec" if run["mode"] == "ind" else "Spec"), "CONSTANTS"]
    lines += [f"  {k} = {cfg_value(v)}" for k, v in params.items()]
    lines.append("INVARIANTS " + " ".join(invariants))
    mc = f"---- MODULE MC ----\nEXTENDS {module}\n====\n"
    return params, invariants, "\n".join(lines) + "\n", mc


def build(run):
    if run["spec"] == SPEC_C:
        return build_c(run)
    if run["spec"] == SPEC_V5:
        return build_c(run, BASE_V5, "ClaimQueueV5")
    if run["spec"] == SPEC_E:
        return build_c(run, BASE_E, "ClaimQueueEps")
    params = dict(BASE)
    params.update(run["params"])
    scenario = params.pop("Scenario", None)
    if "Tau" not in run["params"]:                   # default: no observation delay
        params["Tau"] = (0,) * params["NChan"]
    tau = tuple(params["Tau"])
    if len(tau) != params["NChan"]:
        raise ValueError(f"{run['name']}: Tau has {len(tau)} entries for {params['NChan']} channels")
    params["Tau"] = list(tau)
    invariants = run["invariants"] or (IND_INV if run["mode"] == "ind" else REACH_INV)
    lines = ["SPECIFICATION " + ("IndSpec" if run["mode"] == "ind" else "Spec"), "CONSTANTS"]
    for k, v in params.items():
        lines.append("  Tau <- TauDef" if k == "Tau" else f"  {k} = {cfg_value(v)}")
    lines.append("INVARIANTS " + " ".join(invariants))
    if scenario:
        lines.append("CONSTRAINT ScenarioConstraint")
    mc = "---- MODULE MC ----\nEXTENDS ClaimQueue\nTauDef == <<" + ", ".join(str(t) for t in tau) + ">>\n"
    if scenario:
        mc += SCENARIOS[scenario](params)
        params["Scenario"] = scenario
    mc += "====\n"
    return params, invariants, "\n".join(lines) + "\n", mc


def run_one(run, workers=os.environ.get("TLC_WORKERS", "8"), heap=os.environ.get("TLC_HEAP", "4g")):
    params, invariants, cfg, mc = build(run)
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    outdir = os.path.join(RESULTS, f"{stamp}_{run['name']}")
    os.makedirs(outdir, exist_ok=False)
    with open(os.path.join(outdir, "config.cfg"), "w", encoding="utf-8", newline="\n") as fh:
        fh.write(cfg)
    with open(os.path.join(outdir, MC), "w", encoding="utf-8", newline="\n") as fh:
        fh.write(mc)
    spec_copy = os.path.join(outdir, run["spec"])
    with open(os.path.join(HERE, run["spec"]), "rb") as src, open(spec_copy, "wb") as dst:
        dst.write(src.read())
    spec_hash = sha256(spec_copy)
    meta_root = os.environ.get("TLC_METADIR") or tempfile.gettempdir()
    meta = os.path.join(meta_root, f"tlc_meta_{stamp}_{run['name']}")
    cmd = [JAVA, "-XX:+UseParallelGC", f"-Xmx{heap}", "-cp", TLA_JAR, "tlc2.TLC",
           "-workers", workers, "-deadlock", "-metadir", meta, "-config", "config.cfg", MC]
    started = dt.datetime.now(dt.timezone.utc)
    log, returncode, over = run_tlc(cmd, outdir)
    ended = dt.datetime.now(dt.timezone.utc)
    with open(os.path.join(outdir, "tlc.log"), "w", encoding="utf-8", newline="\n") as fh:
        fh.write(log)
    res = parse_budget(log, os.environ.get("TLC_TIMEOUT_MIN")) if over and "is violated" not in log else parse_log(log)
    if res["outcome"] == "violate":
        with open(os.path.join(outdir, "trace.txt"), "w", encoding="utf-8", newline="\n") as fh:
            fh.write(compact_trace(log))
    if os.path.isdir(meta):
        for dirpath, dirnames, filenames in os.walk(meta, topdown=False):
            for f in filenames:
                os.remove(os.path.join(dirpath, f))
            for d_ in dirnames:
                os.rmdir(os.path.join(dirpath, d_))
        os.rmdir(meta)
    summary = dict(
        name=run["name"], model=run["spec"][:-len(".tla")], mode=run["mode"], purpose=run["purpose"], maps=run["maps"],
        expect=run["expect"], params=params, invariants=invariants,
        started=started.isoformat(), ended=ended.isoformat(),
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
    for d_ in sorted(os.listdir(RESULTS)):
        p = os.path.join(RESULTS, d_, "summary.json")
        if os.path.isfile(os.path.join(RESULTS, d_, "ABORTED.txt")) or not os.path.isfile(p):
            continue
        with open(p, encoding="utf-8") as fh:
            s = json.load(fh)
        if s.get("model") in ("ClaimQueue", "ClaimQueueCommit", "ClaimQueueV5", "ClaimQueueEps"):
            s["folder"] = d_
            found[s["name"]] = s
    return found


def summary_table():
    found = latest_summaries()
    order = [r["name"] for r in RUNS]
    lines = ["| Lượt | Kiểu | Mục đích | Ánh xạ | Kỳ vọng | Kết quả | Bất biến vi phạm | Trạng thái phân biệt | Độ dài trace | Thời gian | Va chạm FP | Mô hình | Thư mục |",
             "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
    for n in order + [n for n in found if n not in order]:
        s = found.get(n)
        if not s:
            continue
        row = dict(s)
        row.update(viol=s.get("violated", "—"), distinct=s.get("distinct", "—"), tl=s.get("trace_length", "—"),
                   time=s.get("time", "—"), fp=fp_collision(s["folder"]) if s.get("outcome") == "hold" else "—",
                   spec=s.get("spec_sha256", "")[:8], outcome=OUTCOME_LABEL.get(s["outcome"], s["outcome"]))
        lines.append("| {name} | {mode} | {purpose} | {maps} | {expect} | **{outcome}** | {viol} | {distinct} | {tl} | {time} | {fp} | `{spec}` | `{folder}` |".format(**row))
    return "\n".join(lines) + "\n"


def main(argv):
    if not argv or argv[0] == "list":
        for r in RUNS:
            print(f"{r['name']:<16} {r['mode']:<5} expect={r['expect']:<8} {r['purpose']}")
        return
    if argv[0] == "run":
        names = [r["name"] for r in RUNS] if argv[1:] == ["all"] else argv[1:]
        by = {r["name"]: r for r in RUNS}
        for n in names:
            s = run_one(by[n])
            flag = "" if s["matches_expectation"] else "  <-- KHÁC KỲ VỌNG"
            print(f"{n:<16} {s['outcome']:<8} {s.get('violated', ''):<12} distinct={s.get('distinct')} "
                  f"depth={s.get('depth')} time={s.get('time')}{flag}", flush=True)
        return
    if argv[0] == "summary":
        print(summary_table())
        return
    raise SystemExit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
