------------------------- MODULE CQC -------------------------
(***************************************************************************)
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
    Bind        \* TwoStep: (K) and (T) hold at the commit

Chan == 1..NChan

ASSUME /\ NChan >= 1 /\ Dep \in Nat /\ Lmax >= 1 /\ M >= 1 /\ B >= 1 /\ Delta \in Nat /\ Hgap \in Nat
       /\ Lchk >= Lmax /\ TwoStep \in BOOLEAN /\ Bind \in BOOLEAN
       /\ D >= M + 2 * Lchk                \* N_max >= B, as assumed in 09 section 2

VARIABLES bal, ch, tc, w, rem, fl, txIn,   \* as in ClaimQueue.tla
          idle,    \* ticks the idle worker has left an urgent row waiting
          res,     \* res[c] > 0: position reserved by a running request of c
          age      \* ticks since that reservation
vars == <<bal, ch, tc, w, rem, fl, txIn, idle, res, age>>

Max(a, b) == IF a >= b THEN a ELSE b
Min(a, b) == IF a <= b THEN a ELSE b
CeilDiv(a, b) == (a + b - 1) \div b
Inf == D + Late + 1

InFlight == \E c \in Chan : fl[c] > 0
Busy == IF InFlight THEN 1 ELSE 0
WVis(c) == w[c] > 0

-----------------------------------------------------------------------------
(* What an admission decision sees: committed fees and reservations *)

chA(c) == Max(ch[c], res[c])
UA(c) == chA(c) > tc[c]
NDep == Cardinality({c \in Chan : UA(c)})
Nmax == LET s == D - M - Lchk IN IF s <= 0 THEN 0 ELSE B * (s \div Lchk)
UnsafeA(c) == /\ chA(c) > Max(tc[c], fl[c])
              /\ w[c] > 0
              /\ chA(c) > bal[c] - w[c]
KeyA(c) == IF WVis(c) /\ UnsafeA(c) THEN rem[c] ELSE Inf
\* committed view of another channel (09 section 1.3): keys and queue membership use ch
CU(c) == ch[c] > tc[c]
CUnsafe(c) == /\ ch[c] > Max(tc[c], fl[c]) /\ w[c] > 0 /\ ch[c] > bal[c] - w[c]
CKey(c) == IF WVis(c) /\ CUnsafe(c) THEN rem[c] ELSE Inf
CBefore(x, y) == CKey(x) < CKey(y) \/ (CKey(x) = CKey(y) /\ x < y)
AheadAtC(k, c) == {x \in Chan \ {c} : CU(x) /\ (CKey(x) < k \/ (CKey(x) = k /\ x < c))} \cup {c}
AheadC(y, c) == {x \in Chan \ {c} : CU(x) /\ CBefore(x, y)} \cup {y, c}
BeforeAtC(k, x, y) == k < CKey(y) \/ (k = CKey(y) /\ x < y)
PerOK(c) == Lchk * (Busy + CeilDiv(Cardinality(AheadAtC(rem[c], c)), B)) + M < rem[c]
DbfOK(c) ==
    /\ PerOK(c)
    /\ \A y \in Chan \ {c} :
         (CKey(y) < Inf /\ CU(y) /\ BeforeAtC(rem[c], c, y)) =>
            Lchk * (Busy + CeilDiv(Cardinality(AheadC(y, c)), B)) + M < rem[y]
AccK(c, b) == b <= bal[c]
AccT(c, b) == WVis(c) => (b <= bal[c] - w[c] \/ DbfOK(c))
AccN(c) == UA(c) \/ NDep + 1 <= Nmax
Adm(c, b) == AccK(c, b) /\ AccT(c, b) /\ AccN(c)

-----------------------------------------------------------------------------
(* What the worker sees: committed fees *)

Pending(c) == ch[c] > Max(tc[c], fl[c])
Unsafe(c) == Pending(c) /\ w[c] > 0 /\ ch[c] > bal[c] - w[c]
Key(c) == IF WVis(c) /\ Unsafe(c) THEN rem[c] ELSE Inf
Before(x, y) == Key(x) < Key(y) \/ (Key(x) = Key(y) /\ x < y)
Limit(c) == IF WVis(c) /\ Lmax > rem[c] - M THEN bal[c] - w[c] ELSE bal[c]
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
    /\ Adm(c, ch[c] + 1)
    /\ ch' = [ch EXCEPT ![c] = @ + 1]
    /\ UNCHANGED <<bal, tc, w, rem, fl, txIn, idle, res, age>>

