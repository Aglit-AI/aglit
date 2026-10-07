# Device selector telemetry

Managed desktop runtimes publish a fresh hardware sample every 60 seconds through
`POST /api/devices/heartbeat`, using their existing registered device signing key.
The tunnel monitor drives publication; existing retry/backoff handles failures.
Publication does not require a human login. Personal devices continue to use the
authenticated device registration endpoint at the same refresh interval.

```mermaid
sequenceDiagram
  participant Runtime as Managed desktop
  participant API as Public API authentication boundary
  participant KV as Device telemetry KV
  participant UI as Web/mobile selector
  Runtime->>Runtime: Sample cores, CPU, memory and home-volume storage
  Runtime->>API: Signed heartbeat (platform and specs)
  API->>API: Verify registered key, path, body and timestamp
  API->>KV: Store newer signed sample for authenticated device
  UI->>API: Authenticated device list (foreground, every minute)
  API->>API: Resolve authorized registry devices
  API->>KV: Read telemetry for authorized device IDs
  API-->>UI: Registry identity/access with newest runtime metadata
```

The heartbeat schema rejects identity, owner, workspace and access settings.
Only the consolidated authentication boundary installs the signing principal.
`lastSeen` uses the signed sample timestamp, so replaying the same request cannot
extend presence. Telemetry never mutates the managed registry or its access lists.
Registry metadata remains the fallback when no newer runtime sample is available.
KV propagation and the two independent refresh loops can delay selector updates.

Storage reports both total GiB (`storageGb`) and space available to the runtime
(`storageFreeGb`), sampled from the home/data volume rather than the macOS system
volume. Zero free space is valid. A failed free-space probe is unknown and does
not copy a previous free-space reading into a fresh sample. Static model probing
retains its existing cache; allocated cores and disk space are sampled each time.

Web visibility and mobile AppState control the foreground polling loop. Activation
refreshes immediately, overlapping requests are deduplicated, and hiding,
backgrounding, logout or unmount releases the timer. List equivalence includes
specs and `lastSeen`, allowing metadata-only updates to reach the selector.

Focused coverage lives in `device-heartbeat.test.ts`,
`device-metadata-refresh.test.ts` and `registered-device-info.unit.test.ts`.
Deployment validation should confirm successive fresh samples and visible selector
updates on an authorized managed device after both API and runtime updates.