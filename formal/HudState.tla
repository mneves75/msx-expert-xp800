------------------------------ MODULE HudState -------------------------------
\* HUD chrome, mobile sheet modal, focus return target, touch pad visibility,
\* held touch key, and console inert flag.

VARIABLES mobile, chromeVisible, sheetOpen, openedBy, focusTarget, padVisible, heldTouch, consoleInert
vars == <<mobile, chromeVisible, sheetOpen, openedBy, focusTarget, padVisible, heldTouch, consoleInert>>

Openers == {"none", "button", "shortcut"}
Targets == {"body", "toggle", "panel"}

Init ==
    /\ mobile = FALSE
    /\ chromeVisible = TRUE
    /\ sheetOpen = FALSE
    /\ openedBy = "none"
    /\ focusTarget = "body"
    /\ padVisible = FALSE
    /\ heldTouch = FALSE
    /\ consoleInert = FALSE

SyncPad(m, c, s) == m /\ c /\ ~s
SyncInert(m, c, s) == IF c THEN (m /\ ~s) ELSE TRUE

ToggleBreakpoint ==
    /\ mobile' = ~mobile
    /\ sheetOpen' = FALSE
    /\ openedBy' = "none"
    /\ focusTarget' = IF focusTarget = "panel" THEN "body" ELSE focusTarget
    /\ padVisible' = SyncPad(~mobile, chromeVisible, FALSE)
    /\ heldTouch' = IF SyncPad(~mobile, chromeVisible, FALSE) THEN heldTouch ELSE FALSE
    /\ consoleInert' = SyncInert(~mobile, chromeVisible, FALSE)
    /\ UNCHANGED chromeVisible

OpenByButton ==
    /\ mobile /\ chromeVisible /\ ~sheetOpen
    /\ sheetOpen' = TRUE
    /\ openedBy' = "button"
    /\ focusTarget' = "panel"
    /\ padVisible' = FALSE
    /\ heldTouch' = FALSE
    /\ consoleInert' = FALSE
    /\ UNCHANGED <<mobile, chromeVisible>>

OpenByShortcut ==
    /\ chromeVisible /\ ~sheetOpen
    /\ focusTarget' = "panel"
    /\ IF mobile
       THEN /\ sheetOpen' = TRUE
            /\ openedBy' = "shortcut"
            /\ padVisible' = FALSE
            /\ heldTouch' = FALSE
            /\ consoleInert' = FALSE
       ELSE UNCHANGED <<sheetOpen, openedBy, padVisible, heldTouch, consoleInert>>
    /\ UNCHANGED <<mobile, chromeVisible>>

CloseSheet ==
    /\ sheetOpen
    /\ sheetOpen' = FALSE
    /\ focusTarget' = IF openedBy = "button" THEN "toggle" ELSE "body"
    /\ openedBy' = "none"
    /\ padVisible' = SyncPad(mobile, chromeVisible, FALSE)
    /\ heldTouch' = IF SyncPad(mobile, chromeVisible, FALSE) THEN heldTouch ELSE FALSE
    /\ consoleInert' = SyncInert(mobile, chromeVisible, FALSE)
    /\ UNCHANGED <<mobile, chromeVisible>>

EscapeDesktopPanel ==
    /\ ~mobile /\ focusTarget = "panel"
    /\ focusTarget' = "body"
    /\ UNCHANGED <<mobile, chromeVisible, sheetOpen, openedBy, padVisible, heldTouch, consoleInert>>

HideChrome ==
    /\ chromeVisible
    /\ chromeVisible' = FALSE
    /\ sheetOpen' = FALSE
    /\ openedBy' = "none"
    /\ focusTarget' = "body"
    /\ padVisible' = FALSE
    /\ heldTouch' = FALSE
    /\ consoleInert' = TRUE
    /\ UNCHANGED mobile

ShowChrome ==
    /\ ~chromeVisible
    /\ chromeVisible' = TRUE
    /\ padVisible' = SyncPad(mobile, TRUE, sheetOpen)
    /\ consoleInert' = SyncInert(mobile, TRUE, sheetOpen)
    /\ UNCHANGED <<mobile, sheetOpen, openedBy, focusTarget, heldTouch>>

PressTouch ==
    /\ padVisible /\ ~heldTouch
    /\ heldTouch' = TRUE
    /\ UNCHANGED <<mobile, chromeVisible, sheetOpen, openedBy, focusTarget, padVisible, consoleInert>>

ReleaseTouch ==
    /\ heldTouch
    /\ heldTouch' = FALSE
    /\ UNCHANGED <<mobile, chromeVisible, sheetOpen, openedBy, focusTarget, padVisible, consoleInert>>

Next ==
    ToggleBreakpoint \/ OpenByButton \/ OpenByShortcut \/ CloseSheet
    \/ EscapeDesktopPanel \/ HideChrome \/ ShowChrome \/ PressTouch \/ ReleaseTouch

NoStuckTouchWhenHidden == heldTouch => padVisible
DesktopNoSheet == ~mobile => ~sheetOpen
HiddenChromeInert == ~chromeVisible => (consoleInert /\ ~sheetOpen /\ ~padVisible)
OpenSheetNotInert == sheetOpen => (~consoleInert /\ ~padVisible /\ mobile /\ chromeVisible)
ClosedMobileInert == (mobile /\ ~sheetOpen) => consoleInert
FocusNotInInertPanel == focusTarget = "panel" => ~consoleInert
==============================================================================
