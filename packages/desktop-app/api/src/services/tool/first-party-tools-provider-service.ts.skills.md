---
kind: cuj
target: background-tool-focus
---

# Background browser and app tools preserve user focus

1. Put Terminal in front and record its frontmost application identity.
2. From a delegated or remote session, invoke a browser launch/read and an app open without explicit focus flags.
3. Perform a tab-scoped browser read and input through the extension path without calling `switch_tab`.
4. Verify Terminal remains frontmost after every action and the requested target state changed.
5. Capture before/after desktop proof and the matching tool dispatch records.
