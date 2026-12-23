---------------------------- MODULE ScreenRoute ----------------------------
\* src/emulator/index.ts: which of two screens the tube shows, and what the
\* cartridges of WebMSX hold. Every call ends in the same `sync()`.
EXTENDS Naturals

VARIABLES phase, power, slots, file, mounted, internal, downloads
vars == <<phase, power, slots, file, mounted, internal, downloads>>

Slots == {"A", "B"}
Cartridges == {"game", "black"}
\* The black cartridge has a demo, until the visitor puts a file of theirs in it.
Files == {"demo", "first file", "second file"}
Empty == [s \in Slots |-> "none"]
Roms(inSlots, inBlack) ==
    [s \in Slots |-> IF inSlots[s] = "black" THEN inBlack ELSE inSlots[s]]

Init ==
    /\ phase = "unloaded"
    /\ power = FALSE
    /\ slots = Empty
    /\ file = "demo"
    /\ mounted = Empty
    /\ internal = FALSE
    /\ downloads = 0

\* `from` is the phase before, with the power, slots and file already new.
Sync(from) ==
    LET work == power' /\ slots' # Empty
        to == IF work /\ from = "unloaded" THEN "loading"
              ELSE IF work /\ from = "asleep" THEN "live"
              ELSE IF ~work /\ from = "live" THEN "asleep"
              ELSE from
    IN \/ /\ phase' = to
          /\ internal' = (power' /\ to # "live")
          /\ mounted' = IF to = "live" THEN Roms(slots', file') ELSE mounted
          /\ downloads' = IF from = "unloaded" /\ to = "loading" THEN downloads + 1 ELSE downloads
       \* WebMSX may throw whenever it is asked for something.
       \/ /\ from = "live" \/ to = "live"
          /\ phase' = "failed"
          /\ internal' = power'
          /\ UNCHANGED <<mounted, downloads>>

Switch ==
    /\ power' = ~power
    /\ UNCHANGED <<slots, file>>
    /\ Sync(phase)

Insert(s, c) ==
    /\ \A other \in Slots : slots[other] # c
    /\ slots' = [slots EXCEPT ![s] = c]
    /\ UNCHANGED <<power, file>>
    /\ Sync(phase)

Eject(s) ==
    /\ slots[s] # "none"
    /\ slots' = [slots EXCEPT ![s] = "none"]
    /\ UNCHANGED <<power, file>>
    /\ Sync(phase)

\* The internal screen runs no ROM, so a file is no reason to restart it.
Choose(f) ==
    /\ f # file
    /\ file' = f
    /\ UNCHANGED <<power, slots>>
    /\ IF phase = "live" THEN Sync(phase) ELSE UNCHANGED <<phase, mounted, internal, downloads>>

\* The visitor may have changed everything since the download began.
Downloaded ==
    /\ phase = "loading"
    /\ UNCHANGED <<power, slots, file>>
    /\ Sync("live")

DownloadFails ==
    /\ phase = "loading"
    /\ phase' = "failed"
    /\ UNCHANGED <<power, slots, file, mounted, internal, downloads>>

BreaksInUse ==
    /\ phase = "live"
    /\ phase' = "failed"
    /\ internal' = power
    /\ UNCHANGED <<power, slots, file, mounted, downloads>>

Next ==
    \/ Switch
    \/ \E s \in Slots : Eject(s) \/ \E c \in Cartridges : Insert(s, c)
    \/ \E f \in Files : Choose(f)
    \/ Downloaded \/ DownloadFails \/ BreaksInUse

Work == power /\ slots # Empty

RunsExactlyWithWork ==
    /\ phase = "live" => Work
    /\ phase \in {"unloaded", "asleep"} => ~Work
HoldsTheSlots == phase = "live" => mounted = Roms(slots, file)
OneScreen == internal = (power /\ phase # "live")
NothingBeforeTheDownload == phase \in {"unloaded", "loading"} => mounted = Empty
OneDownload == downloads = IF phase = "unloaded" THEN 0 ELSE 1
=============================================================================
