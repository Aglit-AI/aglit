# Signed Codex proxy upstream lifecycle

The local signer snapshots an upstream generation when it accepts an HTTP request. Requests already accepted, including requests waiting at the shared concurrency gate, retain that generation until their response finishes. A trusted local configuration change selects a new generation for subsequent requests. Signing identity, admission limits and the response transport cache remain shared and unchanged.

```mermaid
sequenceDiagram
    participant Installer
    participant Signer
    participant Old as Previous upstream
    participant New as Configured upstream
    Signer->>Old: Signed streaming request A
    Installer->>Signer: Atomically replace codex-proxy.env
    Note over Signer: Poll configuration every second; validate transport settings
    Signer->>New: New signed request B
    Old-->>Signer: Remaining events for A
    Note over Signer,Old: Close retired HTTP/2 pools after all accepted requests finish
    New-->>Signer: Response B
```

The watcher observes `~/.aglit-ai/codex-proxy.env`, including atomic replacement. SIGHUP also reloads a capable signer. Environment variables retain precedence over file values; a process-level upstream override therefore prevents a file-only upstream change. Edits to an indirectly referenced secrets file alone do not trigger the watcher. Invalid configuration retains the previous route. URL validation accepts HTTP and HTTPS, excludes embedded credentials, queries and fragments, and request targets cannot choose another origin. This local signer remains a trusted loopback bridge; upstream authentication continues to require its signed headers.

HTTP/2 GOAWAY retires a connection without destroying its accepted streams. Transport failure is still a failure: the implementation cannot preserve a stream after its upstream crashes and does not replay requests automatically. Configured idle timeouts still apply. The new generation is selected without a readiness probe, so valid but unreachable configuration causes new requests to fail while previous requests drain. There is no automatic route rollback.

SIGTERM and SIGINT stop admission and close idle HTTP connections, then drain accepted work. There is no fixed forced-drain deadline. Existing WebSocket upgrades retain their original sockets and are not migrated to new pools. HTTP/1.1 fetch connection cleanup remains owned by Node's fetch implementation.

Routine installation atomically replaces the pointer configuration and preserves an already loaded LaunchAgent. It does not use `bootout` or `kickstart -k`. Installed binary and plist changes take effect on a later start; merely writing a new binary cannot add reload handling to an old running process. Never send SIGHUP to a legacy signer: its default signal behavior can terminate active streams. The first replacement requires explicit coordinator authorization and a drain window; this is separate from routine config reload.

## Verification status — AGLE-2184

On September 8, 2026 UTC, the existing local signer health response still selected the legacy Mike HTTP route on port 49282 and reported two active streams, zero queued requests and an established HTTP/2 session. The installed signer had no configuration watcher. Signed `/v1/models` access through that signer returned HTTP 200; an unsigned `/v1/models` request to the configured stable HTTPS Mike endpoint returned HTTP 401. JavaScript and installer shell syntax checks passed. Evidence: terminal view executions `af1e05fd-5e6e-4fde-ba55-cfc5cbf8575c` and `3c6d756a-a1a2-4507-b55a-9480d3da03ef`. No live service was restarted, installed or promoted in this continuation.

Acceptance remains open until a capable signer is available through an authorized promotion: capture a real signed Astra medium priority streaming request spanning a config change, a subsequent request completing through the currently verified stable route, unsigned rejection at that upstream, and private-relay attribution for a named task when available. Diagnostic requests alone do not prove task migration. Historical endpoint names and prior health results must be rechecked before that run. Syntax checks are supporting evidence only.
