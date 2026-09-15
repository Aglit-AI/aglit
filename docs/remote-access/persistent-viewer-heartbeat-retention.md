# Persistent viewer heartbeat retention

A viewer's attachment record is negotiation state, not proof that its tab is still alive.
The publisher reports attached identities separately from live input viewers. A live viewer
has an open shared input channel (and an open dedicated channel when present) plus a recent
heartbeat under the existing input protocol timeout. This preserves independent concurrent
viewers without requiring every shared-channel hello to appear in orchestration discovery.

Channel readiness remains separate from heartbeat liveness: `hasViewerInput` checks channels,
while `listLiveViewerInputs` also requires a recent heartbeat. This avoids starting readiness
retries merely because an attached viewer's heartbeat becomes stale.
The renderer uses attached identities to avoid restarting channels that are still negotiating.
Only live identities contribute to live-viewer retention and scope liveness. Pruning retains
the existing shared-input reconnect grace, but an ID in discovery or the requested set cannot
bypass heartbeat expiry forever. Expired IDs are returned to the renderer so it clears their
requested/pending bookkeeping instead of immediately reattaching historical discovery rows.
A fresh scoped orchestration request can reconnect through the existing lifecycle.

```mermaid
flowchart TD
  H[Hello or heartbeat on input channel] --> T[Update viewer last-seen time]
  T --> L{Open channel and recent heartbeat?}
  L -->|Yes| K[Report live viewer and retain concurrent control membership]
  L -->|No| G{Existing reconnect grace expired?}
  G -->|No| A[Keep bounded attachment state while negotiating or reconnecting]
  G -->|Yes| P[Detach viewer and clear requested and pending references]
  P --> R[Require fresh scoped orchestration for reconnect]
```

This corrects a circular source retention path introduced around the shared-input work
represented by commit `1b754c511` (August 27 provenance). It does not establish that this
source issue caused a particular user's mouse failure. Validation requires real refresh,
device switching, concurrent viewer heartbeats/control ownership, and matching event-to-host
acknowledgements. Source checks and process snapshots do not replace those product checks.
No new timer, authorization shortcut, ownership inference, or presentation filter is added.
