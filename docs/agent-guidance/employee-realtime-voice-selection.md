# Employee realtime voice selection
> Readable guide: [Voice](../../.aglit/wiki/product/voice.md). This file remains the working note.


## Team persistence foundation

The team Durable Object has a private `updateRealtimeVoicePreference` RPC with an internal
read/write contract. It stores the explicit catalog voice (or null to clear it) transactionally
under `realtime-voice-preference:v1`, separately from access and invitation policy. Reads reuse
the existing tenant-scope and membership checks; writes require an accepted team administrator.
The worker must supply its authenticated principal email, never an input actor or claimed role.
Unknown inputs and unsupported voices are rejected before storage access. Repeated identical
writes retain the original update attribution. Employee configuration and version history stay intact.

The schema-generated public client exposes `POST /api/companies/teams/{teamId}/voice-preference`.
Its strict request union accepts only `{ action: 'read' }` or
`{ action: 'write', realtimeVoice: <catalog voice or null> }`. Consolidated authentication supplies
the principal; accepted members can read and accepted administrators can write. Impersonating writes
are denied. Unknown inputs and unsupported voices fail before namespace access. The response exposes
only `realtimeVoice` and `canManage`, with private no-store caching, never update attribution.
The existing public team access action allowlist does not expose the private RPC.

Wrangler's `TEAM_ACCESS_STATE` binding names `TeamAccessState`. The configured worker entrypoint
exports `TeamAccessDurableObject` under that name; the wrapper extends the built-in DurableObject
and returns the typed success/error RPC envelope. The inner state method returns a plain preference.
Direct fixtures must resolve the configured export and exercise the real wrapper, not substitute
the internal state class as a namespace stub. The caller derives its RPC type from that wrapper.

The shared Home team Access settings contain a Team voice panel, keyed by the authorized team ID.
Accepted members see the preference read-only; administrators can explicitly save a named voice or
choose No team override to persist null. Closing or switching teams discards unsaved drafts;
aborted read/write responses do not update the unmounted control. Save errors preserve the draft.
The UI uses the generated client and does not write employee settings or version history.

The shared chat resolves the saved team preference through the authenticated generated client on
each new call, before browser microphone ownership or the native bridge. Source-managed employee
configuration and explicit employee realtime/supported TTS choices take precedence. Otherwise a
named team voice overrides configured gender/legacy defaults; null preserves the existing defaults.
Team IDs route the read and grant no access. Failed reads and unsupported saved voices reject the
start before capture. Stop, unmount, changed chat/configuration and duplicate starts discard pending
results. Existing calls keep their selected voice until reconnect; no employee settings/history are written.
Direct fixtures exercise the real HTTP handler, private
RPC and state methods using in-memory storage and an authenticated-principal seam; they do not prove
real consolidated authentication, live storage, 390px product rendering or gateway audio acceptance.
The UI callback fixture uses injected client/state seams, not a rendered React product surface.

```mermaid
sequenceDiagram
  participant Worker as Authenticated public worker
  participant State as Team Durable Object
  participant Storage as Tenant-scoped durable storage
  Worker->>State: Internal read/write and authenticated principal
  State->>State: Reject unknown inputs and unsupported voice
  State->>Storage: Begin transaction, read access policy
  State->>State: Check tenant and membership; writes require accepted admin
  State->>Storage: Read preference or persist explicit voice/null
  Storage-->>Worker: Committed preference
```

## Explicit employee preference

The shared Home employee Intelligence settings contain a Voice panel. An editable employee can
choose a named catalog voice, save, and reconnect Voice to apply it. The panel saves only the
`realtimeVoice` override through the existing audited `p1_agent update` path and agent version
history, preserving the other provider settings. Its local draft resets on employee change or
dialog reopen. Closing without saving does not persist the draft.

Configured default saves an empty override, restoring the existing selector's configured or
legacy default without changing `voiceGender` or `ttsVoice`. Sol explicitly selects the neutral
voice. Unsupported saved values remain visible as unavailable until the user chooses a supported
option; they are never silently replaced. Unsupported values cannot be saved by the panel.

Managed/source-owned employees retain the existing read-only policy in both UI and backend.
This panel does not create team-level persistence or override source-managed preferences.
Team-default editing and forwarding source are described above; actual responsive product
proof and authenticated audio/gender acceptance remain unfinished. Named catalog options do not prove audible
provider support or a gender assessment.

Employee voice gender is canonical configuration (`ProviderModelSettings.voiceGender`), not a name heuristic. Workspace assistant defaults retain their declared gender explicitly. `realtimeVoice` is an explicit OAuth voice override. The shared selector preserves supported explicit preferences before gender defaults, migrates the two code-owned Cartesia presets, and uses the neutral default for missing configuration. Unsupported explicit preferences fail before microphone capture rather than being silently replaced.

The installed Codex Desktop 26.930.31730 selection enum observed by Agle contains juniper, maple, spruce, ember, vale, breeze, arbor, sol and cove. The proposed defaults are juniper for feminine, cove for masculine and sol for unset configuration. Installed selection names are not audio acceptance: authenticated gateway creation, non-silent output, voice assessment and teardown must be verified before releasing these presets. The older direct OAuth prototype is not managed-proxy evidence.

```mermaid
sequenceDiagram
  participant Config as Authorized employee configuration
  participant Client as Shared voice adapter
  participant Gateway as Authenticated model gateway
  participant Call as OAuth realtime call
  Config->>Client: Configured gender and explicit preferences
  Client->>Client: Resolve supported voice before capture
  Client->>Gateway: SDP and cosmetic voice preference
  Gateway->>Gateway: Authenticate, allowlist, reject unknown inputs
  Gateway->>Call: Fixed model, delegation, audited speech rules and validated voice
  Call-->>Client: SDP answer and audio
```

The offer's optional `voice` field is a supported cosmetic preference. Employee IDs, claimed gender, credentials, model overrides and instructions are rejected. The gateway retains OAuth credentials, its existing authentication/allowlist boundary, and instructions that delegate requests to the normal chat dispatcher. Speech remains limited to audited Speak actions, final replies and approval requests. Voice preference grants no access to any employee, chat or workspace.

The shared chat passes its already-authorized employee provider settings and TTS override to the realtime hook. Browser and Electron calls use the same adapter; the legacy Electron voice hook and server loop are disabled for this path. Selection is validated before acquiring microphone ownership. For native calls the WebView passes only the resolved cosmetic catalog voice; the native shell validates it again and includes it in the authenticated gateway offer. Native account, device/workspace credentials, chat access checks, durable dispatch and reply playback retain their existing ownership. The voice preference grants no scope access.

Cartesia API synthesis, STT, warmup, replay and dictation execution paths remain separate unfinished consolidation work until their replacements are verified. Native crash and continuity acceptance remain prerequisites for mobile publication. Focused hook tests establish settings forwarding and lifecycle behavior; they do not establish audible gender capability.

Focused checks:

- `node --test packages/types/scripts/realtime-voice-selection.test.cjs`
- `node --test packages/public-api/src/worker/__tests__/realtime-call-contract.test.cjs`
- `tsc -p packages/types/scripts/realtime-voice-selection.tsconfig.json`

Regenerate API/tool/public client contracts from the edited schemas. Keep generated output and compiler caches in the owning task worktree. No direct provider fallback is allowed.