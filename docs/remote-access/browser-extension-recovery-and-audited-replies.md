# Managed browser extension recovery

Reuse the existing authenticated native-host connection when it is available. On managed macOS, the supervisor serves the signed extension and update manifest before installing Chrome's force-install policy. Chrome installs through that policy; do not use launch flags or automate Load unpacked as a fallback.

Recovery is ready only when the expected extension ID and version reconnect through the native host. A written policy or an available update server is not proof. Browser reads and captures must stay on the exact owned tab without focusing or falling back to another tab.

For the current browser and assistant reply interfaces, see [Current runtime tools](../agent-guidance/current-runtime-tools.md).
