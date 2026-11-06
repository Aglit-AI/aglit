# Shared desktop input admission

A device desktop has one registered producer. A chat viewer's agent metadata does
not transfer ownership of that producer. Device authorization remains in the
consolidated remote middleware and the verified worker boundary.

CreateSession requires an explicit employeeId. The generated client must retain it,
and the Worker must not substitute a workspace's primary agent. These existing
changes landed in b0b00ce38 and must run together across the client, Worker, and
desktop runtime. Rewriting the agent only during publisher orchestration is not
a substitute: it leaves viewer discovery indexed under a different identity.

A proposed producer-resolution change was isolated from the runtime after review.
The shared-source index contains publishers only, so it cannot replace the exact
viewer-discovery index. Any future producer/viewer split must preserve both
identities coherently through registration, discovery, and input admission.

The publisher accepts input only from its exact attached viewer scope. It does
not fall back to another orchestration scope or the currently active publisher.
The runtime independently validates the input target. Registered device input
still requires its direct signaling binding; a generic desktop source cannot
authorize a phone or another registered device.

```mermaid
sequenceDiagram
    participant V as Authorized viewer
    participant W as Public API
    participant R as Runtime admission
    participant P as Persistent publisher
    V->>W: Subscribe with explicit agent and device scope
    W->>W: Authorize device and persist exact viewer scope
    W->>R: Verified viewer orchestration
    R->>P: Attach exact requested viewer scope
    V->>P: Input with explicit target
    P->>P: Require exact attached scope
    P->>R: Dispatch to active generation
    R->>R: Validate target and admit ordered input
    R-->>P: HTTP admission result
    P-->>V: Accepted or failed acknowledgment
```

The socket write is transport progress, not admission. The publisher's accepted
acknowledgment waits for a successful runtime HTTP response; non-2xx responses
and transport failures reject it. Slow admission has a bounded wait and reports
failure to confirm admission. Already delivered reliable input is not reset or
replayed; its eventual response drains normally. Pointer and scroll traffic
retain their independent coalescing lane.

An accepted acknowledgment proves queue admission, not visible OS execution.
Completion evidence requires a real viewer frame, a visible harmless click and
typed marker, and correlated host dispatch evidence. These gates remain pending
for the current implementation.

## Verified release mismatch (September 15, 2026)

The read-only production deployment listing identifies Worker
`cee3179c-7cea-4c28-a221-5e36165e19a9` as the latest 100% deployment,
created September 12 at 18:18:51 UTC. Inspection of the downloaded, currently
served Worker confirms CreateSession chooses
`generatedWorkspace.primaryAssistantEmployeeId || body.employeeId || "root-agent"`.
Thus a supplied Agle identity can be replaced by workspace-primary Mike.

The local b0b00ce38 change (September 12, 22:57 UTC) requires explicit employeeId
in the schema, retains it in the generated client's request body keys, and uses
only the submitted agent in the Worker. Release timing alone was insufficient
evidence; inspecting served code confirmed the old precedence. This establishes
a matched-version gate before attributing all control failures to viewer reuse.
The desktop's reported dirty build ancestry is not complete source provenance,
and no first public-web deployment time has been established.

The initial local baseline on September 15 showed 1440×900 media at 12.6 decoded
FPS and 12 ms RTT. Its `inputReadyState: closed` value was recorded at video-track
arrival; it does not establish the later channel state. Screenshot coordinates
also require conversion to CSS coordinates before interpreting a failed click.

A later real product check against the existing runtime visibly focused Chrome
and entered `AGLI62-local-control-1815` in its address field. The local Worker
registered the viewer with `employeeId: aglit-agle-agent`. This proves click/text
delivery, but not uninterrupted control: the viewer automatically reconnected
while the product stream identity stayed unchanged. Correlate each action with
the SFU session active at that moment, not the first registration in the tab.

A separate retention check failed at September 15, 18:23:05.080 UTC after about
61 seconds. Viewer `c928a2cd67488984acfde03884b913c7df359e715315a36898c22dc79221a33f`
reported `input-channel-closed` with peer and ICE connected and signaling
`have-local-offer`; its diagnostic also reported `inputChannelState: open`.
The actual product view went black and created replacement SFU sessions without
a manual refresh. At failure it had decoded 707 frames and reported 14 ms RTT.
The generic closure label may refer to the reply channel while the input channel
remains open. Diagnostics now identify the closing channel's role, ID, state,
publisher session, input mode, and reply-channel state alongside the existing
viewer and peer correlation. Neither media health nor a successful earlier
marker completes retention proof.
The temporary verification tabs were closed after their screenshots were saved.

