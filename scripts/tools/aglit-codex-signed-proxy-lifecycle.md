# Signed proxy upstream lifecycle

HTTP/1.1 and HTTP/2 share the admission gate and active/queued request counters.
Health advertises `upstreamRequestAccountingVersion: 2`; older HTTP/1.1 health
counters do not establish that inference has drained. HTTP/1.1 now aborts on a
downstream disconnect and uses the configured upstream idle timeout (120 seconds
by default), reset by response headers and each received body chunk. This bounds
silent upstream stalls without imposing a total deadline on an active stream.
The explicit connect-host path receives the same abort signal. Timers, admission
leases, and request listeners are released on every exit. No additional tests
were run for this change at the user's explicit request.

The signer watches atomic replacement of `~/.aglit-ai/codex-proxy.env` every
second. SIGHUP also rereads the existing configuration. Both paths retain the
normal precedence: process environment, proxy config, referenced env file,
defaults. An explicit process environment override still wins; change that
override only during a coordinated process replacement. Changes exclusively to
the referenced env file require SIGHUP or replacement of the proxy config.

Only upstream URL and existing HTTP/2 transport settings reload. Signing
identity, listener, admission limits and response cache remain process scoped.
No HTTP control endpoint or request-controlled upstream is introduced. Absolute
request targets, network-path references and backslash targets are rejected
before signing, including upgrades. Existing signed auth headers and forwarded
per-request attribution remain unchanged.

```mermaid
sequenceDiagram
  participant Installer
  participant Signer
  participant Old as Old upstream
  participant New as Stable upstream
  Signer->>Old: Signed request A
  Old-->>Signer: Streaming response A
  Installer->>Signer: Atomically replace existing config file
  Note over Signer: Watcher validates and publishes new transport generation
  Signer->>New: Signed request B
  Old-->>Signer: A completes on original connection
  Note over Signer,Old: Last admitted old request finishes; HTTP/2 close drains session
  New-->>Signer: B completes
```

Each incoming request captures its generation before reading its body or waiting
in the shared admission queue. Already admitted/queued requests retain their old
configuration. Old pools close after their captured requests finish. HTTP/2
GOAWAY retires the connection gracefully instead of destroying accepted streams;
Node handles streams the peer did not accept. Requests are not replayed after a
stream has been created. WebSocket upgrades retain their existing upstream
connection naturally. SIGTERM/SIGINT stop HTTP admission and let active requests
and upgraded sockets finish; there is no forced drain deadline.

Routine installation no longer calls launchctl bootout or kickstart -k. Loaded
signers remain alive. Replacing the script/plist affects the next process start,
not code already executing. Do not signal SIGHUP to a legacy signer: it has no
handler and would exit. Its initial replacement requires separate coordination
after existing streams finish. launchd or an external supervisor can still kill
a process at its own deadline; do not use a forced service restart as a drain.
The startup JSON file is a startup snapshot; health reports the current upstream.

## Validation status, 2026-09-07

The existing local signer on 49281 reported five active HTTP/2 streams, zero
queued requests, and the old HTTP upstream on Mike port 49282. It was preserved.
No installer, production rollout, process signal, unit tests or broad build was
run for this change. Chrome was not touched.

`node --check` and `bash -n` passed (`LIFECYCLE_SYNTAX_OK`, execution
`8e1c8d81-df3b-431f-ba6b-c1e2244d1894`); scoped `git diff --check` passed.
An unsigned request to `https://mike.tailnet.ts.net/v1/models` returned HTTP
401 (execution `8083885e-bf19-470d-b60c-352a9a9f43fe`). Live signer state was
read in execution `e88fe9e7-d306-421b-95ae-febff15a8af4`.

Required acceptance remains open: run an actual signed Astra medium Fast stream
on a lifecycle-aware signer, replace the config during that stream, prove its
successful completion and a new signed request through stable HTTPS, then repeat
unsigned denial after the transition. Match actual private-relay task attribution
when available; diagnostic requests do not prove migration of a named task.
Syntax checks are supporting evidence only. A safe initial signer replacement is
owned by the parent rollout coordinator and is not authorized by this task.

### Resumed two-task trial, 2026-09-08

The real signed diagnostic switched configuration while the first response was
still streaming (`CONFIG_SWITCHED=true FIRST_STILL_STREAMING=true`). Both old
HTTP and stable HTTPS requests returned HTTP 200 and `response.completed`, with
model `gpt-6-astra`. Both reported `service_tier=default` despite requesting
priority; Fast-tier acceptance therefore remains unverified. Execution
`03cfc279-df80-4c76-b3c8-41e748ed6afb` contains the completion and clean owned-child
exit; `3cdc8cfc-ad3d-4dd8-93ec-0de16ee9bd98` records overlap. These are diagnostic
requests, not evidence that a named task migrated. The live signer retained its
old upstream and two active streams before the check.

Review during the diagnostic identified a second GOAWAY hazard: the per-request
error path treated `session.closed` as a destructive failure even when GOAWAY
was gracefully draining other accepted streams. It now invalidates only a
`destroyed` session; closed sessions follow retirement. The diagnostic process
loaded code before this final correction, so it does not validate that error
path. Real GOAWAY/error overlap proof remains pending. Browser task2183 owns
visual verification; no browser tab, live signer restart or deployment belongs
to this trial.

### Isolated real-upstream diagnostic

Run `node scripts/tools/aglit-codex-signed-proxy-handoff.cjs` for an opt-in
real-model check. It starts the unchanged signer script with a private Unix
socket and isolated config/startup-state files, using the existing signing
credentials without printing them. Only filesystem config/state paths and the
local listener are redirected by the diagnostic preload; signing, request
handling, HTTP/2 sessions, remote inference and reload logic remain the actual
signer implementation. The diagnostic adds no TCP listener and never signals
the existing signer. It records its child PID and removes its private files
after terminating that owned child.

It requests Astra with medium reasoning and priority service, changes the
isolated config during the first stream, and requires both old and stable-route
responses to complete. This is evidence of signed diagnostic handoff only; it
does not prove an existing named task migrated or install the new signer.
