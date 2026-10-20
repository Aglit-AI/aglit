# Reopening a locally bootstrapped vendor Mac

The native Host reconnects to the original guest. A newer embedded Guest ZIP does
not replace a running Guest app; the existing native runtime generation manager
continues to own Guest updates.

Before choosing a new artifact and enrollment revision, the Host uses its pinned
SSH peer to verify that the fixed Guest root, exact LaunchAgent and SDK listener
are absent. A partial installation, unknown native query or existing listener is
never treated as a fresh install. This allows a first Host that only downloaded
and bootstrapped macOS to use the final Host's Guest ZIP later.

For an installed guest, the Host retains the previous artifact and revision. It
verifies the original native owner and reads only the configured-agent receipt
at the existing storage primary key
`customer-local-guest-configuration-v1` / `agent`. The existing configuration
endpoint only offers grant creation and configuration mutation, so discovery
uses an independent read-only SQLite connection to the migrated namespace. It
does not import legacy JSON, install a schema or write a record. The receipt is
rechecked around the existing authenticated SDK observation; it grants no access.
Actual signed app, Codex selection, root agent, guest boot, ready generation,
native PID and listener checks must also pass. Reconnect then skips app install,
account copying and configuration writes. Only the Host session and installed
Host ASAR binding are renewed.

```mermaid
flowchart LR
  Native[Original native owner and SSH peer] --> Presence{Guest presence}
  Presence -->|positively absent| Fresh[Choose current embedded artifact]
  Presence -->|present| Observe[Read original owner and live SDK generation]
  Observe --> Reuse[Keep artifact and enrollment revision]
  Presence -->|unknown| Hold[Preserve guest and deny reconnect]
  Observe -->|failed| Hold
```

Activation failures, lease revocation and Host quit close the Host's own proxy,
tunnels and finite setup commands while preserving a vendor VM and its services.
Only the source-owned native Stop action supplies explicit stop intent. Existing
warm-generation uncertainty holds remain in force. Native reconnect, explicit
Stop and an actual Host update still require device acceptance.
