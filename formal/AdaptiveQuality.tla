-------------------------- MODULE AdaptiveQuality ---------------------------
\* AdaptiveQuality ladder (tiers 0..4), reversible DPR cap, and deferred AO warm.
\* Enforces monotone degradation during automatic sampling, effective DPR scaling
\* from base snapshot when entering tiers 3..4, no AO at tier >= 2, and no AO before its
\* deferred programs are linked unless a tool locks a tier.

EXTENDS Naturals

VARIABLES tier, locked, hasBase, scalePct, deferAOWarm, aoEnabled
vars == <<tier, locked, hasBase, scalePct, deferAOWarm, aoEnabled>>

\* The ladder touches AO only when it crosses the boundary between tiers 1 and 2.
AoAt(t) == IF (t < 2) = (tier < 2) THEN aoEnabled ELSE t < 2

Init ==
    /\ tier = 0
    /\ locked = FALSE
    /\ hasBase = FALSE
    /\ scalePct = 100
    /\ deferAOWarm \in {TRUE, FALSE}
    /\ aoEnabled = ~deferAOWarm

Degrade ==
    /\ ~locked /\ tier < 4
    /\ tier' = tier + 1
    /\ hasBase' = ((tier + 1) >= 3)
    /\ scalePct' = CASE (tier + 1) = 3 -> 75
                     [] (tier + 1) = 4 -> 50
                     [] OTHER -> 100
    /\ aoEnabled' = AoAt(tier + 1)
    /\ UNCHANGED <<locked, deferAOWarm>>

LockAt(t) ==
    /\ t \in 0..4
    /\ locked' = TRUE
    /\ tier' = t
    /\ hasBase' = (t >= 3)
    /\ scalePct' = CASE t = 3 -> 75
                     [] t = 4 -> 50
                     [] OTHER -> 100
    /\ aoEnabled' = AoAt(t)
    /\ UNCHANGED deferAOWarm

CompleteDeferredAO ==
    /\ deferAOWarm
    /\ deferAOWarm' = FALSE
    /\ aoEnabled' = (tier < 2)
    /\ UNCHANGED <<tier, locked, hasBase, scalePct>>

Next == Degrade \/ CompleteDeferredAO \/ (\E t \in 0..4 : LockAt(t))

TypeOK == tier \in 0..4 /\ scalePct \in {50, 75, 100}
AoOffAtTier2Plus == tier >= 2 => ~aoEnabled
AoWaitsForItsPrograms == (deferAOWarm /\ ~locked) => ~aoEnabled
BaseMatchesHighTier == hasBase <=> (tier >= 3)
ScaleMatchesTier ==
    /\ (tier <= 2 => scalePct = 100)
    /\ (tier = 3 => scalePct = 75)
    /\ (tier = 4 => scalePct = 50)
==============================================================================
