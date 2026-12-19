--------------------------- MODULE EngineLifecycle ---------------------------
EXTENDS Naturals

\* Engine + ApplicationOwner lifecycle state machine.
\* Models repeated webglcontextlost, contextrestored, render failure, disposal,
\* and recovery callback deduplication.

VARIABLES state, readyCallbacks, recoveryShown, inputSuspended, msxReady
vars == <<state, readyCallbacks, recoveryShown, inputSuspended, msxReady>>

States == {"idle", "running-warming", "ready", "context-lost", "fatal", "disposed"}

Init ==
    /\ state = "idle"
    /\ readyCallbacks = 0
    /\ recoveryShown = FALSE
    /\ inputSuspended = FALSE
    /\ msxReady = FALSE

Start ==
    /\ state = "idle"
    /\ state' = "running-warming"
    /\ UNCHANGED <<readyCallbacks, recoveryShown, inputSuspended, msxReady>>

PresentFirstFrame ==
    /\ state = "running-warming"
    /\ state' = "ready"
    /\ readyCallbacks' = 0
    /\ recoveryShown' = FALSE
    /\ inputSuspended' = FALSE
    /\ msxReady' = TRUE

ContextLost ==
    /\ state \in {"running-warming", "ready"}
    /\ state' = "context-lost"
    /\ msxReady' = FALSE
    /\ inputSuspended' = TRUE
    \* ApplicationOwner registers at most one pending recovery onReady callback.
    /\ readyCallbacks' = IF readyCallbacks = 0 THEN 1 ELSE readyCallbacks
    /\ UNCHANGED recoveryShown

RecoveryTimeout ==
    /\ state = "context-lost"
    /\ recoveryShown' = TRUE
    /\ UNCHANGED <<state, readyCallbacks, inputSuspended, msxReady>>

ContextRestored ==
    /\ state = "context-lost"
    /\ state' = "running-warming"
    /\ UNCHANGED <<readyCallbacks, recoveryShown, inputSuspended, msxReady>>

RenderFailure ==
    /\ state \in {"running-warming", "ready"}
    /\ state' = "fatal"
    /\ msxReady' = FALSE
    /\ inputSuspended' = TRUE
    /\ recoveryShown' = TRUE
    /\ readyCallbacks' = 0

Dispose ==
    /\ state # "disposed"
    /\ state' = "disposed"
    /\ msxReady' = FALSE
    /\ recoveryShown' = FALSE
    /\ readyCallbacks' = 0
    /\ UNCHANGED inputSuspended

Stutter ==
    /\ state \in {"fatal", "disposed"}
    /\ UNCHANGED vars

Next ==
    Start \/ PresentFirstFrame \/ ContextLost \/ RecoveryTimeout
    \/ ContextRestored \/ RenderFailure \/ Dispose \/ Stutter

TypeOK ==
    /\ state \in States
    /\ readyCallbacks \in {0, 1}

SingleRecoveryCallback == readyCallbacks <= 1
ReadyImpliesClean == state = "ready" => (msxReady /\ ~recoveryShown /\ ~inputSuspended /\ readyCallbacks = 0)
TerminalClean == state \in {"fatal", "disposed"} => (~msxReady /\ readyCallbacks = 0)
NoStaleRecoveryWhenDisposed == state = "disposed" => ~recoveryShown
==============================================================================
