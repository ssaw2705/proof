---------------------------- MODULE ClaimQueue ----------------------------
(***************************************************************************)
(* Reduced scheduling model for Lemma 5 / 5' of docs/research/09_proofs.md *)
(* (WP2b).  Only the claim queue of PA != 0 channels is modelled: fees,     *)
(* withdrawals, one non-idle worker, atomic batches that always execute    *)
(* (assumption X0), and G4 as a landing bound.  Store faults, refunds and  *)
(* class X are covered by Lemmas 1-4 and Corollary 5.2 and are not here.   *)
(*                                                                         *)
(* Time is kept relative, so the model is shift-invariant:                 *)
(*   rem[c]  = d(c) - now, the ticks left until channel c's withdrawal can *)
(*             be finalized (0 when no withdrawal is pending);              *)
(*   vis[c]  = ticks until the server sees c's withdrawal (0 = visible);   *)
(*   txIn    = worst-case ticks until the in-flight transaction lands       *)
(*             (lambda of the proof, relative to now).                      *)
(*                                                                         *)
(* Two uses: (1) IndInit = the inductive invariant of the proof, checked   *)
(* for inductiveness by TLC (Init = IndInit, INVARIANT IndInv);            *)
(* (2) reachability checks from Init, including per-channel observation   *)
(* delays Tau and the two priority keys of Lemma 5'.                       *)
(***************************************************************************)
EXTENDS Integers, FiniteSets

CONSTANTS
    NChan,      \* number of channels
    Dep,        \* maximum balance; also the highest fee position
    D,          \* withdrawDelay, equal for all channels (B-SR1)
    Lmax,       \* G4: a submitted transaction lands within Lmax ticks
    M,          \* safety margin m
    B,          \* rows per transaction
    Late,       \* a withdrawal may stay un-finalized at most Late ticks past d
    Tau,        \* [Chan -> Nat]: observation delay of each channel's withdrawal
    TimeMode,   \* "none" | "per" (per-channel check of 02) | "dbf" (refined check)
    KeyMode,    \* "deadline" | "obs": priority key of an unsafe channel
    Rules,      \* subset of {"EDFU", "CNT", "SR16"}
    Lazy        \* TRUE: the worker must submit only while some candidate row is urgent (finite key); added 14/11/2026

Chan == 1..NChan
On(r) == r \in Rules
TauMax == CHOOSE t \in {Tau[c] : c \in Chan} : \A c \in Chan : Tau[c] <= t

ASSUME /\ NChan \in Nat /\ NChan >= 1 /\ Dep \in Nat /\ Lmax >= 1 /\ M >= 1 /\ B >= 1
       /\ TimeMode \in {"none", "per", "dbf"} /\ KeyMode \in {"deadline", "obs"}
       /\ Rules \subseteq {"EDFU", "CNT", "SR16"} /\ Lazy \in BOOLEAN
       /\ D >= TauMax + M + 2 * Lmax          \* N_max >= B, as assumed in 09 section 2

VARIABLES bal, ch, tc, w, rem, vis, fl, txIn
vars == <<bal, ch, tc, w, rem, vis, fl, txIn>>

Max(a, b) == IF a >= b THEN a ELSE b
Min(a, b) == IF a <= b THEN a ELSE b
CeilDiv(a, b) == (a + b - 1) \div b
Inf == D + TauMax + Late + 1                  \* larger than every finite key

InFlight == \E c \in Chan : fl[c] > 0
Busy == IF InFlight THEN 1 ELSE 0
WVis(c) == w[c] > 0 /\ vis[c] = 0             \* the server sees c's withdrawal
U(c) == ch[c] > tc[c]                         \* unpaid fees, pending or in flight
NDep == Cardinality({c \in Chan : U(c)})
Nmax == LET s == D - TauMax - M - Lmax IN IF s <= 0 THEN 0 ELSE B * (s \div Lmax)

Pending(c) == ch[c] > Max(tc[c], fl[c])       \* c is in the queue Q
Exposed(c) == w[c] > 0 /\ ch[c] > bal[c] - w[c]   \* its highest position is exposed
Unsafe(c)  == Pending(c) /\ Exposed(c)        \* its pending row holds an exposed fee

\* Priority key of a channel (09 section 2, rule (W)); Inf = no deadline priority.
KeyVal(c) == IF KeyMode = "obs" THEN rem[c] + Tau[c] ELSE rem[c]
Key(c) == IF WVis(c) /\ (Unsafe(c) \/ ~On("EDFU")) THEN KeyVal(c) ELSE Inf
Before(x, y) == Key(x) < Key(y) \/ (Key(x) = Key(y) /\ x < y)

\* B-SR16: durable target when the row may land after d - m.
Limit(c)  == IF On("SR16") /\ WVis(c) /\ Lmax > rem[c] - M THEN bal[c] - w[c] ELSE bal[c]
Target(c) == Min(ch[c], Limit(c))
Cands == {c \in Chan : Target(c) > tc[c]}
MinOf(S) == CHOOSE x \in S : \A y \in S : x = y \/ Before(x, y)
RECURSIVE FirstK(_, _)
FirstK(S, k) == IF k = 0 \/ S = {} THEN {}
                ELSE LET m == MinOf(S) IN {m} \cup FirstK(S \ {m}, k - 1)

\* Acceptance checks. A fee accepted in time mode gives c the key KeyVal(c); the checks
\* count the queue from the position that c's next row will have.
Ahead(c) == {x \in Chan : U(x) /\ Before(x, c)} \cup {c}
AheadAt(k, c) == {x \in Chan \ {c} : U(x) /\ (Key(x) < k \/ (Key(x) = k /\ x < c))} \cup {c}
BeforeAt(k, x, y) == k < Key(y) \/ (k = Key(y) /\ x < y)
LhatSelf(c) == Lmax * (Busy + CeilDiv(Cardinality(AheadAt(KeyVal(c), c)), B))
LhatWith(y, c) == Lmax * (Busy + CeilDiv(Cardinality(Ahead(y) \cup {c}), B))
PerOK(c) == LhatSelf(c) + M < rem[c]                       \* B-SR4(a) as written in 02: c alone
DbfOK(c) ==                                                \* refined B-SR4(a), 09 section 4
    /\ PerOK(c)                                            \* condition 1: c itself
    /\ \A y \in Chan \ {c} :                               \* condition 2: every channel behind c
           (Key(y) < Inf /\ U(y) /\ BeforeAt(KeyVal(c), c, y)) => LhatWith(y, c) + M < rem[y]
TimeOK(c) == CASE TimeMode = "none" -> FALSE
               [] TimeMode = "per"  -> PerOK(c)
               [] TimeMode = "dbf"  -> DbfOK(c)
AmountOK(c) == ch[c] + 1 <= bal[c] - w[c]                  \* B-SR3: the new fee is safe
CntOK(c) == ~On("CNT") \/ U(c) \/ NDep + 1 <= Nmax         \* B-SR4(b) with rho = 1

-----------------------------------------------------------------------------
Accept(c) ==
    /\ ch[c] + 1 <= bal[c]                                 \* (K)
    /\ WVis(c) => (AmountOK(c) \/ TimeOK(c))               \* (T)
    /\ CntOK(c)                                            \* (N)
    /\ ch' = [ch EXCEPT ![c] = @ + 1]
    /\ UNCHANGED <<bal, tc, w, rem, vis, fl, txIn>>

Initiate(c) ==
    /\ w[c] = 0 /\ bal[c] - tc[c] >= 1
    /\ \E a \in 1..(bal[c] - tc[c]) : w' = [w EXCEPT ![c] = a]
    /\ rem' = [rem EXCEPT ![c] = D]
    /\ vis' = [vis EXCEPT ![c] = Tau[c]]
    /\ UNCHANGED <<bal, ch, tc, fl, txIn>>

Finalize(c) ==
    /\ w[c] > 0 /\ rem[c] <= 0
    /\ bal' = [bal EXCEPT ![c] = @ - Min(w[c], bal[c] - tc[c])]
    /\ w' = [w EXCEPT ![c] = 0]
    /\ rem' = [rem EXCEPT ![c] = 0]
    /\ vis' = [vis EXCEPT ![c] = 0]
    /\ UNCHANGED <<ch, tc, fl, txIn>>

Deposit(c) ==
    /\ bal[c] < Dep
    /\ bal' = [bal EXCEPT ![c] = @ + 1]
    /\ UNCHANGED <<ch, tc, w, rem, vis, fl, txIn>>

Submit ==
    /\ ~InFlight /\ Cands # {}
    /\ LET S == FirstK(Cands, B)
       IN fl' = [c \in Chan |-> IF c \in S THEN Target(c) ELSE 0]
    /\ txIn' = Lmax
    /\ UNCHANGED <<bal, ch, tc, w, rem, vis>>

Land ==                                                    \* X0: every row executes
    /\ InFlight
    /\ tc' = [c \in Chan |-> Max(tc[c], fl[c])]
    /\ fl' = [c \in Chan |-> 0]
    /\ txIn' = 0
    /\ UNCHANGED <<bal, ch, w, rem, vis>>

Tick ==
    /\ InFlight => txIn >= 1                               \* G4
    /\ ~InFlight => IF Lazy THEN \A c \in Cands : Key(c) = Inf  \* idle only while no row is urgent
                             ELSE Cands = {}                   \* the worker is never idle
    /\ \A c \in Chan : w[c] > 0 => rem[c] > -Late
    /\ rem' = [c \in Chan |-> IF w[c] > 0 THEN rem[c] - 1 ELSE 0]
    /\ vis' = [c \in Chan |-> IF vis[c] > 0 THEN vis[c] - 1 ELSE 0]
    /\ txIn' = IF InFlight THEN txIn - 1 ELSE 0
    /\ UNCHANGED <<bal, ch, tc, w, fl>>

Next == \/ \E c \in Chan : Accept(c) \/ Initiate(c) \/ Finalize(c) \/ Deposit(c)
        \/ Submit \/ Land \/ Tick

Init ==
    /\ bal = [c \in Chan |-> Dep] /\ ch = [c \in Chan |-> 0] /\ tc = [c \in Chan |-> 0]
    /\ w = [c \in Chan |-> 0] /\ rem = [c \in Chan |-> 0] /\ vis = [c \in Chan |-> 0]
    /\ fl = [c \in Chan |-> 0] /\ txIn = 0

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Properties *)

\* P2 of 02: past d - m, every unpaid fee of a withdrawing channel lies in bal - w.
P2 == \A c \in Chan : (w[c] > 0 /\ rem[c] < M) => ch[c] <= Max(bal[c] - w[c], tc[c])

\* The invariant of the proof of Lemma 5 (09 section 4), with lambda = txIn.
A(c) == {x \in Chan : Pending(x) /\ (Key(x) < Key(c) \/ (Key(x) = Key(c) /\ x <= c))}
J1 == \A c \in Chan :
        (WVis(c) /\ Unsafe(c)) => txIn + Lmax * CeilDiv(Cardinality(A(c)), B) <= rem[c] - M
J2 == \A c \in Chan :
        (w[c] > 0 /\ fl[c] > 0 /\ fl[c] > bal[c] - w[c]) => txIn <= rem[c] - M
Counter == NDep <= Nmax

TypeOK ==
    /\ bal \in [Chan -> 0..Dep] /\ ch \in [Chan -> 0..Dep] /\ tc \in [Chan -> 0..Dep]
    /\ w \in [Chan -> 0..Dep] /\ rem \in [Chan -> -Late..D] /\ vis \in [Chan -> 0..TauMax]
    /\ fl \in [Chan -> 0..Dep] /\ txIn \in 0..Lmax
Consistent ==
    /\ \A c \in Chan :
         /\ tc[c] <= ch[c] /\ ch[c] <= bal[c] /\ w[c] <= bal[c]
         /\ (w[c] = 0) => (rem[c] = 0 /\ vis[c] = 0)
         /\ (w[c] > 0) => /\ vis[c] <= Tau[c]
                          /\ (vis[c] > 0) => rem[c] = D - Tau[c] + vis[c]
                          /\ (vis[c] = 0) => rem[c] <= D - Tau[c]
         /\ (fl[c] > 0) => (fl[c] > tc[c] /\ fl[c] <= ch[c])
    /\ ~InFlight => txIn = 0

IndInv == TypeOK /\ Consistent /\ Counter /\ J1 /\ J2

\* Inductiveness check: start from every state satisfying IndInv (domains first so
\* that TLC can enumerate), and check that every successor satisfies IndInv again.
IndInit ==
    /\ bal \in [Chan -> 0..Dep]
    /\ ch \in [Chan -> 0..Dep]
    /\ \A c \in Chan : ch[c] <= bal[c]
    /\ tc \in [Chan -> 0..Dep]
    /\ \A c \in Chan : tc[c] <= ch[c]
    /\ w \in [Chan -> 0..Dep]
    /\ \A c \in Chan : w[c] <= bal[c]
    /\ vis \in [Chan -> 0..TauMax]
    /\ \A c \in Chan : (w[c] = 0 => vis[c] = 0) /\ (w[c] > 0 => vis[c] <= Tau[c])
    /\ rem \in [Chan -> -Late..D]
    /\ \A c \in Chan : /\ (w[c] = 0) => rem[c] = 0
                       /\ (w[c] > 0 /\ vis[c] > 0) => rem[c] = D - Tau[c] + vis[c]
                       /\ (w[c] > 0 /\ vis[c] = 0) => rem[c] <= D - Tau[c]
    /\ fl \in [Chan -> 0..Dep]
    /\ \A c \in Chan : fl[c] = 0 \/ (fl[c] > tc[c] /\ fl[c] <= ch[c])
    /\ txIn \in 0..Lmax
    /\ ~InFlight => txIn = 0
    /\ Counter /\ J1 /\ J2

IndSpec == IndInit /\ [][Next]_vars
=============================================================================
