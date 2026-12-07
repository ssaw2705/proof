---------------------------- MODULE BatchSettlement ----------------------------
(***************************************************************************)
(* WP2: finite model of x402 batch settlement (EVM binding).               *)
(*                                                                         *)
(* Purpose: check, at small sizes, whether the rule set of                 *)
(* docs/research/02_theory_and_security_rules.md (sections 4-5)            *)
(*   (a) is sufficient: no accepted fee of class F/S/R is lost, every      *)
(*       withdrawing channel is claimed before d - m, and class-X exposure *)
(*       stays within the caps of B-SR2 (properties P2, P3, P4);           *)
(*   (b) is non-redundant: switching off one rule yields a counterexample. *)
(*                                                                         *)
(* Abstractions (see models/README.md):                                    *)
(*   - discrete time; one tick = one block; price p = 1 per request;       *)
(*   - one claim worker that submits eagerly (it never idles while it has  *)
(*     something to claim); a claim is final when it lands (k = 0);        *)
(*   - a request handler finishes within the tick in which it starts; with *)
(*     CONCURRENT the worker and other channels may act between its check  *)
(*     (Begin) and its commit (Commit);                                    *)
(*   - class X_ctx: the payer's validator passes every simulation and      *)
(*     fails every real execution (deterministic a9, as in D8).            *)
(*                                                                         *)
(* A finite model without counterexamples is NOT a proof (WP2b).           *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, Sequences

CONSTANTS
    NChan,        \* channels are 1..NChan; the id is also the SDK listing order
    XtxSet,       \* class X_tx: PA = 0, signature revocable by one payer tx (a3, a10)
    XctxSet,      \* class X_ctx: PA = 0, context-dependent validator (a9)
    Dep,          \* initial deposit per channel (channels 2..NChan)
    Dep1,         \* initial deposit of channel 1 (lets one channel be served many times)
    D,            \* withdrawDelay, uniform for all channels
    Lmax,         \* G4: a submitted claim lands within Lmax ticks
    TauObs,       \* the server sees WithdrawInitiated TauObs ticks after it happens
    M,            \* safety margin m
    B,            \* rows per claim transaction
    Hmax,         \* time horizon
    Rmax,         \* max requests per channel (channels 2..NChan)
    Rmax1,        \* max requests of channel 1
    Wmax,         \* max withdrawals per channel
    Cap, GammaX,  \* B-SR2: caps on U_fin per class-X channel and in total
    Kq,           \* attributed failures before quarantine (E2, E3)
    Rho,          \* rows one channel may need in the claim queue (1 or 2)
    XReserve,     \* claim slots per deadline window reserved for class-X failures
    ModeX,        \* B-SR2 mode for class X: "CAP" or "REJECT"
    EnvFailFrom, EnvFailTo, \* worker outage window if "ENVFAIL" (violates G4)
    LateLand,     \* if "LATELAND": a submitted claim may land up to LateLand ticks after Lmax (violates G4)
    Rules,        \* enabled rules, subset of RuleNames
    Features      \* enabled environment and adversary behaviours, subset of FeatureNames

RuleNames == {"SR2", "SR3", "SR4a", "SR4dbf", "SR4b", "SR5", "SR6", "SR8", "SR10", "SR12",
              "SR12r", "SR15", "SR16", "SR17", "EDF", "EDFu", "XLOW", "DBFR", "BIND"}
FeatureNames == {"WITHDRAW", "REVOKE", "DEPOSIT_PENDING", "CRASH", "ROLLBACK",
                 "REFUND", "CONCURRENT", "ENVFAIL", "LATELAND"}

ASSUME Rules \subseteq RuleNames /\ Features \subseteq FeatureNames
ASSUME XtxSet \cap XctxSet = {} /\ ModeX \in {"CAP", "REJECT"}

Chan  == 1..NChan
XChan == XtxSet \cup XctxSet
FChan == Chan \ XChan
IsX(c) == c \in XChan
On(r)   == r \in Rules
Feat(f) == f \in Features
DepOf(c)  == IF c = 1 THEN Dep1 ELSE Dep
RmaxOf(c) == IF c = 1 THEN Rmax1 ELSE Rmax
Pos == 1..((IF Dep1 > Dep THEN Dep1 ELSE Dep) + 1)   \* cumulative positions of obligations
Inf == Hmax + D + 1
Max(a, b) == IF a > b THEN a ELSE b
Min(a, b) == IF a < b THEN a ELSE b
CeilDiv(a, b) == (a + b - 1) \div b
NoTx == [rows |-> {}, landAt |-> 0]

VARIABLES
    now,                 \* block timestamp
    bal, tc,             \* on-chain balance and totalClaimed
    wAmt, wAt, wCount,   \* pending withdrawal (wAmt = 0: none), its start, count so far
    pend, pendUsed,      \* unconfirmed deposit of 1 (G2559-like), used once per channel
    sigOK,               \* class X_tx: signature still valid at execution
    chV, chD,            \* server's chargedCumulativeAmount: current and durable
    st,                  \* st[c][b]: "NONE" | "OPEN" (accepted, unpaid) | "PAID"
    lost,                \* obligations lost for causes other than class-X signatures
    forf,                \* obligations forfeited by a store rollback (f3, outside G1)
    reqs,                \* requests accepted per channel
    infl,                \* in-flight requests: bases read at Begin (CONCURRENT only)
    refundAmt, refundUsed,
    crashed, snap, snapTaken, rolled,
    quar, rowFail, failCount,
    tx,                  \* claim transaction in flight, or NoTx
    resync               \* B-SR12: recovered with a claim in flight; serve only after it lands

vars == <<now, bal, tc, wAmt, wAt, wCount, pend, pendUsed, sigOK, chV, chD, st, lost,
          forf, reqs, infl, refundAmt, refundUsed, crashed, snap, snapTaken, rolled,
          quar, rowFail, failCount, tx, resync>>

-----------------------------------------------------------------------------
(* Derived quantities *)

OpenPos(c) == {b \in Pos : st[c][b] = "OPEN"}
U(c) == Cardinality(OpenPos(c)) + Len(infl[c])          \* U_fin, counts running requests

RECURSIVE SumU(_)
SumU(S) == IF S = {} THEN 0 ELSE LET x == CHOOSE y \in S : TRUE IN U(x) + SumU(S \ {x})

NDep == Cardinality({c \in Chan : U(c) > 0})
\* Lemma DK-L capacity: N_max = B * floor((D - tau_obs - m - L_max - reserved) / L_max)
Nmax == LET s == D - TauObs - M - Lmax - XReserve * Lmax
        IN  IF s <= 0 THEN 0 ELSE B * (s \div Lmax)

WVis(c) == wAmt[c] > 0 /\ now >= wAt[c] + TauObs        \* withdrawal visible to server
Dl(c)   == wAt[c] + D                                    \* earliest finalizeWithdraw

\* Worker order: earliest visible deadline first (EDF), ties and the SDK order by id.
\* EDFu (WP2 refinement): a channel whose open fees all lie in bal - w is already safe from its
\* withdrawal, so its row gets no deadline priority and cannot starve channels that need it.
Unsafe(c) == chV[c] > bal[c] - wAmt[c]
\* XLOW (WP2 refinement after run XC-DU-E3): class-X rows never get deadline priority.
Prio(c) == IF On("XLOW") /\ IsX(c) THEN Inf
           ELSE IF On("EDF") /\ WVis(c) /\ (~On("EDFu") \/ Unsafe(c)) THEN Dl(c) ELSE Inf
Before(x, y) == Prio(x) < Prio(y) \/ (Prio(x) = Prio(y) /\ x < y)
MinOf(S) == CHOOSE x \in S : \A y \in S : x = y \/ Before(x, y)
RECURSIVE FirstK(_, _)
FirstK(S, k) == IF k = 0 \/ S = {} THEN {}
                ELSE LET m == MinOf(S) IN {m} \cup FirstK(S \ {m}, k - 1)

\* B-SR16: durable claim target (never above what survives a finalize that may land first).
\* Cap the target when the claim may land AFTER d - m, as in 03 section 7.4. (WP2 note: the
\* first version of this model used "at or after d - m"; together with DK-L, which only
\* guarantees landing no later than d - m, that capped claims landing exactly at d - m and
\* produced a spurious loss in run R1-DU. The threshold here must match DK-L's bound.)
Limit(c)  == IF WVis(c) /\ now + Lmax > Dl(c) - M THEN bal[c] - wAmt[c] ELSE bal[c]
Target(c) == IF On("SR16") THEN Min(chV[c], Limit(c)) ELSE chV[c]

ClaimRows == {c \in Chan : ~quar[c] /\ Target(c) > tc[c]}
SimFailSig(c) == c \in XtxSet /\ ~sigOK[c]               \* X_ctx passes simulation
SimFailBal(c) == Target(c) > bal[c]
SimOK == {c \in ClaimRows : ~SimFailSig(c) /\ ~SimFailBal(c)}
NeedQuar == IF On("SR10") THEN {c \in ClaimRows : SimFailSig(c)} ELSE {}

\* Rows of the next claim transaction.
\*   SR10 off: SDK pipeline, first B rows, no per-row simulation (D2 (i)-(iii)).
\*   SR10 on : E1, rows failing per-row simulation are dropped.
\*   SR15    : E2, a class-X row always travels alone; as in the CM-E2 pseudo-code
\*             (03, section 7.4) the shared batch of class-F rows goes first.
\*   XLOW    : a transaction that carries a PA != 0 row with deadline priority (urgent row)
\*             carries no class-X row; the class-X row waits (WP2 run XC-DU-E3).
Cands == IF On("SR10") THEN SimOK ELSE ClaimRows
BuildRows ==
    IF On("SR10") /\ On("SR15")
    THEN LET fRows == {c \in SimOK : ~IsX(c)}
             xRows == {c \in SimOK : IsX(c)}
         IN  IF fRows # {} THEN FirstK(fRows, B)
             ELSE IF xRows # {} THEN {MinOf(xRows)} ELSE {}
    ELSE LET first  == FirstK(Cands, B)
             urgent == {c \in first : ~IsX(c) /\ Prio(c) < Inf}
         IN  IF On("XLOW") /\ urgent # {} THEN FirstK({c \in Cands : ~IsX(c)}, B) ELSE first

WorkerBlocked == Feat("ENVFAIL") /\ now >= EnvFailFrom /\ now <= EnvFailTo
WorkerMustAct == tx = NoTx /\ ~WorkerBlocked /\ (BuildRows # {} \/ NeedQuar # {})
SigExecOK(c) == IF c \in XctxSet THEN FALSE ELSE IF c \in XtxSet THEN sigOK[c] ELSE TRUE

\* B-SR4(a): upper bound on the time for a new row of c to land, from the current queue.
\* B-SR12 as in the CM-1 gate (03, section 6.4): the baseline used to accept a request is
\* max(ch, tc) at every acceptance. "SR12r" is the narrower reading of the 02 statement
\* (resync only when the store is recovered); WP2 run S-SR12r shows why it is not enough.
Base(c) == IF On("SR12") THEN Max(chV[c], tc[c]) ELSE chV[c]
Recovered(x, c) == IF On("SR12") \/ On("SR12r") THEN Max(x, tc[c]) ELSE x

Busy == IF tx # NoTx THEN 1 ELSE 0
Ahead(c) == {x \in Chan : ~quar[x] /\ U(x) > 0 /\ Before(x, c)} \cup {c}
Lhat(c) == Lmax * (Busy + CeilDiv(Cardinality(Ahead(c)), B))

\* SR4dbf (WP2 refinement of B-SR4(a)): a fee accepted in time mode makes c unsafe, so c's
\* row moves to priority d(c). The new row must keep c and every channel y that has a finite
\* priority behind that position on time (demand-bound check over the current queue).
BeforeAt(p, x, y) == p < Prio(y) \/ (p = Prio(y) /\ x < y)        \* x with priority p before y
AheadAt(p, c) == {x \in Chan : ~quar[x] /\ U(x) > 0 /\ x # c /\
                     (Prio(x) < p \/ (Prio(x) = p /\ x < c))} \cup {c}
\* DBFR (alternative to XLOW): the check also reserves XReserve failed-transaction slots.
Rsv == IF On("DBFR") THEN XReserve ELSE 0
LhatSelf(c) == Lmax * (Busy + Rsv + CeilDiv(Cardinality(AheadAt(Dl(c), c)), B))
LhatWith(y, c) == Lmax * (Busy + Rsv + CeilDiv(Cardinality(Ahead(y) \cup {c}), B))
DbfOK(c) ==
    /\ now + LhatSelf(c) + M < Dl(c)
    /\ \A y \in Chan \ {c} :
           (Prio(y) < Inf /\ ~quar[y] /\ U(y) > 0 /\ BeforeAt(Dl(c), c, y))
               => now + LhatWith(y, c) + M < Dl(y)

-----------------------------------------------------------------------------
(* Acceptance predicate Acc (02, section 4.2), rule by rule *)

BalView(c) == bal[c] + (IF On("SR5") THEN 0 ELSE pend[c])           \* B-SR5
AccK(c, b) == b <= BalView(c)          \* clause K: SDK verify checks v <= balance
AccT(c, b) ==                          \* clause T
    WVis(c) =>
        \/ ~On("SR3") /\ ~On("SR4a") /\ ~On("SR4dbf")
        \/ On("SR3") /\ b <= BalView(c) - wAmt[c]                    \* B-SR3, amount mode
        \/ On("SR4a") /\ now + Lhat(c) + M < Dl(c)                   \* B-SR4(a), time mode
        \/ On("SR4dbf") /\ DbfOK(c)                                  \* demand-bound variant

Acc(c) ==
    LET base    == Base(c)
        b       == base + 1
    IN  /\ reqs[c] < RmaxOf(c)
        /\ base >= tc[c]          \* SDK client refuses a server baseline below totalClaimed
        /\ AccK(c, b)
        /\ ~resync                \* B-SR12: in-flight claims reconciled before serving
        /\ ~quar[c]
        /\ (IsX(c) /\ On("SR2")) =>                                  \* B-SR2, clause V
               (ModeX = "CAP" /\ U(c) + 1 <= Cap /\ SumU(XChan) + 1 <= GammaX)
        /\ AccT(c, b)
        /\ (On("SR4b") /\ U(c) = 0) => Rho * (NDep + 1) <= Nmax     \* B-SR4(b), clause N

\* A new obligation on position b; a position already OPEN or PAID cannot pay twice.
AddObl(c, b) ==
    IF st[c][b] \in {"OPEN", "PAID"}
    THEN /\ lost' = [lost EXCEPT ![c] = @ + 1]
         /\ st' = st
    ELSE /\ st' = [st EXCEPT ![c][b] = "OPEN"]
         /\ lost' = lost

-----------------------------------------------------------------------------
(* Requests *)

\* Atomic request: check, serve, commit (and persist if B-SR6) in one step.
Serve(c) ==
    /\ ~Feat("CONCURRENT")
    /\ ~(On("SR8") /\ refundAmt[c] > 0)
    /\ Acc(c)
    /\ AddObl(c, Base(c) + 1)
    /\ chV' = [chV EXCEPT ![c] = Base(c) + 1]
    /\ chD' = IF On("SR6") THEN [chD EXCEPT ![c] = Base(c) + 1] ELSE chD    \* B-SR6
    /\ reqs' = [reqs EXCEPT ![c] = @ + 1]
    /\ UNCHANGED <<now, bal, tc, wAmt, wAt, wCount, pend, pendUsed, sigOK, forf, infl,
                   refundAmt, refundUsed, crashed, snap, snapTaken, rolled, quar, rowFail,
                   failCount, tx, resync>>

\* Two-phase request (CONCURRENT): B-SR8 serializes requests per channel.
Begin(c) ==
    /\ Feat("CONCURRENT")
    /\ Len(infl[c]) < 2
    /\ On("SR8") => (Len(infl[c]) = 0 /\ refundAmt[c] = 0)
    /\ Acc(c)
    /\ infl' = [infl EXCEPT ![c] = Append(@, Base(c))]
    /\ reqs' = [reqs EXCEPT ![c] = @ + 1]
    /\ UNCHANGED <<now, bal, tc, wAmt, wAt, wCount, pend, pendUsed, sigOK, chV, chD, st,
                   lost, forf, refundAmt, refundUsed, crashed, snap, snapTaken, rolled,
                   quar, rowFail, failCount, tx, resync>>

\* BIND: rule (T) of 09 section 2, "the check and the queue update are one atomic step". The queue is
\* updated when the fee is committed (chV grows), so K and T must hold at the commit; the check at Begin
\* is then only an early filter. N and V need no second check: U counts the request from Begin on.
\* Without BIND (the model before 30/11/2026) the checks of Begin are not repeated.
CommitOK(c) == On("BIND") => LET b == Head(infl[c]) + 1 IN AccK(c, b) /\ AccT(c, b)

Commit(c) ==
    /\ infl[c] # <<>>
    /\ CommitOK(c)
    /\ LET b == Head(infl[c]) + 1 IN
         /\ AddObl(c, b)
         /\ chV' = [chV EXCEPT ![c] = Max(@, b)]
         /\ chD' = IF On("SR6") THEN [chD EXCEPT ![c] = Max(chV[c], b)] ELSE chD
    /\ infl' = [infl EXCEPT ![c] = Tail(@)]
    /\ UNCHANGED <<now, bal, tc, wAmt, wAt, wCount, pend, pendUsed, sigOK, forf, reqs,
                   refundAmt, refundUsed, crashed, snap, snapTaken, rolled, quar, rowFail,
                   failCount, tx, resync>>

\* The request fails at the commit: nothing is recorded and no response leaves the server.
RefuseCommit(c) ==
    /\ infl[c] # <<>>
    /\ ~CommitOK(c)
    /\ infl' = [infl EXCEPT ![c] = Tail(@)]
    /\ UNCHANGED <<now, bal, tc, wAmt, wAt, wCount, pend, pendUsed, sigOK, chV, chD, st, lost, forf, reqs,
                   refundAmt, refundUsed, crashed, snap, snapTaken, rolled, quar, rowFail, failCount, tx, resync>>

-----------------------------------------------------------------------------
(* Server refund of an idle channel (class S): returns bal - ch from the store *)

RefundSel(c) ==
    /\ Feat("REFUND") /\ ~refundUsed[c] /\ wAmt[c] = 0 /\ infl[c] = <<>>
    /\ ~resync                                 \* B-SR12: reconcile before any store-based action
    /\ bal[c] > chV[c]
    /\ refundUsed' = [refundUsed EXCEPT ![c] = TRUE]
    /\ IF On("SR8")                       \* B-SR8: refund inside the channel lock
       THEN /\ bal' = [bal EXCEPT ![c] = chV[c]]
            /\ refundAmt' = refundAmt
       ELSE /\ refundAmt' = [refundAmt EXCEPT ![c] = bal[c] - chV[c]]
            /\ bal' = bal
    /\ UNCHANGED <<now, tc, wAmt, wAt, wCount, pend, pendUsed, sigOK, chV, chD, st, lost,
                   forf, reqs, infl, crashed, snap, snapTaken, rolled, quar, rowFail,
                   failCount, tx, resync>>

\* Abstraction: a refund that meets a pending withdrawal is dropped.
RefundExec(c) ==
    /\ refundAmt[c] > 0
    /\ bal' = IF wAmt[c] = 0 /\ refundAmt[c] <= bal[c] - tc[c]
              THEN [bal EXCEPT ![c] = @ - refundAmt[c]] ELSE bal
    /\ refundAmt' = [refundAmt EXCEPT ![c] = 0]
    /\ UNCHANGED <<now, tc, wAmt, wAt, wCount, pend, pendUsed, sigOK, chV, chD, st, lost,
                   forf, reqs, infl, refundUsed, crashed, snap, snapTaken, rolled, quar,
                   rowFail, failCount, tx, resync>>

-----------------------------------------------------------------------------
(* Payer and adversary actions *)

DepPend(c) ==
    /\ Feat("DEPOSIT_PENDING") /\ ~pendUsed[c]
    /\ pend' = [pend EXCEPT ![c] = 1]
    /\ pendUsed' = [pendUsed EXCEPT ![c] = TRUE]
    /\ UNCHANGED <<now, bal, tc, wAmt, wAt, wCount, sigOK, chV, chD, st, lost, forf, reqs,
                   infl, refundAmt, refundUsed, crashed, snap, snapTaken, rolled, quar,
                   rowFail, failCount, tx, resync>>

DepConfirm(c) ==
    /\ pend[c] = 1
    /\ bal' = [bal EXCEPT ![c] = @ + 1]
    /\ pend' = [pend EXCEPT ![c] = 0]
    /\ UNCHANGED <<now, tc, wAmt, wAt, wCount, pendUsed, sigOK, chV, chD, st, lost, forf,
                   reqs, infl, refundAmt, refundUsed, crashed, snap, snapTaken, rolled,
                   quar, rowFail, failCount, tx, resync>>

DepDrop(c) ==
    /\ pend[c] = 1
    /\ pend' = [pend EXCEPT ![c] = 0]
    /\ UNCHANGED <<now, bal, tc, wAmt, wAt, wCount, pendUsed, sigOK, chV, chD, st, lost,
                   forf, reqs, infl, refundAmt, refundUsed, crashed, snap, snapTaken,
                   rolled, quar, rowFail, failCount, tx, resync>>

\* a1: initiateWithdraw(w), w <= balance - totalClaimed, at most one pending
Initiate(c) ==
    /\ Feat("WITHDRAW") /\ wAmt[c] = 0 /\ wCount[c] < Wmax /\ bal[c] - tc[c] >= 1
    /\ \E w \in 1..(bal[c] - tc[c]) : wAmt' = [wAmt EXCEPT ![c] = w]
    /\ wAt' = [wAt EXCEPT ![c] = now]
    /\ wCount' = [wCount EXCEPT ![c] = @ + 1]
    /\ UNCHANGED <<now, bal, tc, pend, pendUsed, sigOK, chV, chD, st, lost, forf, reqs,
                   infl, refundAmt, refundUsed, crashed, snap, snapTaken, rolled, quar,
                   rowFail, failCount, tx, resync>>

\* a2: finalizeWithdraw pays min(w, balance - totalClaimed) at execution time
Finalize(c) ==
    /\ wAmt[c] > 0 /\ now >= Dl(c)
    /\ bal' = [bal EXCEPT ![c] = @ - Min(wAmt[c], bal[c] - tc[c])]
    /\ wAmt' = [wAmt EXCEPT ![c] = 0]
    /\ UNCHANGED <<now, tc, wAt, wCount, pend, pendUsed, sigOK, chV, chD, st, lost, forf,
                   reqs, infl, refundAmt, refundUsed, crashed, snap, snapTaken, rolled,
                   quar, rowFail, failCount, tx, resync>>

\* a3 / a10: the payer makes the voucher signature invalid (class X_tx)
Revoke(c) ==
    /\ Feat("REVOKE") /\ c \in XtxSet /\ sigOK[c]
    /\ sigOK' = [sigOK EXCEPT ![c] = FALSE]
    /\ UNCHANGED <<now, bal, tc, wAmt, wAt, wCount, pend, pendUsed, chV, chD, st, lost,
                   forf, reqs, infl, refundAmt, refundUsed, crashed, snap, snapTaken,
                   rolled, quar, rowFail, failCount, tx, resync>>

-----------------------------------------------------------------------------
(* Server faults: f1 crash, f3 store rollback; B-SR12 recovery *)

Persist(c) ==
    /\ ~On("SR6") /\ (Feat("CRASH") \/ Feat("ROLLBACK")) /\ chD[c] < chV[c]
    /\ chD' = [chD EXCEPT ![c] = chV[c]]
    /\ UNCHANGED <<now, bal, tc, wAmt, wAt, wCount, pend, pendUsed, sigOK, chV, st, lost,
                   forf, reqs, infl, refundAmt, refundUsed, crashed, snap, snapTaken,
                   rolled, quar, rowFail, failCount, tx, resync>>

Crash ==
    /\ Feat("CRASH") /\ ~crashed
    /\ LET lp(c)  == {b \in OpenPos(c) : b > chD[c]}            \* evidence never persisted
           rec(c) == Recovered(chD[c], c)
       IN  /\ lost' = [c \in Chan |-> lost[c] + Cardinality(lp(c))]
           /\ st' = [c \in Chan |-> [b \in Pos |-> IF b \in lp(c) THEN "NONE" ELSE st[c][b]]]
           /\ chV' = [c \in Chan |-> rec(c)]
           /\ chD' = [c \in Chan |-> rec(c)]
    /\ crashed' = TRUE
    /\ infl' = [c \in Chan |-> <<>>]
    /\ resync' = (On("SR12") /\ tx # NoTx)
    /\ UNCHANGED <<now, bal, tc, wAmt, wAt, wCount, pend, pendUsed, sigOK, forf, reqs,
                   refundAmt, refundUsed, snap, snapTaken, rolled, quar, rowFail,
                   failCount, tx>>

Snap ==
    /\ Feat("ROLLBACK") /\ ~snapTaken
    /\ snap' = chD
    /\ snapTaken' = TRUE
    /\ UNCHANGED <<now, bal, tc, wAmt, wAt, wCount, pend, pendUsed, sigOK, chV, chD, st,
                   lost, forf, reqs, infl, refundAmt, refundUsed, crashed, rolled, quar,
                   rowFail, failCount, tx, resync>>

Rollback ==
    /\ snapTaken /\ ~rolled
    /\ LET rec(c) == Recovered(snap[c], c)
           fp(c)  == {b \in OpenPos(c) : b > rec(c)}
       IN  /\ forf' = [c \in Chan |-> forf[c] + Cardinality(fp(c))]
           /\ st' = [c \in Chan |-> [b \in Pos |-> IF b \in fp(c) THEN "NONE" ELSE st[c][b]]]
           /\ chV' = [c \in Chan |-> rec(c)]
           /\ chD' = [c \in Chan |-> rec(c)]
    /\ rolled' = TRUE
    /\ infl' = [c \in Chan |-> <<>>]
    /\ resync' = (On("SR12") /\ tx # NoTx)
    /\ UNCHANGED <<now, bal, tc, wAmt, wAt, wCount, pend, pendUsed, sigOK, lost, reqs,
                   refundAmt, refundUsed, crashed, snap, snapTaken, quar, rowFail,
                   failCount, tx>>

-----------------------------------------------------------------------------
(* Claim worker *)

\* E1 pre-submit handling: InvalidSignature in simulation -> quarantine, stop serving.
SimQuarantine ==
    /\ tx = NoTx /\ ~WorkerBlocked /\ NeedQuar # {}
    /\ quar' = [c \in Chan |-> quar[c] \/ c \in NeedQuar]
    /\ UNCHANGED <<now, bal, tc, wAmt, wAt, wCount, pend, pendUsed, sigOK, chV, chD, st,
                   lost, forf, reqs, infl, refundAmt, refundUsed, crashed, snap,
                   snapTaken, rolled, rowFail, failCount, tx, resync>>

Submit ==
    /\ tx = NoTx /\ ~WorkerBlocked /\ NeedQuar = {}
    /\ BuildRows # {}
    /\ \E l \in 1..(Lmax + (IF Feat("LATELAND") THEN LateLand ELSE 0)) :
           tx' = [rows |-> {[ch |-> c, t |-> Target(c)] : c \in BuildRows}, landAt |-> now + l]
    /\ UNCHANGED <<now, bal, tc, wAmt, wAt, wCount, pend, pendUsed, sigOK, chV, chD, st,
                   lost, forf, reqs, infl, refundAmt, refundUsed, crashed, snap,
                   snapTaken, rolled, quar, rowFail, failCount, resync>>

\* The batch executes atomically against the state at landing (02, section 4.6):
\* pi_mono (target <= tc: no-op), pi_bal (target <= balance), pi_sig.
Land ==
    /\ tx # NoTx /\ now = tx.landAt
    /\ LET rowOK(r) == r.t <= tc[r.ch] \/ (r.t <= bal[r.ch] /\ SigExecOK(r.ch))
           bad      == {r \in tx.rows : ~rowOK(r)}
           \* B-SR17 / 03 section 7.5: only signature failures count towards quarantine;
           \* a balance failure is handled by lowering the target (B-SR16), not by quarantine.
           sigBad   == {r \in bad : ~SigExecOK(r.ch)}
           newTc    == [c \in Chan |-> IF \E r \in tx.rows : r.ch = c
                                       THEN Max(tc[c], (CHOOSE r \in tx.rows : r.ch = c).t)
                                       ELSE tc[c]]
       IN  IF bad = {}
           THEN /\ tc' = newTc
                /\ st' = [c \in Chan |-> [b \in Pos |->
                              IF st[c][b] = "OPEN" /\ b <= newTc[c] THEN "PAID" ELSE st[c][b]]]
                /\ UNCHANGED <<rowFail, quar, failCount>>
           ELSE /\ failCount' = failCount + 1
                /\ IF On("SR17")          \* B-SR17 / E3: attribute the failure to its row
                   THEN LET rf == [c \in Chan |->
                                     IF \E r \in sigBad : r.ch = c THEN rowFail[c] + 1 ELSE rowFail[c]]
                        IN  /\ rowFail' = rf
                            /\ quar' = [c \in Chan |-> quar[c] \/ rf[c] >= Kq]
                   ELSE UNCHANGED <<rowFail, quar>>
                /\ UNCHANGED <<tc, st>>
    /\ tx' = NoTx
    /\ resync' = FALSE
    /\ UNCHANGED <<now, bal, wAmt, wAt, wCount, pend, pendUsed, sigOK, chV, chD, lost, forf,
                   reqs, infl, refundAmt, refundUsed, crashed, snap, snapTaken, rolled>>

\* Time advances only when the worker has nothing to do now, landings due now
\* have happened, and no handler is still running.
Tick ==
    /\ now < Hmax
    /\ ~(tx # NoTx /\ tx.landAt = now)
    /\ ~WorkerMustAct
    /\ \A c \in Chan : infl[c] = <<>>
    /\ now' = now + 1
    /\ UNCHANGED <<bal, tc, wAmt, wAt, wCount, pend, pendUsed, sigOK, chV, chD, st, lost,
                   forf, reqs, infl, refundAmt, refundUsed, crashed, snap, snapTaken,
                   rolled, quar, rowFail, failCount, tx, resync>>

-----------------------------------------------------------------------------

Init ==
    /\ now = 0
    /\ bal = [c \in Chan |-> DepOf(c)]
    /\ tc = [c \in Chan |-> 0]
    /\ wAmt = [c \in Chan |-> 0]
    /\ wAt = [c \in Chan |-> 0]
    /\ wCount = [c \in Chan |-> 0]
    /\ pend = [c \in Chan |-> 0]
    /\ pendUsed = [c \in Chan |-> FALSE]
    /\ sigOK = [c \in Chan |-> TRUE]
    /\ chV = [c \in Chan |-> 0]
    /\ chD = [c \in Chan |-> 0]
    /\ st = [c \in Chan |-> [b \in Pos |-> "NONE"]]
    /\ lost = [c \in Chan |-> 0]
    /\ forf = [c \in Chan |-> 0]
    /\ reqs = [c \in Chan |-> 0]
    /\ infl = [c \in Chan |-> <<>>]
    /\ refundAmt = [c \in Chan |-> 0]
    /\ refundUsed = [c \in Chan |-> FALSE]
    /\ crashed = FALSE
    /\ snap = [c \in Chan |-> 0]
    /\ snapTaken = FALSE
    /\ rolled = FALSE
    /\ quar = [c \in Chan |-> FALSE]
    /\ rowFail = [c \in Chan |-> 0]
    /\ failCount = 0
    /\ tx = NoTx
    /\ resync = FALSE

Next ==
    \/ Tick \/ Submit \/ SimQuarantine \/ Land \/ Crash \/ Snap \/ Rollback
    \/ \E c \in Chan :
           \/ Serve(c) \/ Begin(c) \/ Commit(c) \/ RefuseCommit(c)
           \/ RefundSel(c) \/ RefundExec(c)
           \/ DepPend(c) \/ DepConfirm(c) \/ DepDrop(c)
           \/ Initiate(c) \/ Finalize(c) \/ Revoke(c)
           \/ Persist(c)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Properties (02, section 4.0) *)

\* P3 collectability: no accepted fee on a class-F channel is lost, and every open one is
\* still backed by the balance (pending deposit included until it is dropped).
P3_Collect ==
    \A c \in FChan : lost[c] = 0 /\ \A b \in OpenPos(c) : b <= bal[c] + pend[c]

\* P2 progress (conclusion of D6 / DK-L): once time is past d - m, every open fee of a
\* withdrawing class-F channel lies in the part the withdrawal cannot take, i.e. the claim
\* landed no later than d - m. (WP2 finding, 28/10/2026: the proof of DK-L gives "no later
\* than d - m"; the earlier wording "before d - m" was off by one tick. The first runs used
\* "now >= d - m" and are kept in models/results as evidence of that finding.)
P2_Deadline ==
    \A c \in FChan : (wAmt[c] > 0 /\ now > Dl(c) - M) =>
                         \A b \in OpenPos(c) : b <= bal[c] - wAmt[c]

\* P2 after recovery: the baseline the server offers is never below totalClaimed; otherwise
\* the SDK client refuses it (client/recovery.ts) and the channel is stuck.
NoStuck == \A c \in Chan : Base(c) >= tc[c]

\* P4 bounded exposure (D8): U_fin of class X within the caps of B-SR2.
P4_XExposure == (\A c \in XChan : U(c) <= Cap) /\ SumU(XChan) <= GammaX

\* D9' (b), alpha = 1: failed shared transactions <= Kq per class-X channel.
FailBound == failCount <= Kq * Cardinality(XChan)

\* B-SR16 statement: no claim transaction reverts (meaningful in class-F-only runs).
NoRevert == failCount = 0

\* Witnesses: expected to be VIOLATED (the violation is the evidence).
W_P5_NoPaid == \A c \in FChan : \A b \in Pos : st[c][b] # "PAID"   \* P5: service non-vacuous
W_XCapNotReached == \A c \in XChan : U(c) < Cap                     \* D8 (b): cap reachable

TypeOK ==
    /\ now \in 0..Hmax
    /\ \A c \in Chan : /\ tc[c] \in 0..Cardinality(Pos)
                       /\ wAmt[c] >= 0 /\ chV[c] \in 0..Cardinality(Pos)
=============================================================================
