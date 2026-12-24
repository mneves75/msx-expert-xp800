--------------------------- MODULE InputOwnership ----------------------------
\* Key ownership reference counting across physical keyboard, 3D rig, touch pad,
\* and 3D joystick, under input suspension (power off, blur, context loss).
\* It covers who owns a key. The order and length of the strokes sent to the machine are checked
\* on the code (docs/properties.md).

VARIABLES suspended, phys, rig, joy, sentDown
vars == <<suspended, phys, rig, joy, sentDown>>

Init ==
    /\ suspended = FALSE
    /\ phys = FALSE
    /\ rig = FALSE
    /\ joy = FALSE
    /\ sentDown = FALSE

Recompute == (phys \/ rig \/ joy)

PressPhys ==
    /\ ~suspended /\ ~phys
    /\ phys' = TRUE
    /\ sentDown' = TRUE
    /\ UNCHANGED <<suspended, rig, joy>>

ReleasePhys ==
    /\ phys
    /\ phys' = FALSE
    /\ sentDown' = (rig \/ joy)
    /\ UNCHANGED <<suspended, rig, joy>>

PressRig ==
    /\ ~suspended /\ ~rig
    /\ rig' = TRUE
    /\ sentDown' = TRUE
    /\ UNCHANGED <<suspended, phys, joy>>

ReleaseRig ==
    /\ rig
    /\ rig' = FALSE
    /\ sentDown' = (phys \/ joy)
    /\ UNCHANGED <<suspended, phys, joy>>

PressJoy ==
    /\ ~suspended /\ ~joy
    /\ joy' = TRUE
    /\ sentDown' = TRUE
    /\ UNCHANGED <<suspended, phys, rig>>

ReleaseJoy ==
    /\ joy
    /\ joy' = FALSE
    /\ sentDown' = (phys \/ rig)
    /\ UNCHANGED <<suspended, phys, rig>>

Suspend ==
    /\ ~suspended
    /\ suspended' = TRUE
    /\ phys' = FALSE
    /\ rig' = FALSE
    /\ joy' = FALSE
    /\ sentDown' = FALSE

Resume ==
    /\ suspended
    /\ suspended' = FALSE
    /\ UNCHANGED <<phys, rig, joy, sentDown>>

Next ==
    PressPhys \/ ReleasePhys \/ PressRig \/ ReleaseRig
    \/ PressJoy \/ ReleaseJoy \/ Suspend \/ Resume

SuspendedClearsAll == suspended => (~phys /\ ~rig /\ ~joy /\ ~sentDown)
SentMatchesOwners == sentDown <=> (phys \/ rig \/ joy)
==============================================================================
