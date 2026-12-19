---------------------------- MODULE ScreenRoute ----------------------------
EXTENDS FiniteSets

\* Cartridge-gated configuration. Abstract each supported ROM to occupancy
\* of its slot. Only the candidate's insert has a separate completion event.
VARIABLES phase, power, wanted, pending, mounted, reading
vars == <<phase, power, wanted, pending, mounted, reading>>
Slots == {"A", "B"}
Idle == "none"
Loading == phase = "loading"
Live == phase = "webmsx"
Mutable == power /\ phase # "disposed"

Init ==
    /\ phase = "procedural"
    /\ power = FALSE
    /\ wanted = {}
    /\ pending = {}
    /\ mounted = {}
    /\ reading = Idle

Switch ==
    /\ phase # "disposed"
    /\ power' = ~power
    /\ phase' = IF Loading THEN "cancelling" ELSE phase
    /\ pending' = IF Loading THEN pending \cup wanted ELSE pending
    /\ UNCHANGED <<wanted, mounted, reading>>

Change(s) ==
    /\ Mutable
    /\ wanted' = IF s \in wanted THEN wanted \ {s} ELSE wanted \cup {s}
    /\ mounted' = IF Live THEN wanted' ELSE mounted
    /\ pending' = IF Loading \/ phase = "cancelling" THEN pending \cup {s} ELSE pending
    /\ phase' = IF wanted' # {} THEN phase
                ELSE IF Live THEN "procedural"
                ELSE IF Loading THEN "cancelling" ELSE phase
    /\ UNCHANGED <<reading, power>>

Launch ==
    /\ Mutable /\ phase = "procedural" /\ wanted # {}
    /\ phase' = "loading"
    /\ pending' = pending \cup wanted
    /\ UNCHANGED <<power, mounted, wanted, reading>>

\* Remove BEFORE awaiting. A concurrent edit can immediately requeue s.
Apply(s) ==
    /\ Loading /\ reading = Idle /\ s \in pending
    /\ pending' = pending \ {s}
    /\ reading' = IF s \in wanted THEN s ELSE Idle
    /\ mounted' = IF s \in wanted THEN mounted ELSE mounted \ {s}
    /\ UNCHANGED <<phase, wanted, power>>

Complete ==
    /\ reading # Idle
    /\ mounted' = mounted \cup {reading}
    /\ reading' = Idle
    /\ UNCHANGED <<phase, wanted, pending, power>>

Finish ==
    /\ reading = Idle
    /\ (Loading /\ pending = {}) \/ phase = "cancelling"
    /\ phase' = IF Loading THEN "webmsx" ELSE "procedural"
    /\ UNCHANGED <<power, wanted, pending, mounted, reading>>

Retire ==
    /\ phase # "disposed"
    /\ phase' \in (IF Loading \/ Live THEN {"disposed", "failed"} ELSE {"disposed"})
    /\ power' = IF phase' = "disposed" THEN FALSE ELSE power
    /\ mounted' = {}
    /\ pending' = {}
    /\ reading' = Idle
    /\ UNCHANGED wanted

Next == Switch \/ Launch \/ Complete \/ Finish \/ Retire \/ (phase = "disposed" /\ UNCHANGED vars)
        \/ (\E s \in Slots : Change(s) \/ Apply(s))

PublishedMatches == Live => (wanted # {} /\ mounted = wanted /\ reading = Idle /\ pending = {})
CandidateHasWork == Loading => (power /\ wanted # {})
Released == phase \in {"failed", "disposed"} => (reading = Idle /\ mounted = {} /\ pending = {})
TerminalOff == phase = "disposed" => ~power
=============================================================================
