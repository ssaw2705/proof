------------------------- MODULE ClaimQueueEps ----------------------------
(***************************************************************************)
(* Copy of ClaimQueueV5.tla (07/12/2026, review round 2, R5) with a bounded  *)
(* offset between the merchant's clock and chain time. ClaimQueueV5.tla is  *)
(* unchanged. With Eps = 0, EpsChk = 0 the two modules have the same        *)
(* behaviors.                                                              *)
(*   Eps    the merchant reads chain time + off, |off| <= Eps; off may take *)
(*          any value in that range at any step (Drift);                   *)
(*   EpsChk the merchant runs (T) and (N) with M + EpsChk in place of M, on *)
(*          its own clock;                                                 *)
(*   LimLate (W) caps the target only when the claim cannot land before    *)
(*          the deadline even under the largest offset (TRUE), or applies   *)
(*          the threshold with M + EpsChk on its own clock (FALSE).        *)
(* P2, Covered, (J1-Delta), (J2-Delta) are stated on chain time.            *)
(*                                                                         *)
(* Header of ClaimQueueV5.tla:                                              *)
(* Copy of ClaimQueueCommit.tla (06/12/2026, review round 2) with three     *)
(* constants; ClaimQueueCommit.tla is unchanged, so its runs keep their     *)
(* meaning. With Pmax = 1, Lambda = FALSE, LamCut = 0 the two modules have  *)
(* the same behaviors.                                                     *)
(*   Pmax   a request records a charge of any price in 1..Pmax             *)
(*          (Corollary "General prices" of the USENIX paper);              *)
(*   Lambda (T) counts the transaction in flight by its remaining landing  *)
(*          time txIn (lambda-hat = s + L) instead of a slot Lchk          *)
(*          (Corollary "Tighter test");                                    *)
(*   LamCut negative control: with Lambda, the test counts txIn - LamCut,  *)
(*          i.e. it is tighter than the proof allows by LamCut ticks.      *)
(*                                                                         *)
(* Header of ClaimQueueCommit.tla:                                         *)
(* Variant of ClaimQueue.tla (30/11/2026) for two hypotheses of D6 that     *)
(* ClaimQueue.tla takes to be exact:                                       *)
(*   - "the check and the queue update are one atomic step" (rule (T) of    *)
(*     docs/research/09_proofs.md section 2, and assumption "Nhan nguyen   *)
(*     tu toan cuc", section 1.4);                                         *)
(*   - the worker reacts at once to an urgent row (Corollary 5.5), or late  *)
(*     by at most Delta with L + Delta in (T) and (N) (Lemma 5-Delta).      *)
(*                                                                         *)
(* ClaimQueue.tla is unchanged; its runs keep their meaning. Here           *)
(* tau_obs = 0, the key is the deadline, and EDFU, CNT, SR16, DBF are on.   *)
(*                                                                         *)
(* A request is either one step (TwoStep = FALSE: Accept) or two steps      *)
(* (Reserve at the gate, Commit when the fee is stored, at most Hgap ticks  *)
(* later). Admission decisions see reservations (chA); the worker sees      *)
(* committed fees only (ch), as the merchant can only claim a voucher it    *)
(* has stored. Bind = TRUE evaluates (K) and (T) again at the commit.       *)
(*                                                                         *)
(* An idle worker may leave an urgent row waiting at most Delta ticks;      *)
(* rows that are not urgent may wait arbitrarily (Lazy of ClaimQueue.tla).  *)
(***************************************************************************)
EXTENDS Integers, FiniteSets

CONSTANTS
    NChan, Dep, D, Lmax, M, B, Late,    \* as in ClaimQueue.tla
    Delta,      \* reaction bound of the idle worker, in ticks (0: at once)
    TwoStep,    \* TRUE: Reserve then Commit; FALSE: Accept
    Hgap,       \* TwoStep: at most Hgap ticks between Reserve and Commit (0: same tick)
    Lchk,       \* the L used by (T) and (N); the target threshold of (W) keeps Lmax
    Bind,       \* TwoStep: (K) and (T) hold at the commit
    Pmax,       \* largest price of a charge
    Lambda,     \* (T) uses the remaining landing time of the transaction in flight
    LamCut,     \* negative control: ticks taken off that remaining time
    Eps,        \* bound on the offset of the merchant's clock
    EpsChk,     \* margin the merchant adds to M in (T) and (N)
    LimLate     \* (W): cap the target only when late under every offset

Chan == 1..NChan

ASSUME /\ NChan >= 1 /\ Dep \in Nat /\ Lmax >= 1 /\ M >= 1 /\ B >= 1 /\ Delta \in Nat /\ Hgap \in Nat
       /\ Lchk >= Lmax /\ TwoStep \in BOOLEAN /\ Bind \in BOOLEAN
       /\ Pmax >= 1 /\ Lambda \in BOOLEAN /\ LamCut \in Nat
       /\ Eps \in Nat /\ EpsChk \in Nat /\ LimLate \in BOOLEAN
       /\ D >= M + EpsChk + 2 * Lchk       \* N_max >= B with the margin M + EpsChk

VARIABLES bal, ch, tc, w, rem, fl, txIn,   \* as in ClaimQueue.tla
          idle,    \* ticks the idle worker has left an urgent row waiting
          res,     \* res[c] > 0: position reserved by a running request of c
          age,     \* ticks since that reservation
          off      \* merchant's clock minus chain time
vars == <<bal, ch, tc, w, rem, fl, txIn, idle, res, age, off>>

Max(a, b) == IF a >= b THEN a ELSE b
Min(a, b) == IF a <= b THEN a ELSE b
CeilDiv(a, b) == (a + b - 1) \div b
Inf == D + Late + Eps + 1                  \* above every RemM

InFlight == \E c \in Chan : fl[c] > 0
Busy == IF InFlight THEN 1 ELSE 0
WVis(c) == w[c] > 0
MEff == M + EpsChk                \* margin used by the merchant's rules
RemM(c) == rem[c] - off           \* time to the deadline on the merchant's clock

-----------------------------------------------------------------------------
(* What an admission decision sees: committed fees and reservations *)

chA(c) == Max(ch[c], res[c])
UA(c) == chA(c) > tc[c]
NDep == Cardinality({c \in Chan : UA(c)})
Nmax == LET s == D - MEff - Lchk IN IF s <= 0 THEN 0 ELSE B * (s \div Lchk)
UnsafeA(c) == /\ chA(c) > Max(tc[c], fl[c])
              /\ w[c] > 0
              /\ chA(c) > bal[c] - w[c]
KeyA(c) == IF WVis(c) /\ UnsafeA(c) THEN RemM(c) ELSE Inf
BeforeA(x, y) == KeyA(x) < KeyA(y) \/ (KeyA(x) = KeyA(y) /\ x < y)
Ahead(c) == {x \in Chan : UA(x) /\ BeforeA(x, c)} \cup {c}
AheadAt(k, c) == {x \in Chan \ {c} : UA(x) /\ (KeyA(x) < k \/ (KeyA(x) = k /\ x < c))} \cup {c}
BeforeAt(k, x, y) == k < KeyA(y) \/ (k = KeyA(y) /\ x < y)
\* Start of the left side, relative to now: t + L'.beta (Eq. dbf1, dbf2), or lambda-hat - t = txIn with Lambda.
Start == IF Lambda /\ InFlight THEN Max(txIn - LamCut, 0) ELSE Lchk * Busy
PerOK(c) == Start + Lchk * CeilDiv(Cardinality(AheadAt(RemM(c), c)), B) + MEff < RemM(c)
DbfOK(c) ==                                                \* 09 section 4, both conditions
    /\ PerOK(c)
    /\ \A y \in Chan \ {c} :
         (KeyA(y) < Inf /\ UA(y) /\ BeforeAt(RemM(c), c, y)) =>
            Start + Lchk * CeilDiv(Cardinality(Ahead(y) \cup {c}), B) + MEff < RemM(y)
AccK(c, b) == b <= bal[c]
AccT(c, b) == WVis(c) => (b <= bal[c] - w[c] \/ DbfOK(c))
AccN(c) == UA(c) \/ NDep + 1 <= Nmax
Adm(c, b) == AccK(c, b) /\ AccT(c, b) /\ AccN(c)

-----------------------------------------------------------------------------
(* What the worker sees: committed fees *)

Pending(c) == ch[c] > Max(tc[c], fl[c])
Unsafe(c) == Pending(c) /\ w[c] > 0 /\ ch[c] > bal[c] - w[c]
Key(c) == IF WVis(c) /\ Unsafe(c) THEN RemM(c) ELSE Inf
Before(x, y) == Key(x) < Key(y) \/ (Key(x) = Key(y) /\ x < y)
CapLate(c) == IF LimLate THEN Lmax > RemM(c) + Eps - M ELSE Lmax > RemM(c) - MEff
Limit(c) == IF WVis(c) /\ CapLate(c) THEN bal[c] - w[c] ELSE bal[c]
Target(c) == Min(ch[c], Limit(c))
Cands == {c \in Chan : Target(c) > tc[c]}
Urg == \E c \in Cands : Key(c) < Inf
MinOf(S) == CHOOSE x \in S : \A y \in S : x = y \/ Before(x, y)
RECURSIVE FirstK(_, _)
FirstK(S, k) == IF k = 0 \/ S = {} THEN {}
                ELSE LET m == MinOf(S) IN {m} \cup FirstK(S \ {m}, k - 1)

-----------------------------------------------------------------------------
(* Requests *)

Accept(c) ==                                               \* rule (T): one atomic step
    /\ ~TwoStep
    /\ \E p \in 1..Pmax : /\ Adm(c, ch[c] + p)
                         /\ ch' = [ch EXCEPT ![c] = @ + p]
    /\ UNCHANGED <<bal, tc, w, rem, fl, txIn, idle, res, age, off>>

Reserve(c) ==                                              \* (S): one running request per channel
    /\ TwoStep
    /\ res[c] = 0
    /\ \E p \in 1..Pmax : /\ Adm(c, ch[c] + p)
                         /\ res' = [res EXCEPT ![c] = ch[c] + p]
    /\ age' = [age EXCEPT ![c] = 0]
    /\ UNCHANGED <<bal, ch, tc, w, rem, fl, txIn, idle, off>>

CommitOK(c) == Bind => AccK(c, res[c]) /\ AccT(c, res[c])  \* (N) counts c from Reserve on

Commit(c) ==
    /\ res[c] > 0
    /\ CommitOK(c)
    /\ ch' = [ch EXCEPT ![c] = res[c]]
    /\ res' = [res EXCEPT ![c] = 0]
    /\ age' = [age EXCEPT ![c] = 0]
    /\ UNCHANGED <<bal, tc, w, rem, fl, txIn, idle, off>>

RefuseCommit(c) ==                                         \* no fee recorded, no response released
    /\ res[c] > 0
    /\ ~CommitOK(c)
    /\ res' = [res EXCEPT ![c] = 0]
    /\ age' = [age EXCEPT ![c] = 0]
    /\ UNCHANGED <<bal, ch, tc, w, rem, fl, txIn, idle, off>>

-----------------------------------------------------------------------------
(* Payer, worker, time: as in ClaimQueue.tla *)

Initiate(c) ==
    /\ w[c] = 0 /\ bal[c] - tc[c] >= 1
    /\ \E a \in 1..(bal[c] - tc[c]) : w' = [w EXCEPT ![c] = a]
    /\ rem' = [rem EXCEPT ![c] = D]
    /\ UNCHANGED <<bal, ch, tc, fl, txIn, idle, res, age, off>>

Finalize(c) ==
    /\ w[c] > 0 /\ rem[c] <= 0
    /\ bal' = [bal EXCEPT ![c] = @ - Min(w[c], bal[c] - tc[c])]
    /\ w' = [w EXCEPT ![c] = 0]
    /\ rem' = [rem EXCEPT ![c] = 0]
    /\ UNCHANGED <<ch, tc, fl, txIn, idle, res, age, off>>

Deposit(c) ==
    /\ bal[c] < Dep
    /\ bal' = [bal EXCEPT ![c] = @ + 1]
    /\ UNCHANGED <<ch, tc, w, rem, fl, txIn, idle, res, age, off>>

Submit ==
    /\ ~InFlight /\ Cands # {}
    /\ LET S == FirstK(Cands, B)
       IN fl' = [c \in Chan |-> IF c \in S THEN Target(c) ELSE 0]
    /\ txIn' = Lmax
    /\ idle' = 0
    /\ UNCHANGED <<bal, ch, tc, w, rem, res, age, off>>

Land ==
    /\ InFlight
    /\ tc' = [c \in Chan |-> Max(tc[c], fl[c])]
    /\ fl' = [c \in Chan |-> 0]
    /\ txIn' = 0
    /\ UNCHANGED <<bal, ch, w, rem, idle, res, age, off>>

Tick ==
    /\ InFlight => txIn >= 1                               \* G4
    /\ ~InFlight => (~Urg \/ idle < Delta)                 \* bounded reaction to an urgent row
    /\ \A c \in Chan : w[c] > 0 => rem[c] > -Late
    /\ \A c \in Chan : res[c] > 0 => age[c] < Hgap         \* a handler runs at most Hgap ticks
    /\ rem' = [c \in Chan |-> IF w[c] > 0 THEN rem[c] - 1 ELSE 0]
    /\ txIn' = IF InFlight THEN txIn - 1 ELSE 0
    /\ idle' = IF ~InFlight /\ Urg THEN idle + 1 ELSE 0
    /\ age' = [c \in Chan |-> IF res[c] > 0 THEN age[c] + 1 ELSE 0]
    /\ UNCHANGED <<bal, ch, tc, w, fl, res, off>>

Drift ==                                                   \* the offset moves within its bound
    /\ Eps > 0
    /\ \E o \in -Eps..Eps : o # off /\ off' = o
    /\ UNCHANGED <<bal, ch, tc, w, rem, fl, txIn, idle, res, age>>

Next == \/ \E c \in Chan : \/ Accept(c) \/ Reserve(c) \/ Commit(c) \/ RefuseCommit(c)
                           \/ Initiate(c) \/ Finalize(c) \/ Deposit(c)
        \/ Submit \/ Land \/ Tick \/ Drift

Init ==
    /\ bal = [c \in Chan |-> Dep] /\ ch = [c \in Chan |-> 0] /\ tc = [c \in Chan |-> 0]
    /\ w = [c \in Chan |-> 0] /\ rem = [c \in Chan |-> 0] /\ fl = [c \in Chan |-> 0]
    /\ txIn = 0 /\ idle = 0 /\ res = [c \in Chan |-> 0] /\ age = [c \in Chan |-> 0]
    /\ off \in -Eps..Eps

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Properties *)

P2 == \A c \in Chan : (w[c] > 0 /\ rem[c] < M) => ch[c] <= Max(bal[c] - w[c], tc[c])
Covered == \A c \in Chan : ch[c] <= bal[c]                 \* every committed fee is still backed by the escrow

\* (J1-Delta), (J2-Delta) of Lemma 5-Delta, relative to now. Lam is the lambda-tilde of that proof: s + L while
\* a transaction is in flight; otherwise (next send time) - Delta, where an idle worker sends within
\* Delta - idle ticks.
Lam == IF InFlight THEN txIn ELSE -idle
A(c) == {x \in Chan : Pending(x) /\ (Key(x) < Key(c) \/ (Key(x) = Key(c) /\ x <= c))}
J1D == \A c \in Chan :
         (WVis(c) /\ Unsafe(c)) => Lam + Lchk * CeilDiv(Cardinality(A(c)), B) <= rem[c] - M
J2D == \A c \in Chan :
         (w[c] > 0 /\ fl[c] > 0 /\ fl[c] > bal[c] - w[c]) => txIn <= rem[c] - M
Counter == NDep <= Nmax

TypeOK ==
    /\ bal \in [Chan -> 0..Dep] /\ ch \in [Chan -> 0..Dep] /\ tc \in [Chan -> 0..Dep]
    /\ w \in [Chan -> 0..Dep] /\ rem \in [Chan -> -Late..D] /\ fl \in [Chan -> 0..Dep]
    /\ txIn \in 0..Lmax /\ idle \in 0..Delta
    /\ res \in [Chan -> 0..(Dep + Pmax)] /\ age \in [Chan -> 0..Hgap]
    /\ off \in -Eps..Eps
Consistent ==
    /\ \A c \in Chan :
         /\ tc[c] <= ch[c] /\ ch[c] <= bal[c] /\ w[c] <= bal[c]
         /\ (w[c] = 0) => rem[c] = 0
         /\ (fl[c] > 0) => (fl[c] > tc[c] /\ fl[c] <= ch[c])
         /\ (res[c] = 0) => age[c] = 0
         /\ ~TwoStep => res[c] = 0
    /\ ~InFlight => txIn = 0
    /\ InFlight => idle = 0

IndInv == TypeOK /\ Consistent /\ Counter /\ J1D /\ J2D

\* Inductiveness check, one-step requests only (TwoStep = FALSE).
IndInit ==
    /\ bal \in [Chan -> 0..Dep]
    /\ ch \in [Chan -> 0..Dep]
    /\ \A c \in Chan : ch[c] <= bal[c]
    /\ tc \in [Chan -> 0..Dep]
    /\ \A c \in Chan : tc[c] <= ch[c]
    /\ w \in [Chan -> 0..Dep]
    /\ \A c \in Chan : w[c] <= bal[c]
    /\ rem \in [Chan -> -Late..D]
    /\ \A c \in Chan : (w[c] = 0) => rem[c] = 0
    /\ fl \in [Chan -> 0..Dep]
    /\ \A c \in Chan : fl[c] = 0 \/ (fl[c] > tc[c] /\ fl[c] <= ch[c])
    /\ txIn \in 0..Lmax
    /\ ~InFlight => txIn = 0
    /\ idle \in 0..Delta
    /\ InFlight => idle = 0
    /\ res = [c \in Chan |-> 0]
    /\ age = [c \in Chan |-> 0]
    /\ off \in -Eps..Eps
    /\ Counter /\ J1D /\ J2D

IndSpec == IndInit /\ [][Next]_vars
=============================================================================
