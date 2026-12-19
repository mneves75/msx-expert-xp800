-------------------------- MODULE AdaptiveQuality ---------------------------
\* AdaptiveQuality ladder (tiers 0..4), reversible DPR cap, and deferred AO warm.
\* Enforces monotone degradation during automatic sampling, effective DPR scaling
\* from base snapshot when entering tiers 3..4, and no deferred AO activation at tier >= 2.

EXTENDS Naturals

VARIABLES tier, locked, hasBase, scalePct, deferAOWarm, aoEnabled, resizeFired
vars == <<tier, locked, hasBase, scalePct, deferAOWarm, aoEnabled, resizeFired>>

Init ==
    /\ tier = 0
    /\ locked = FALSE
    /\ hasBase = FALSE
    /\ scalePct = 100
    /\ deferAOWarm \in {TRUE, FALSE}
    /\ aoEnabled = IF deferAOWarm THEN FALSE ELSE TRUE
    /\ resizeFired = FALSE

Degrade ==
    /\ ~locked /\ tier < 4
    /\ tier' = tier + 1
    /\ hasBase' = ((tier + 1) >= 3)
    /\ scalePct' = CASE (tier + 1) = 3 -> 75
                     [] (tier + 1) = 4 -> 50
                     [] OTHER -> 100
    /\ aoEnabled' = ((tier + 1) < 2 /\ ~deferAOWarm)
    /\ resizeFired' = ((tier + 1) >= 3)
    /\ UNCHANGED <<locked, deferAOWarm>>

LockAt(t) ==
    /\ t \in 0..4
    /\ locked' = TRUE
    /\ tier' = t
    /\ hasBase' = (t >= 3)
    /\ scalePct' = CASE t = 3 -> 75
                     [] t = 4 -> 50
                     [] OTHER -> 100
    /\ aoEnabled' = (t < 2 /\ ~deferAOWarm)
    /\ resizeFired' = (t >= 3 \/ (tier >= 3 /\ t < 3))
    /\ UNCHANGED deferAOWarm

Unlock ==
    /\ locked
    /\ locked' = FALSE
    /\ UNCHANGED <<tier, hasBase, scalePct, deferAOWarm, aoEnabled, resizeFired>>

CompleteDeferredAO ==
    /\ deferAOWarm
    /\ deferAOWarm' = FALSE
    /\ aoEnabled' = IF tier < 2 THEN TRUE ELSE FALSE
    /\ UNCHANGED <<tier, locked, hasBase, scalePct, resizeFired>>

Next == Degrade \/ Unlock \/ CompleteDeferredAO \/ (\E t \in 0..4 : LockAt(t))

TypeOK == tier \in 0..4 /\ scalePct \in {50, 75, 100}
AoOffAtTier2Plus == tier >= 2 => ~aoEnabled
BaseMatchesHighTier == hasBase <=> (tier >= 3)
ScaleMatchesTier ==
    /\ (tier <= 2 => scalePct = 100)
    /\ (tier = 3 => scalePct = 75)
    /\ (tier = 4 => scalePct = 50)
==============================================================================