Reserve(c) ==                                              \* (S): one running request per channel
    /\ TwoStep
    /\ res[c] = 0
    /\ Adm(c, ch[c] + 1)
    /\ res' = [res EXCEPT ![c] = ch[c] + 1]
    /\ age' = [age EXCEPT ![c] = 0]
    /\ UNCHANGED <<bal, ch, tc, w, rem, fl, txIn, idle>>

CommitOK(c) == Bind => AccK(c, res[c]) /\ AccT(c, res[c])  \* (N) counts c from Reserve on

Commit(c) ==
    /\ res[c] > 0
    /\ CommitOK(c)
    /\ ch' = [ch EXCEPT ![c] = res[c]]
    /\ res' = [res EXCEPT ![c] = 0]
    /\ age' = [age EXCEPT ![c] = 0]
    /\ UNCHANGED <<bal, tc, w, rem, fl, txIn, idle>>

RefuseCommit(c) ==                                         \* no fee recorded, no response released
    /\ res[c] > 0
    /\ ~CommitOK(c)
    /\ res' = [res EXCEPT ![c] = 0]
    /\ age' = [age EXCEPT ![c] = 0]
    /\ UNCHANGED <<bal, ch, tc, w, rem, fl, txIn, idle>>

-----------------------------------------------------------------------------
(* Payer, worker, time: as in ClaimQueue.tla *)

Initiate(c) ==
    /\ w[c] = 0 /\ bal[c] - tc[c] >= 1
    /\ \E a \in 1..(bal[c] - tc[c]) : w' = [w EXCEPT ![c] = a]
    /\ rem' = [rem EXCEPT ![c] = D]
    /\ UNCHANGED <<bal, ch, tc, fl, txIn, idle, res, age>>

Finalize(c) ==
    /\ w[c] > 0 /\ rem[c] <= 0
    /\ bal' = [bal EXCEPT ![c] = @ - Min(w[c], bal[c] - tc[c])]
    /\ w' = [w EXCEPT ![c] = 0]
    /\ rem' = [rem EXCEPT ![c] = 0]
    /\ UNCHANGED <<ch, tc, fl, txIn, idle, res, age>>

Deposit(c) ==
    /\ bal[c] < Dep
    /\ bal' = [bal EXCEPT ![c] = @ + 1]
    /\ UNCHANGED <<ch, tc, w, rem, fl, txIn, idle, res, age>>

Submit ==
    /\ ~InFlight /\ Cands # {}
    /\ LET S == FirstK(Cands, B)
       IN fl' = [c \in Chan |-> IF c \in S THEN Target(c) ELSE 0]
    /\ txIn' = Lmax
    /\ idle' = 0
    /\ UNCHANGED <<bal, ch, tc, w, rem, res, age>>

Land ==
    /\ InFlight
    /\ tc' = [c \in Chan |-> Max(tc[c], fl[c])]
    /\ fl' = [c \in Chan |-> 0]
    /\ txIn' = 0
    /\ UNCHANGED <<bal, ch, w, rem, idle, res, age>>

Tick ==
    /\ InFlight => txIn >= 1                               \* G4
    /\ ~InFlight => (~Urg \/ idle < Delta)                 \* bounded reaction to an urgent row
    /\ \A c \in Chan : w[c] > 0 => rem[c] > -Late
    /\ \A c \in Chan : res[c] > 0 => age[c] < Hgap         \* a handler runs at most Hgap ticks
    /\ rem' = [c \in Chan |-> IF w[c] > 0 THEN rem[c] - 1 ELSE 0]
    /\ txIn' = IF InFlight THEN txIn - 1 ELSE 0
    /\ idle' = IF ~InFlight /\ Urg THEN idle + 1 ELSE 0
    /\ age' = [c \in Chan |-> IF res[c] > 0 THEN age[c] + 1 ELSE 0]
    /\ UNCHANGED <<bal, ch, tc, w, fl, res>>

Next == \/ \E c \in Chan : \/ Accept(c) \/ Reserve(c) \/ Commit(c) \/ RefuseCommit(c)
                           \/ Initiate(c) \/ Finalize(c) \/ Deposit(c)
        \/ Submit \/ Land \/ Tick

Init ==
    /\ bal = [c \in Chan |-> Dep] /\ ch = [c \in Chan |-> 0] /\ tc = [c \in Chan |-> 0]
    /\ w = [c \in Chan |-> 0] /\ rem = [c \in Chan |-> 0] /\ fl = [c \in Chan |-> 0]
    /\ txIn = 0 /\ idle = 0 /\ res = [c \in Chan |-> 0] /\ age = [c \in Chan |-> 0]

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
    /\ res \in [Chan -> 0..(Dep + 1)] /\ age \in [Chan -> 0..Hgap]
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
    /\ Counter /\ J1D /\ J2D

IndSpec == IndInit /\ [][Next]_vars
=============================================================================
