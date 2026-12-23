------------------------ MODULE InteractionLifecycle ------------------------
\* src/interaction/Interactions.ts: the switch, the slots and the visitor's file
\* on the desk, and what the screen of ScreenRoute.tla has been told of them.
\* The screen's code arrives late, after the first power-on, and may not arrive.
EXTENDS Naturals

VARIABLES power, module, phase, cartridge, file, told
vars == <<power, module, phase, cartridge, file, told>>

Slots == {"A", "B"}
Cartridges == {"game", "black"}
Files == 0..2

\* What the screen should know: only a cartridge all the way in counts.
Actual(on, phases, inSlots, chosen) ==
    [power |-> on, file |-> chosen,
     slots |-> [s \in Slots |-> IF phases[s] = "inserido" THEN inSlots[s] ELSE "none"]]

Init ==
    /\ power = FALSE
    /\ module = "absent"
    /\ phase = [s \in Slots |-> "vazio"]
    /\ cartridge = [s \in Slots |-> "none"]
    /\ file = 0
    /\ told = Actual(FALSE, phase, cartridge, 0)

\* Each change is passed on alone, and only to a screen that is there.
Tell(field, value) ==
    told' = IF module = "ready" THEN [told EXCEPT ![field] = value] ELSE told
TellSlot(s, value) == Tell("slots", [told.slots EXCEPT ![s] = value])

Switch ==
    /\ power' = ~power
    /\ module' = IF power' /\ module = "absent" THEN "loading" ELSE module
    /\ Tell("power", power')
    /\ UNCHANGED <<phase, cartridge, file>>

Arrives ==
    /\ module = "loading"
    /\ module' = "ready"
    /\ told' = Actual(power, phase, cartridge, file)
    /\ UNCHANGED <<power, phase, cartridge, file>>

\* The next power-on asks for it again.
DoesNotArrive ==
    /\ module = "loading"
    /\ module' = "absent"
    /\ UNCHANGED <<power, phase, cartridge, file, told>>

Insert(s, c) ==
    /\ phase[s] = "vazio"
    /\ \A other \in Slots : cartridge[other] # c
    /\ phase' = [phase EXCEPT ![s] = "entrando"]
    /\ cartridge' = [cartridge EXCEPT ![s] = c]
    /\ UNCHANGED <<power, module, file, told>>

Seats(s) ==
    /\ phase[s] = "entrando"
    /\ phase' = [phase EXCEPT ![s] = "inserido"]
    /\ TellSlot(s, cartridge[s])
    /\ UNCHANGED <<power, module, cartridge, file>>

\* Also one still on its way in.
Eject(s) ==
    /\ phase[s] \in {"entrando", "inserido"}
    /\ phase' = [phase EXCEPT ![s] = "saindo"]
    /\ TellSlot(s, "none")
    /\ UNCHANGED <<power, module, cartridge, file>>

Lands(s) ==
    /\ phase[s] = "saindo"
    /\ phase' = [phase EXCEPT ![s] = "vazio"]
    /\ cartridge' = [cartridge EXCEPT ![s] = "none"]
    /\ UNCHANGED <<power, module, file, told>>

Choose(f) ==
    /\ f > file
    /\ file' = f
    /\ Tell("file", f)
    /\ UNCHANGED <<power, module, phase, cartridge>>

Next ==
    \/ Switch \/ Arrives \/ DoesNotArrive
    \/ \E s \in Slots :
        Seats(s) \/ Eject(s) \/ Lands(s) \/ \E c \in Cartridges : Insert(s, c)
    \/ \E f \in Files : Choose(f)

ScreenKnows == module = "ready" => told = Actual(power, phase, cartridge, file)
OneSlotEach == cartridge["A"] = cartridge["B"] => cartridge["A"] = "none"
EmptyHoldsNothing == \A s \in Slots : (phase[s] = "vazio") = (cartridge[s] = "none")
=============================================================================
