--------------------------- MODULE EngineLifecycle ---------------------------
\* src/core/Engine.ts and watchInterruptions() in src/main.ts: a graphics context
\* that is lost, a frame that fails, and the offer to reload the page.

VARIABLES state, started, armed, timer, dialog, suspended, ready
vars == <<state, started, armed, timer, dialog, suspended, ready>>

Init ==
    /\ state = "idle"
    /\ started = FALSE
    /\ armed = FALSE      \* the next presented frame ends the interruption
    /\ timer = FALSE      \* five seconds until the offer
    /\ dialog = FALSE     \* the offer is on screen
    /\ suspended = FALSE  \* the machine takes no keys
    /\ ready = FALSE      \* window.__msxReady

\* The end of the boot. It may find the context already lost.
Start ==
    /\ ~started
    /\ state \in {"idle", "context-lost"}
    /\ started' = TRUE
    /\ state' = IF state = "idle" THEN "running-warming" ELSE state
    /\ UNCHANGED <<armed, timer, dialog, suspended, ready>>

BootFails ==
    /\ ~started
    /\ state \in {"idle", "context-lost"}
    /\ state' = "disposed"
    /\ timer' = FALSE
    /\ dialog' = FALSE
    /\ UNCHANGED <<started, armed, suspended, ready>>

Presents ==
    /\ state = "running-warming"
    /\ state' = "ready"
    /\ ready' = TRUE
    /\ armed' = FALSE
    /\ IF armed
       THEN timer' = FALSE /\ dialog' = FALSE /\ suspended' = FALSE
       ELSE UNCHANGED <<timer, dialog, suspended>>
    /\ UNCHANGED started

Loses ==
    /\ state \in {"idle", "running-warming", "ready"}
    /\ state' = "context-lost"
    /\ armed' = TRUE
    /\ timer' = TRUE
    /\ suspended' = TRUE
    /\ ready' = FALSE
    /\ UNCHANGED <<started, dialog>>

TimeIsUp ==
    /\ timer
    /\ timer' = FALSE
    /\ dialog' = TRUE
    /\ UNCHANGED <<state, started, armed, suspended, ready>>

\* Not enough to take the offer back: that needs a frame on screen.
Restores ==
    /\ state = "context-lost"
    /\ state' = IF started THEN "running-warming" ELSE "idle"
    /\ UNCHANGED <<started, armed, timer, dialog, suspended, ready>>

FrameFails ==
    /\ state \in {"running-warming", "ready"}
    /\ state' = "fatal"
    /\ timer' = FALSE
    /\ dialog' = TRUE
    /\ suspended' = TRUE
    /\ ready' = FALSE
    /\ UNCHANGED <<started, armed>>

Over == state \in {"fatal", "disposed"} /\ UNCHANGED vars

Next ==
    \/ Start \/ BootFails \/ Presents \/ Loses
    \/ TimeIsUp \/ Restores \/ FrameFails \/ Over

StartIsKept == started = (state \in {"running-warming", "ready", "fatal"}) \/ state = "context-lost"
ReadyIsClean ==
    /\ ready = (state = "ready")
    /\ ready => ~armed /\ ~timer /\ ~dialog /\ ~suspended
LossEndsInAnOffer == armed /\ state # "disposed" => timer \/ dialog
FatalOffers == state = "fatal" => dialog /\ suspended /\ ~timer
FailedBootIsQuiet == state = "disposed" => ~timer /\ ~dialog
=============================================================================
