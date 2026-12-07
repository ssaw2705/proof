------------------------------- MODULE CQ5 -------------------------------
(***************************************************************************)
(* Variant of models/ClaimQueueCommit.tla (01/12/2026). Differences:        *)
(*  1. Reserve (the gate) binds (N) only; (K) and (T) bind at Commit. A     *)
(*     running request may be cancelled at any time (Cancel).               *)
(*  2. DBF counts committed fees of other channels only (Q_t of 09          *)
(*     section 1.3); reservations count in (N) only.                        *)
(*  3. The reaction bound Delta is per channel: an idle worker leaves an    *)
(*     urgent channel waiting at most Delta ticks, counted from the later   *)
(*     of "channel becomes urgent" and "worker becomes idle" (Lemma 5-Delta *)
(*     of 09, version of 01/12/2026).                                       *)
(*  4. Observation delay Tau(c) and withdraw delay Dc(c) may differ between *)
(*     channels (Lemma 5', Corollary 5.4).                                  *)
(* Everything else is as in ClaimQueueCommit.tla: urgent rows first, lazy   *)
(* for rows that are not urgent, durable target, deposits allowed.          *)
(***************************************************************************)
EXTENDS Integers, FiniteSets

CONSTANTS
    NChan, Dep, Lmax, M, B, Late,
    DA, DB,         \* withdraw delay of channel 1, of the others
    TauA, TauB,     \* observation delay of channel 1, of the others
    Delta, TwoStep, Hgap,
    Lchk,           \* the L used by (T) and (N)
    Bind,           \* (K), (T) hold at the commit
    GateN,          \* the gate binds (N)
    TauN            \* the tau_obs used by (N)

Chan == 1..NChan
Dc(c) == IF c = 1 THEN DA ELSE DB
Tau(c) == IF c = 1 THEN TauA ELSE TauB
Max(a, b) == IF a >= b THEN a ELSE b
Min(a, b) == IF a <= b THEN a ELSE b
Dmin == Min(DA, DB)
Dmax == Max(DA, DB)
CeilDiv(a, b) == (a + b - 1) \div b
Inf == Dmax + Late + 1

VARIABLES bal, ch, tc, w, rem, fl, txIn, wait, res, age
vars == <<bal, ch, tc, w, rem, fl, txIn, wait, res, age>>

InFlight == \E c \in Chan : fl[c] > 0
Busy == IF InFlight THEN 1 ELSE 0
WVis(c) == w[c] > 0 /\ rem[c] <= Dc(c) - Tau(c)      \* the server has seen the withdrawal

-----------------------------------------------------------------------------
(* Committed view: queue, keys, worker *)

Pending(c) == ch[c] > Max(tc[c], fl[c])
Exposed(c) == Pending(c) /\ w[c] > 0 /\ ch[c] > bal[c] - w[c]
Unsafe(c) == WVis(c) /\ Exposed(c)
Key(c) == IF Unsafe(c) THEN rem[c] ELSE Inf
Before(x, y) == Key(x) < Key(y) \/ (Key(x) = Key(y) /\ x < y)
Limit(c) == IF WVis(c) /\ Lmax > rem[c] - M THEN bal[c] - w[c] ELSE bal[c]
Target(c) == Min(ch[c], Limit(c))
Cands == {c \in Chan : Target(c) > tc[c]}
Urgent(c) == c \in Cands /\ Key(c) < Inf
MinOf(S) == CHOOSE x \in S : \A y \in S : x = y \/ Before(x, y)
RECURSIVE FirstK(_, _)
FirstK(S, k) == IF k = 0 \/ S = {} THEN {}
                ELSE LET m == MinOf(S) IN {m} \cup FirstK(S \ {m}, k - 1)

-----------------------------------------------------------------------------
(* Admission *)

UFin(c) == ch[c] > tc[c] \/ res[c] > 0
NDep == Cardinality({c \in Chan : UFin(c)})
Nmax == LET s == Dmin - TauN - M - Lchk IN IF s <= 0 THEN 0 ELSE B * (s \div Lchk)
BeforeAt(k, x, y) == k < Key(y) \/ (k = Key(y) /\ x < y)
TrAt(k, c) == {x \in Chan \ {c} : Key(x) < Inf /\ (Key(x) < k \/ (Key(x) = k /\ x < c))}
Tr(y) == {x \in Chan : Key(x) < Inf /\ Before(x, y)}
DbfOK(c) ==                                          \* 09 section 4, both conditions, on committed fees
    /\ Lchk * (Busy + CeilDiv(Cardinality(TrAt(rem[c], c) \cup {c}), B)) + M < rem[c]
    /\ \A y \in Chan \ {c} :
         (Key(y) < Inf /\ BeforeAt(rem[c], c, y)) =>
            Lchk * (Busy + CeilDiv(Cardinality(Tr(y) \cup {y, c}), B)) + M < rem[y]
AccK(c, b) == b <= bal[c]
AccT(c, b) == WVis(c) => (b <= bal[c] - w[c] \/ DbfOK(c))
AccN(c) == ~GateN \/ UFin(c) \/ NDep + 1 <= Nmax

Accept(c) ==                                         \* one-step request
    /\ ~TwoStep
    /\ AccK(c, ch[c] + 1) /\ AccT(c, ch[c] + 1) /\ AccN(c)
    /\ ch' = [ch EXCEPT ![c] = @ + 1]
    /\ UNCHANGED <<bal, tc, w, rem, fl, txIn, res, age>>

Reserve(c) ==                                        \* the gate: (N) only
    /\ TwoStep
    /\ res[c] = 0 /\ ch[c] < Dep
    /\ AccN(c)
    /\ res' = [res EXCEPT ![c] = ch[c] + 1]
    /\ age' = [age EXCEPT ![c] = 0]
    /\ UNCHANGED <<bal, ch, tc, w, rem, fl, txIn>>

CommitOK(c) == Bind => AccK(c, res[c]) /\ AccT(c, res[c])

Commit(c) ==
    /\ res[c] > 0 /\ CommitOK(c)
    /\ (~Bind) => res[c] <= bal[c]
    /\ ch' = [ch EXCEPT ![c] = res[c]]
    /\ res' = [res EXCEPT ![c] = 0]
    /\ age' = [age EXCEPT ![c] = 0]
    /\ UNCHANGED <<bal, tc, w, rem, fl, txIn>>

Cancel(c) ==                                         \* refused at the commit, cancelled, or dead
    /\ res[c] > 0
    /\ res' = [res EXCEPT ![c] = 0]
    /\ age' = [age EXCEPT ![c] = 0]
    /\ UNCHANGED <<bal, ch, tc, w, rem, fl, txIn>>

-----------------------------------------------------------------------------
(* Payer, worker, time *)

Initiate(c) ==
    /\ w[c] = 0 /\ bal[c] - tc[c] >= 1
    /\ \E a \in 1..(bal[c] - tc[c]) : w' = [w EXCEPT ![c] = a]
    /\ rem' = [rem EXCEPT ![c] = Dc(c)]
    /\ UNCHANGED <<bal, ch, tc, fl, txIn, res, age>>

Finalize(c) ==
    /\ w[c] > 0 /\ rem[c] <= 0
    /\ bal' = [bal EXCEPT ![c] = @ - Min(w[c], bal[c] - tc[c])]
    /\ w' = [w EXCEPT ![c] = 0]
    /\ rem' = [rem EXCEPT ![c] = 0]
    /\ UNCHANGED <<ch, tc, fl, txIn, res, age>>

Deposit(c) ==
    /\ bal[c] < Dep
    /\ bal' = [bal EXCEPT ![c] = @ + 1]
    /\ UNCHANGED <<ch, tc, w, rem, fl, txIn, res, age>>

Submit ==
    /\ ~InFlight /\ Cands # {}
    /\ LET S == FirstK(Cands, B)
       IN fl' = [c \in Chan |-> IF c \in S THEN Target(c) ELSE 0]
    /\ txIn' = Lmax
    /\ UNCHANGED <<bal, ch, tc, w, rem, res, age>>

Land ==
    /\ InFlight
    /\ tc' = [c \in Chan |-> Max(tc[c], fl[c])]
    /\ fl' = [c \in Chan |-> 0]
    /\ txIn' = 0
    /\ UNCHANGED <<bal, ch, w, rem, res, age>>

\* Time is blocked by rows the worker can still send (Urgent), so a row that missed its deadline does not block it.
Tick ==
    /\ InFlight => txIn >= 1                                           \* G4
    /\ ~InFlight => \A c \in Chan : Urgent(c) => wait[c] < Delta       \* bounded reaction, per channel
    /\ \A c \in Chan : w[c] > 0 => rem[c] > -Late
    /\ \A c \in Chan : res[c] > 0 => age[c] < Hgap
    /\ rem' = [c \in Chan |-> IF w[c] > 0 THEN rem[c] - 1 ELSE 0]
    /\ txIn' = IF InFlight THEN txIn - 1 ELSE 0
    /\ age' = [c \in Chan |-> IF res[c] > 0 THEN age[c] + 1 ELSE 0]
    /\ UNCHANGED <<bal, ch, tc, w, fl, res>>

Step == \/ \E c \in Chan : \/ Accept(c) \/ Reserve(c) \/ Commit(c) \/ Cancel(c)
                           \/ Initiate(c) \/ Finalize(c) \/ Deposit(c)
        \/ Submit \/ Land

\* The clock of c is 0 unless the worker is idle and c is urgent before and after the step.
Next == \/ /\ Step
           /\ wait' = [c \in Chan |-> IF ~InFlight' /\ Urgent(c)' /\ Urgent(c) /\ ~InFlight THEN wait[c] ELSE 0]
        \/ /\ Tick
           /\ wait' = [c \in Chan |-> IF ~InFlight /\ Urgent(c) /\ Urgent(c)' THEN wait[c] + 1 ELSE 0]

Init ==
    /\ bal = [c \in Chan |-> Dep] /\ ch = [c \in Chan |-> 0] /\ tc = [c \in Chan |-> 0]
    /\ w = [c \in Chan |-> 0] /\ rem = [c \in Chan |-> 0] /\ fl = [c \in Chan |-> 0]
    /\ txIn = 0 /\ wait = [c \in Chan |-> 0] /\ res = [c \in Chan |-> 0] /\ age = [c \in Chan |-> 0]

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
P2 == \A c \in Chan : (w[c] > 0 /\ rem[c] < M) => ch[c] <= Max(bal[c] - w[c], tc[c])
Covered == \A c \in Chan : ch[c] <= bal[c] \/ ch[c] <= tc[c]
Counter == GateN => NDep <= Nmax
Lam(c) == IF InFlight THEN txIn ELSE -wait[c]
A(c) == {x \in Chan : Unsafe(x) /\ (Key(x) < Key(c) \/ (Key(x) = Key(c) /\ x <= c))}
J1D == \A c \in Chan : Unsafe(c) => Lam(c) + Lchk * CeilDiv(Cardinality(A(c)), B) <= rem[c] - M
J2D == \A c \in Chan :
         (w[c] > 0 /\ fl[c] > 0 /\ fl[c] > Max(bal[c] - w[c], tc[c])) => txIn <= rem[c] - M
\* Hypothesis actually used: no urgent row waits more than Delta.
WaitOK == \A c \in Chan : wait[c] <= Delta

\* Witnesses (expected to be violated): the model reaches the situations of interest.
NoExposedPaid == ~ \E c \in Chan : w[c] > 0 /\ fl[c] > Max(bal[c] - w[c], tc[c])
NoRefused == ~ \E c \in Chan : res[c] > 0 /\ ~(AccK(c, res[c]) /\ AccT(c, res[c]))

-----------------------------------------------------------------------------
(* Inductiveness, one-step requests (TwoStep = FALSE) *)

Consistent ==
    /\ \A c \in Chan :
         /\ tc[c] <= ch[c] /\ ch[c] <= bal[c] /\ w[c] <= bal[c]
         /\ (w[c] = 0) => rem[c] = 0
         /\ (fl[c] > 0) => (fl[c] > tc[c] /\ fl[c] <= ch[c])
         /\ rem[c] <= Dc(c)
         /\ wait[c] \in 0..Delta
         /\ (wait[c] > 0) => (Urgent(c) /\ ~InFlight)
    /\ txIn \in 0..Lmax
    /\ ~InFlight => txIn = 0
IndInv == Consistent /\ Counter /\ J1D /\ J2D

IndInit ==
    /\ bal \in [Chan -> 0..Dep]
    /\ ch \in [Chan -> 0..Dep]
    /\ \A c \in Chan : ch[c] <= bal[c]
    /\ tc \in [Chan -> 0..Dep]
    /\ \A c \in Chan : tc[c] <= ch[c]
    /\ w \in [Chan -> 0..Dep]
    /\ \A c \in Chan : w[c] <= bal[c]
    /\ rem \in [Chan -> -Late..Dmax]
    /\ \A c \in Chan : (w[c] = 0 => rem[c] = 0) /\ rem[c] <= Dc(c)
    /\ fl \in [Chan -> 0..Dep]
    /\ \A c \in Chan : fl[c] = 0 \/ (fl[c] > tc[c] /\ fl[c] <= ch[c])
    /\ txIn \in 0..Lmax
    /\ ~InFlight => txIn = 0
    /\ res = [c \in Chan |-> 0]
    /\ age = [c \in Chan |-> 0]
    /\ Counter /\ J2D
    /\ wait \in [Chan -> 0..Delta]
    /\ \A c \in Chan : (wait[c] > 0) => (Urgent(c) /\ ~InFlight)
    /\ J1D

IndSpec == IndInit /\ [][Next]_vars
=============================================================================