Instrumented verification identified the closing channel as the per-viewer reply
channel (ID 1), with input still open. A separate sanitized network trace confirmed
post-attachment offers received HTTP 200 with an empty body. The Worker explicitly
normalizes the provider's 406 `invalid_params` response for an unchanged negotiated
channel into this empty acknowledgment. The shared peer helper now rolls back the
unanswered local offer in that case, returning signaling to stable while keeping
the established media and SCTP transport. A supplied answer is still applied
normally. The patched real gate still failed at 18:37:59.080 UTC: reply channel
ID 1 closed while input remained open, now with signaling correctly `stable`.
This verifies the negotiation-state correction but disproves it as a sufficient
retention fix.

The next comparison isolated failed viewer admission in the active local candidate.
Its packaged `electron-bootstrap.js` selects the candidate's own
`Resources/app/dist-electron/desktop-app/electron/main.js`; the newer
`dist-dev-electron/generations` build is not its loaded code. The served candidate
forwards publisher orchestration with only `content-type`, omitting local SDK
authorization. A request without that credential to the same supervisor returns
401 `local_sdk_unauthorized`. The runtime masks the rejection as 503. Source
commit 763445976 already supplies the header, but inspecting newer source or a
separate build cannot establish that the running candidate includes it.

For the same real viewer, runtime admission returned 503 and direct authenticated
supervisor admission returned 202. Immediately after that diagnostic intervention,
the publisher logged `viewer-input-attached-exact` with `attachedViewers: 1` at
18:50:14.331 UTC. The same viewer remained connected for 535 seconds with 6683
decoded frames. Earlier failed viewers had zero attached viewers and their
publishers unregistered as idle immediately before reply-channel closure.
This supports repairing authenticated runtime forwarding, not disabling idle
cleanup. Direct admission is diagnostic evidence, not a passing normal product
flow. The corrected candidate still requires normal admission, sustained input,
and crash/recovery validation through the existing local lifecycle.

At 19:16 UTC the existing unpromoted candidate `local-prepare-mu2whrya`
passed the authenticated supervisor canary health route, with both main and
remote identities matching that candidate. Its actual packaged main includes
the authorization header. Its selected publisher artifact fingerprint matches
the live publisher, so the lifecycle's matching-fingerprint branch retains that
process. The false `desktopCaptureReady` flag alone is not a failed gate: capture
readiness is evaluated during activation, and a live supervisor-owned publisher
satisfies capture ownership without launching a competing helper. Prepared
activation still requires its routing, MCP, public canary, extension, and
post-selection checks. These observations identify a possible existing lifecycle
path without restarting the launcher; they do not prove activation or continuity.

Following the separately performed local activation, typed status at 19:26 UTC
confirmed `local-prepare-mu2whrya` active with runtime PID 19054 and unchanged
publisher PID 22622. A fresh real product viewer obtained normal runtime
orchestration HTTP 202 and exact attachment at 19:27:31.817 UTC. Viewer
`70850cbf05cdc39d4be3fdc220c4920fe4bf58920b863fa82a89be4f627fde92`
remained connected beyond two minutes with decoded frames increasing from 709
to 1856 and video time 146.547 seconds. Remote Chrome visibly received the
verification markers; Meta+A replaced the text, and a subsequent copy check
returned HTTP 200 with the clipboard exactly matching `AGLI62-keys-1931`.

Authenticated mismatched-chat and unknown-stream input probes returned 409.
The local main API accepted a request without the SDK header; that localhost
result must not be reported as a remote-auth rejection. A separate request to
the actual device/workspace-scoped product endpoint, explicitly omitting browser
credentials, returned 401. Same-route refresh reconnected the same product stream
with a new SFU viewer and 733 decoded frames. These results complete the viewer
retention check, not the full crash/recovery, dispatch-ACK, or agent-switching gates.

Before a Public API rollout, inventory every still-served managed publisher's
create-session request capability. The retained September 12 publisher omits
`employeeId`, while the corrected Worker requires it. Use a matched supported
runtime/web/API rollout and verify retained sessions plus fresh bootstrap; do
not restore the workspace-primary fallback. This compatibility gate and explicit
rollout authorization are separate from the unfinished local runtime gate.
