------------------------ MODULE InteractionLifecycle ------------------------
\* Screen session + physical slot + generation-checked local ROM insertion.
\* Models stale async insert/reject promises remaining in-flight across
\* PowerOff/PowerOn so the generation guard is genuinely exercised.

EXTENDS Naturals

VARIABLES power, session, slotPhase, slotRom, appliedRom, gen, inflightGen, inflightRom
vars == <<power, session, slotPhase, slotRom, appliedRom, gen, inflightGen, inflightRom>>

Sessions == {"off", "booting", "ready", "degraded"}
SlotPhases == {"empty", "inserting", "seated", "ejecting"}
Roms == {"none", "authorial", "user"}

Init ==
    /\ power = FALSE
    /\ session = "off"
    /\ slotPhase = "empty"
    /\ slotRom = "none"
    /\ appliedRom = "none"
    /\ gen = 0
    /\ inflightGen = 0
    /\ inflightRom = "none"

PowerOn ==
    /\ ~power /\ gen < 4
    /\ power' = TRUE
    /\ session' = "booting"
    /\ gen' = gen + 1
    /\ UNCHANGED <<slotPhase, slotRom, appliedRom, inflightGen, inflightRom>>

BootReady ==
    /\ power /\ session = "booting"
    /\ session' = "ready"
    /\ UNCHANGED <<power, slotPhase, slotRom, appliedRom, gen, inflightGen, inflightRom>>

BootDegrade ==
    /\ power /\ session = "booting"
    /\ session' = "degraded"
    /\ UNCHANGED <<power, slotPhase, slotRom, appliedRom, gen, inflightGen, inflightRom>>

PowerOff ==
    /\ power /\ gen < 4
    /\ power' = FALSE
    /\ session' = "off"
    /\ appliedRom' = "none"
    /\ gen' = gen + 1
    \* Leave any in-flight async promise alive so CommitInsert/RejectInsert must reject stale gen!
    /\ UNCHANGED <<slotPhase, slotRom, inflightGen, inflightRom>>

StartInsert(r) ==
    /\ slotPhase = "empty" /\ r \in {"authorial", "user"}
    /\ slotPhase' = "inserting"
    /\ slotRom' = r
    /\ UNCHANGED <<power, session, appliedRom, gen, inflightGen, inflightRom>>

Seat ==
    /\ slotPhase = "inserting"
    /\ slotPhase' = "seated"
    /\ IF power /\ session \in {"ready", "degraded"}
       THEN /\ inflightGen' = gen
            /\ inflightRom' = slotRom
       ELSE UNCHANGED <<inflightGen, inflightRom>>
    /\ UNCHANGED <<power, session, slotRom, appliedRom, gen>>

ReloadLocalRom ==
    /\ slotPhase = "seated" /\ slotRom = "user"
    /\ IF power /\ session \in {"ready", "degraded"}
       THEN /\ inflightGen' = gen
            /\ inflightRom' = "user"
            /\ UNCHANGED appliedRom
       ELSE /\ appliedRom' = "none"
            /\ UNCHANGED <<inflightGen, inflightRom>>
    /\ UNCHANGED <<power, session, slotPhase, slotRom, gen>>

CommitInsert ==
    /\ inflightRom # "none"
    /\ IF power /\ inflightGen = gen /\ slotPhase = "seated" /\ slotRom = inflightRom
       THEN appliedRom' = inflightRom
       ELSE UNCHANGED appliedRom
    /\ inflightGen' = 0
    /\ inflightRom' = "none"
    /\ UNCHANGED <<power, session, slotPhase, slotRom, gen>>

RejectInsert ==
    /\ inflightRom # "none"
    /\ IF power /\ inflightGen = gen /\ slotPhase = "seated" /\ slotRom = inflightRom
       THEN /\ slotPhase' = "ejecting"
            /\ appliedRom' = "none"
       ELSE UNCHANGED <<slotPhase, appliedRom>>
    /\ inflightGen' = 0
    /\ inflightRom' = "none"
    /\ UNCHANGED <<power, session, slotRom, gen>>

BeginEject ==
    /\ slotPhase = "seated"
    /\ slotPhase' = "ejecting"
    /\ IF power /\ session \in {"ready", "degraded"}
       THEN appliedRom' = "none"
       ELSE UNCHANGED appliedRom
    /\ UNCHANGED <<power, session, slotRom, gen, inflightGen, inflightRom>>

FinishEject ==
    /\ slotPhase = "ejecting"
    /\ slotPhase' = "empty"
    /\ slotRom' = "none"
    /\ appliedRom' = "none"
    /\ UNCHANGED <<power, session, gen, inflightGen, inflightRom>>

Next ==
    PowerOn \/ BootReady \/ BootDegrade \/ PowerOff
    \/ StartInsert("authorial") \/ StartInsert("user")
    \/ Seat \/ ReloadLocalRom \/ CommitInsert \/ RejectInsert
    \/ BeginEject \/ FinishEject

AppliedRequiresSeated == appliedRom # "none" => (power /\ slotPhase = "seated" /\ appliedRom = slotRom)
AppliedRequiresReady == appliedRom # "none" => session \in {"ready", "degraded"}
EmptyClearsRom == slotPhase = "empty" => (slotRom = "none" /\ appliedRom = "none")
OffClearsApplied == ~power => appliedRom = "none"
==============================================================================
