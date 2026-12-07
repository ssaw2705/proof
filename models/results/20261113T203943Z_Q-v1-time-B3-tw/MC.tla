---- MODULE MC ----
EXTENDS ClaimQueue
TauDef == <<0, 0, 0, 0, 0, 0, 0>>
Chasers == 1..3
Victims == Chan \ Chasers
ScenarioConstraint ==
    /\ \A c \in Chan : w[c] \in {0, Dep}
    /\ \A c \in Chan : w[c] = 0 => ch[c] = 0
    /\ \A c \in Victims : ch[c] <= 1
    /\ (\E c \in Chan : w[c] > 0 /\ rem[c] < D) => \A c \in Chan : w[c] > 0
    /\ \A c \in Victims : (w[c] > 0 /\ rem[c] < D) => ch[c] = 1
====
