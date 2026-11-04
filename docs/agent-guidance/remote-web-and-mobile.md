# Aglit guidance

## Local-first mobile behavior

Follow the [project product philosophy](../../AGENTS.md#product-philosophy-local-first-minimal-friction). The first useful journey is setting up and using the phone’s own mini computer. Aglit account sign-in is optional for that journey; provider OAuth and OS access prompts remain separate.

The native composition selects the existing device-local registry scope while signed out. Keep its setup, configured computer, optional account entry and Back navigation intact. Opening account sign-in must not discard that computer or force a fresh setup. Do not claim an existing account’s computer by email or adopt another account’s storage to avoid a login screen.

After Aglit sign-in, restore the existing account and authorized remote devices. A mini-computer browser may reuse that native Aglit session for the exact trusted Aglit host within its isolated browser partition. Keep cookies out of tool arguments and logs; clear the partition on account changes. Do not share Safari storage, copy other providers’ sessions, or skip device pairing/authorization. Verify sign-in reuse separately from remote device reachability.

For setup/auth/runtime refactors, inspect the actual physical phone: cold-open local setup or the existing computer without Aglit login; enter optional sign-in and return with Back; then verify signed-in account reuse and an authorized remote connection. Preserve the existing UI, current-turn chat, tool previews, approvals, tasks and streaming. A successful build or account page is not proof that remote control works.

Opening saved local work must not wait for the provider process or its account
read. Restore the local host and shared UI while the original provider warms;
wake that same host's saved tasks after successful provider verification. Setup,
text inference and voice negotiation retain their existing account checks.
Readiness polls return local readiness immediately. Voice capability discovery
runs separately, retains only the same native provider generation, and leaves
unverified capabilities hidden. Terminal emulation loads when a terminal is
rendered, rather than during every new-chat startup.
Closed todo/approval dialogs must not eagerly import the tool-response graph.
Warm the full conversation timeline after the new-chat shell paints; retain the
submitted user text in the shared user card while that renderer loads.

The local runtime WebView honors HTTP caching in development as in production.
Vite source revalidation and fingerprinted dependency URLs own freshness; do not
use an incognito/no-cache WebView to work around stale dependencies. Ordinary
chat/task navigation stays within the retained document. An explicit same-origin development
reload must admit a new document and its fresh native bootstrap so the existing
Reload recovery can actually repair a failed module load.

There is no separate “Opening your mini computer” page while importing the
shared product. Keep actual connection/error recovery. Measure native
`MobileStartupTiming` host/provider phases separately from renderer native
capability, metadata, UI import and composer-mount reports. Import timing starts
at the original preload, not when React later consumes its cached promise.
Aglit (Dev)'s private Vite module requests are separate from production asset
timing; neither a fast module fetch nor syntax compilation establishes physical
cold-launch acceptance.

## Encrypted iOS notification presentation

Private APNs alerts carry a generic outer body and a signed encrypted payload.
The notification service extension verifies the sender, recipient, active account,
key fingerprint, expiry and replay proof before decrypting and replacing the
visible body. It records bounded stage and time codes in the app group; on the
next app activation the native app sends those codes through the existing push
diagnostic route. The codes contain no notification text, ciphertext or keys.
If verification fails or the extension runs out of time, it supplies a nonempty
safe error body with no action data. iOS ignores an extension result with no
alert text and otherwise displays the original APNs body.

Notification account restoration waits for native authentication bootstrap to
settle. An unresolved cold start must not clear an existing verified account's
sender anchors. Reactivate only a matching authenticated account's persisted
native trust; a resolved sign-out or different account denies and clears it.
A retained chat shell that still requires public login is not authentication.
Account activation, clear and independently pinned sender enrollment share one
serial queue. Explicit sign-out holds revocation until the old account leaves,
so a concurrent refresh cannot restore its trust. Re-enrolling the same enabled
account and sender key preserves the native generation and in-flight alerts;
changed anchors still revoke the prior presentation generation.

The phone retains one installation encryption key. Notification enrollment covers
every enabled employee in the authenticated native `/users/me/devices` catalog,
not just employees opened in the selector. Bind the catalog to the account that
fetched it. Reconcile on startup, foreground, auth and catalog refresh (including
new employees); authenticate each sender through the shared pinned bootstrap and
verify its complete identity proof before storing native trust and enrolling the
phone's public key. Unpaired personal computers still require pairing.
Background notification sessions use an account-scoped signing identity and client
instance separate from chat authentication; their ECDH key is the existing native
notification key. This avoids the server's same-client token rotation/revocation.
Bootstrap uses explicit native public-auth headers and omits ambient cookies so
its response cannot replace the selected WebView's remote-session cookie.
These sessions stay separate from the selected employee's WebView, active
credentials and AES state. Three workers use individual timeouts
and bounded retries so offline employees cannot hold up healthy ones. Account,
key, entitlement and sign-out guards reject stale work after every asynchronous
boundary. Sign-out revocation includes these background notification sessions.

When iOS delivers the unmodified alert while the app is foregrounded, the Expo
handler suppresses that outer alert. Native verification uses the same replay
gate before the app schedules a local notification with decrypted text. Its
one-use in-memory token prevents a repeated local presentation. A failed proof,
decryption or empty body must not display the outer alert as content.

```mermaid
sequenceDiagram
  participant Sender as Verified desktop sender
  participant APNs as APNs
  participant Extension as iOS service extension
  participant App as Foreground app
  participant Catalog as Authenticated device catalog
  App->>Catalog: Fetch all entitled employees
  loop Each enabled employee, independently of selection
    App->>Sender: Authenticated device bootstrap
    Sender-->>App: Account and client-key bound identity proof
    App->>App: Verify pinned identity and store native sender trust
    App->>Sender: Encrypted enrollment of phone public key
  end
  Sender->>APNs: Generic alert and signed ciphertext
  alt Background delivery
    APNs->>Extension: Deliver private push
    Extension->>Extension: Verify, replay gate, decrypt
    Extension-->>APNs: Verified notification content
  else Foreground delivery of raw alert
    APNs->>App: Deliver private push
    App->>App: Hide raw alert; native verify and replay gate
    App->>App: Show one local alert with verified text
  end
```

## Document continuity during navigation

The continuity audit covers each ownership layer, rather than treating every flash
as a WebView reload:

| Boundary | Invariant |
| --- | --- |
| Native shell parents | Retain both local and remote WebViews under account/computer/desktop overlays. |
| Native WebView props | Immutable launch source; no account/employee/route key; reject top-level replacement after admission. |
| Native recovery | Only a confirmed renderer termination may recreate/reload; heartbeat timeout cannot. |
| Mobile presentation | Employee/source changes cannot reset document liveness or shell visibility. |
| Root app selection | Pin native/remote surface identity at mount; readiness gates operations, not tree selection. |
| Remote bootstrap | Keep one boundary and admitted AppShell through booting and connection errors; hide/inert recovery content; clear private subtree on account revocation. |
| Dock ownership | One owner outside bootstrap fallback and retained employee shell. |
| Primary navigation | Retained Chat/Tasks shells, history routing and internal-anchor fallback. |
| Secondary lazy pages | Local Suspense boundary, never the full application fallback. |
| Stream handoff | Retain stage through transport readiness changes; disable interaction and defer new WebRTC until authorized. |


Chat, Tasks, notification clicks and internal Back/recovery links must use route
state or `navigateWithinApp` from `runtime-ui/src/utils/appNavigation.ts`.
The shared AppShell installs a bubble-phase fallback for unhandled primary app
anchors; component handlers and employee chat/dock routing take precedence.
Only known same-origin chat/tasks/computer routes and recognized navigation
parameters are intercepted. Keep OAuth, login, checkout, invitations, downloads,
external destinations and explicit crash recovery on their existing paths.

Both native shell WebViews additionally enforce
`retainedMobileWebNavigationDecision`: after the first admitted document,
top-level same-origin navigations are cancelled and forwarded to the in-document
router. This catches unhandled anchors, scripted location assignments and reload
requests. Unknown routes remain blocked rather than refreshing the shell. Keep
this latch through account/runtime changes; reset it only for a confirmed native
renderer termination. Initial bootstrap redirects remain admitted. This policy
belongs to the product shell, not the employee's controlled browser.

Primary Chat/Tasks shells mount together and remain mounted across navigation;
inactive Tasks pauses task queries. Keep lazy secondary pages inside their own
Suspense boundary so a chunk load cannot hide AppShell or account navigation.
Do not introduce route/account keys, source-prop navigation, automatic reloads,
or a click-time lazy spinner for primary surfaces. Authorization revocation still
clears stale capabilities and account data; retained presentation grants no access.

For acceptance, exercise Chat → Tasks → Chat repeatedly, first-visit internal
links, approval notifications and Back in the actual target app. Verify unchanged
document identity and shell/header geometry, preserved draft/scroll/streams and
correct employee/account scope. Compilation or an HMR update is not that proof.

## Remote bootstrap navigation

Bootstrap results belong to the complete device/view/chat target. Clear old errors
before committing a changed route, including recents, internal links and history
navigation that bypass the employee selector. Employee changes also clear runtime
readiness. Late auth responses must match the current device, view and session.
Pending targets show loading; resolved unavailable or denied targets retain their
normal recovery state.

## Managed identity bootstrap

Shared browser and native mobile bootstrap verify enabled managed computers against
the source-bundled ID-to-SHA256(SPKI DER) anchors in
`packages/crypto/src/managed-device-identity-anchors.ts`. These hashes identify the
registered signer; they grant no account or team access. The existing authenticated
bootstrap and full RSA transcript verification still bind the account, device,
session token, client keys, server key and expiry. An unexpected managed key or
conflicting account-scoped browser/new-native stored pin fails closed. Runtime flags cannot establish
managed trust, and automatic registered verification never claims human verification.

Personal computers retain target-local fingerprint verification, and explicitly
configured desktop approval codes remain required. The existing shared approval
dialog keeps its six-digit-code layout with a monochrome palette.

Regenerate only from a reviewed registry using
`node scripts/workspaces/generate-managed-device-identity-anchors.cjs --write` on a
fresh output path; `--check` compares the bundled bytes to the current reviewed
registry. The generator rejects duplicate IDs or keys, weak RSA keys and incorrect
declared fingerprints.

The browser's native adapter independently re-verifies the bundled managed anchor
and full proof against the native vault's public keys before calling the existing
bridge. For legacy native JavaScript, its `identityVerifiedByUser` wire field means
out-of-band pin admission, including verified managed administrative trust. Only
this adapter serializes that bit for a proven managed identity; the shared result
and UI still report human verification as false. Legacy native then independently
verifies the proof, account, session and local keys before storing the admitted
fingerprint. It can replace an older cached managed fingerprint with the current
registered signer after this full verification; the new native verifier retains
strict mismatch denial. Unknown/personal computers keep the original pairing
flow. No account access or device/registry key rotation is granted by this shim.

## Employee connection recovery

Bootstrap initialization and errors belong to the explicit employee/chat route.
When the route changes, render it as pending before the auth effect begins; do
not reuse a settled error or runtime-ready flag from the previous target.
Completion of an asynchronous auth read must still match the current device,
chat session and view. Settled current-target failures retain their existing
login, two-factor and unavailable recovery behavior.

The employee-unavailable fallback uses `RemoteWorkspaceHeader` inside the standard
`aglit-new-chat-main-shell` spacing. Keep its employee selector, new-chat action,
recent-chat menu, Tasks link and Account dialog available without admitting the
unavailable employee's runtime content. A previously admitted shell may stay
mounted, hidden and inert; readiness and API authorization remain revoked. A selector-only navigation bar loses the
shared layout and recovery controls. Navigation targets remain subject to the
existing authenticated bootstrap and chat reads.

Signed-out mobile Account navigation reveals the existing native sign-in screen
over the retained computer surface. Native code owns OAuth, credentials and
encryption keys. A provider button preserves its selection and starts that provider's native
OAuth directly; it must not open a second provider picker. Older WebView documents
can use the app-owned `aglit-mobile://close-chat?provider=google` handoff, handled
by the HMR-updated native JavaScript without replacing the mounted document. Optional Aglit sign-in must remain available while the local
computer is opening or has failed. The explicit `aglit-ai://account` app link
opens that same native screen without resetting the computer or its WebView.
Failed provider startup must clear the busy state and render an error rather
than silently discard the failure.

Normal mobile startup presents the WebView document's loading UI directly.
`MobileAuthenticatedWebViewPage` must not cover it with a native spinner,
"Opening chat" label, or sign-in shortcut while waiting for chat readiness.
Before a document source is available, keep the native background neutral. Native
recovery controls remain for missing employees, bootstrap errors, document load
failures, and the bounded timeout before the shared shell appears. Rendering the
WebView does not grant chat, voice, or employee-runtime authorization.

Once the native signing/crypto bridge is ready, mobile runs the same scoped auth
check and client-key enrollment as web. Do not wait for a restored remote session
before starting the flow that creates it, or dispatch a second native repair from
the new-chat loading panel. The backend's `viewerAuthorized` plus
`requiresKeyEnrollment` response permits enrollment only; full verified session
and encryption material still gate runtime readiness. Sign-in and 2FA challenges
use the existing shared recovery UI. The shared loading component shrinks to fit
the visible space above the composer when the keyboard opens.
Mobile transport readiness recognizes the scoped native crypto bridge and its
public client/server keys; it must not require private keys or an AES key in the
WebView. The native owner still verifies account, device, session and signed
identity before committing or using that material.

```mermaid
sequenceDiagram
  participant Native as Native crypto bridge
  participant Web as Shared loading/auth flow
  participant API as Scoped auth API
  Native->>Web: Bridge ready (native vault keys available)
  Web->>API: Check account and selected device access
  API-->>Web: Session, key enrollment, or challenge
  Web->>Native: Request vault-backed key operations if enrollment is needed
  Web->>API: Enroll keys through existing authenticate request
  API-->>Web: Session and signed device identity proof
  Web->>Native: Verify and commit scoped session
  Web->>Web: Enable runtime only after verified bootstrap completes
```

## Remote request authorization

`resolveRemoteRouteInputs` owns path/query/header/cookie precedence. Parent and
standalone workers install the same `createRemoteRequestMiddleware` before
assets, metadata, or tunnel dispatch. Its immutable context is bound to the exact
Request and records the verified principal, canonical target, selected device,
workspace, and visible approved device records. A second installation reuses that
proof; raw IDs, attribution objects, and boolean markers do not grant authority.

Every supplied device/workspace scope must be approved. Workspace lists include
only approved devices assigned to that workspace; managed team policy overrides
stale ownership records. Session/challenge hints and default selection are
resolved at the boundary, and auth/bootstrap/retries consume its selected record
without reopening global or deterministic selection. An auth request without an approved online device fails without exposing stale
managed entries.

Human authentication uses the common account verifier and bearer extractor.
Ambient session mutations require CSRF, and cookie WebSockets require the supported
browser Origin. Managed publishers and employee delegations retain exact method,
path, body and target capabilities; failed proofs never fall back to a human
cookie. Browser session nonce/signature headers are a separate runtime protocol.
Exact session-sync/notification routes authenticate their submitted credentials
in their own handler and receive no viewer/device metadata authority.

Workspace vanity routing is retired. `x-aglit-vanity-subdomain` is rejected with a
metadata-free 410; workspace and employee IDs are the supported routing inputs.
Public login/static/branding responses cannot select a desktop tunnel. Managed
device tunnel aliases remain transport addresses after authorization.

The focused `security-remote-scope.test.ts` matrix exercises both workers,
pre-dispatch denial, actual shell/auth metadata, credential provenance, CSRF,
WebSocket Origin, signed publisher conflicts, and Pipeline session handoff.

`viewerAuthorized` describes account permission to reach the selected device.
`authenticated` describes the runtime session, and only a complete runtime
session/key response may set it true. Full GET/HEAD auth requests reach the approved
tunnel; gateway metadata and unreachable-device fallbacks never fabricate runtime
authentication. Runtime challenge flags and `deviceIdentityProof` remain intact. A device that
does not require 2FA returns `requiresKeyEnrollment: true` until a real client-key
POST completes; it never reports account permission as runtime authentication.
Client key enrollment and signed identity verification must complete before the
client marks cached encryption material ready.

## Opening existing chat links

An explicit employee-device/session route can resolve before its conversation
owner is known. Do not gate its authenticated history read on `agentId` or assume
the selected employee is the chat owner. The URL's device takes precedence over
retained page context. Saved owners are hints; only a fresh authorized conversation
read supplies the owner committed with the resolved device and session.

If discovery returns a different owner from the cached conversation, refetch the
actual owner's history with a fresh protected read before delivering the snapshot.
Never combine the old owner's cached messages or tools with the newly resolved owner.

Task identifiers still resolve through the authorized task binding and a protected
read of the bound existing conversation. Permission denials remain terminal;
opening a link never creates or launches a chat. Account and navigation changes
continue to invalidate pending route results and cached history.

```mermaid
sequenceDiagram
  participant Route as Existing chat link
  participant Read as Scoped authenticated read
  participant Store as Remote route store
  Route->>Read: Explicit device/session, optional owner hint
  Read-->>Route: Authorized conversation and actual owner
  Route->>Store: Commit device/session/actual owner together
  Note over Read,Store: Denied reads never commit or launch a chat
```

## Restoring activity in employee chats

The authenticated per-chat event stream sends `session_activity` with its current
`ActiveSessionSnapshot` after connecting. The shared chat controller reconciles
that snapshot using the chat's explicit device, workspace, agent, and session.
This restores run controls after refresh even when the page's global activity
stream belongs to another employee. A reconnect for the same locally stopped
invocation does not resume it; a replacement invocation can resume the chat.

Conversation hydration must also adopt changed waiting-for-user, approval,
placeholder, and pagination state when the transcript row count stays the same.
Snapshot equivalence compares every message's identity, text, send status, and
verified speaker, plus tool execution/approval state. Keep this comparison bounded
to declared fields; nested tool payloads may be large or cyclic. Cover cache-to-
server transitions through the conversation store and the mounted hydration hook.

An admitted queued follow-up clears the preceding turn's durable `completed`
marker before launching its unlogged native continuation. That launch is not
classified as an explicit logged user follow-up by the provider request handler.
The reset reads current config inside the write queue and preserves `stopped`,
`cancelled`, and Stop audit records. Otherwise a healthy resumed provider is
projected as ended and refresh restores incorrect run controls.

Approval rejection messages remain visible in history but do not supply automatic
chat titles or the first-request title preview. Filter `tool_rejection_reason`
metadata in both full and lightweight history; treat legacy `Rejected by user`
text as a generic title so it cannot displace the conversation objective.

Automatic naming establishes a title once. Resuming a chat, handling follow-ups,
or attaching its existing task preserves an established title, including agent
and legacy titles. Only placeholders can be replaced automatically; explicit
user rename remains available. Make the preservation decision inside the session
config write queue and propagate the applied title to task metadata and events.

Global activity snapshots carry their selected employee scope. An absent chat
from a different device is retained, while account/workspace invalidation still
clears all activity. Live provider ownership takes precedence over stale completed
or interrupted history; clarification waits and approval state retain their own
semantics.

```mermaid
sequenceDiagram
  participant Chat as Restored employee chat
  participant Owner as Authenticated employee stream
  participant Store as Shared activity store
  Chat->>Owner: Subscribe with explicit chat owner scope
  Owner-->>Chat: session_activity snapshot
  Chat->>Store: Reconcile matching owner and invocation
  Store-->>Chat: Current run controls or clarification wait
  Note over Store: Another employee's global snapshot cannot discard this chat
```

## Sending-conversation device identity

Task and chat origin links use the verified signing device identity when supplied.
Otherwise, use `RemoteAccessService.getRegisteredDeviceId()`, the same resolver
used by device registration. It preserves configured managed-runtime guards and
the persisted `remoteAccessDeviceId`; a VM hostname hash is only the registration
fallback. Never duplicate this policy in provenance with environment/hardware
fallbacks. Employee directory, discovery, task dispatch/control, receipt migration,
and device metadata use the same resolver. The hardware hash helper is private to
registration/diagnostics; it is not an exported routing resolver. If resolution
fails, omit provenance and reject employee operations rather than emit or use a
hardware identity.
Preserve the sending session and workspace; never substitute the receiving
conversation or infer access from a link.

```mermaid
flowchart LR
  Registration[Remote device registration] --> Identity[Registered device ID resolver]
  Provenance[Sending chat or task provenance] --> Signer{Verified signer supplied?}
  Signer -->|No| Identity
  Signer -->|Yes| Signed[Verified signing device ID]
  Identity --> Origin[Source session and workspace link]
  Signed --> Origin
```

## Agent settings: permissions and team access

The Agent Settings dialog has separate Permissions and Access tabs. Permissions
shows the agent's tools and website, folder, and app capabilities. Access opens
the existing authenticated team access policy: allowed emails, invitations,
approval requests and delivery status. The Console User Settings → Teams section only returns
teams authorized by the signed-in user’s current membership. Managing invitations
requires accepted team_admin membership. It manages whole-team invitations and shows the agents included in each team. New users must
accept the canonical welcome invitation before whole-team access is granted.
Retired email lists and wildcard rules do not authorize access. Previously
verified exact-device memberships retain their original agent scope until
revoked or replaced by an accepted whole-team invitation.
The selected
workspace's team identity takes precedence over the device's employee team.
The backend policy remains authoritative for access and management rights;
showing a tab or selecting a team never grants permission.

```mermaid
flowchart LR
  Settings[Agent Settings] --> Permissions[Permissions: tools and profiles]
  Settings --> Access[Access: selected workspace team]
  Access --> Policy[Authenticated team access API]
  Policy --> Emails[Allowed emails and invitations]
  Policy --> Whitelist[Email whitelist]
```

## Employee switch loading

Employee selection keeps the account shell, selector and new-chat composer mounted
while bootstrap is `booting` after a previously authorized session. The selected
desktop area and selector show connection progress; runtime readiness and sending
remain disabled until the new scope passes authentication. Initial bootstrap and
login/2FA/error states still gate the shell. Route selection never grants runtime access.

```mermaid
flowchart LR
  Ready[Authenticated shell] -->|Select employee| Pending[Retain shell; show selector and stream progress]
  Pending -->|New scope authenticated| Ready
  Pending -->|Login, 2FA or access failure| Gate[Replace shell with auth or error gate]
```

This guide now lives in the [aglit-remote-development skill](../../skills/aglit-remote-development/SKILL.md). Its [maintained reference](../../skills/aglit-remote-development/references/guidance.md) preserves the detailed guidance.

## Disabling automatic task triggers

The chat's Scheduled task card opens Active triggers. Disable triggers clears all
triggers through the existing authenticated `p1_task` update action on the linked
task's agent, session, device, and workspace. It keeps the task, status, sequence,
and run history. The backend clears the next scheduled run when triggers change.
An in-flight run is not cancelled. The dialog blocks repeated submissions, displays
save failures for retry, and hides the card after a successful save while refreshing
persisted task state. Configure triggers again from task settings to restore them.

### Open-chat identity

Unmodified internal chat and message-attribution links open or restore the source
windowed chat through the authenticated dock. An identity-scoped reveal request
scrolls that window into view after mount. If the source is currently expanded,
return it to its windowed layout rather than opening the legacy drawer. Modified
clicks and unsupported or external URLs retain normal browser link behavior.

An opened web chat belongs to the complete `(deviceId, workspaceId, agentId, sessionId)` tuple.
Dock merging, presentation state, attention dismissals, React keys and transcript reads must use
that identity. Session-only actions may resolve a unique saved chat; collisions require an
explicit descriptor and must never select the first owner. Switching teams on one device retains
the authenticated outgoing chat just as switching devices does.

Explicit task/chat opens commit the dock's horizontal reveal position before
acknowledging the request. Hydration and saved-layout updates must not leave the
requested open window off-screen while a smooth reveal is still pending.

Dock descriptors remain persisted per account. Transcript checkpoints use account-scoped v4
session storage and exact owner metadata; account changes cancel pending checkpoints and clear
in-memory transcripts. Legacy dock descriptors keep their recorded identity, including unknown
scope. Unknown-account v3 transcripts are rehydrated from the authenticated owner rather than
adopted into a new account. A matching session ID never authorizes retargeting an older descriptor
or cache entry. Authorized-scope filtering and authenticated owner validation remain required.

Saved-window authorization and dock history hydration each use a fifteen-second scoped
read budget, including authentication. A stalled device must release its shared queue slot
so another device's windows can load. Timeouts preserve saved descriptors, deny unverified
history, and use the existing hydration retry/error controls. Ordinary dock hydration keeps
the existing authorized transport; a deadline alone must not force a separate authentication
handshake for every chat. A bounded read cannot join an unbounded in-flight read.

## Recent-chat request controls

In remote recent chats, the yellow warning control beside Filters opens the shared pending-requests dialog, with Clarifications first and Tool approvals second. Request inventory uses the authorized original-chat API and remains independent of recent-chat filters. Keep nested dialogs above their parent menu through the shared overlay layer context. Filters remain an anchored popover on mobile and render above the island controls; track anchor and panel resizing as well as viewport movement.

## Recent chat performance

The shared web/mobile WebView history path uses fresh route authorization, a bounded initial transcript, and encrypted local restart snapshots. See [recent chat history cache](recent-chat-history-cache.md) for its request sequence, limits, invalidation, and offline boundary.

### Existing-chat startup

The shared remote chat route can use an exact device/session dock owner as a routing hint before employee bootstrap completes. It still makes a fresh authenticated scoped chat read before mounting any history; saved identifiers never grant access. Route reads use an eight-second transport timeout with one existing transient retry. The route loader offers retry after eight seconds and becomes unavailable after twenty seconds, including when bootstrap context never arrives. Late results cannot mount a timed-out route, and a retry starts a new route revision.

An early failed read stays loading while authentication bootstrap is pending. Authentication completion retries that failed read, but retains an already freshly authorized chat instead of unmounting it and issuing a duplicate read. Authentication loss, account/device changes, explicit retry, and failed foreground recovery still invalidate the authorized generation.

Fresh chat permission reads must pass the target chat's runtime-session ID to the scoped transport, just like ordinary chat reads. The supervisor can retain a running chat on an older runtime; its handshake and protected GET must resolve to that same generation, with separate connection-cache entries.

## Recent desktop connection reuse

When a visible authenticated user switches employees, a healthy stream-only desktop viewer without microphone or speaker audio can be parked for 30 seconds. The cache holds at most two viewers and keeps account, agent, device and display scope separate. Returning to that scope attaches the existing media and input handlers; an unhealthy or expired entry is closed and a fresh session is created. Hidden pages, page exit, public authentication repair and cross-tab principal changes release parked viewers. Concrete chat sessions and audio capture do not enter this longer cache.

## Human participant scope and refresh

The default Tasks view means human participation, including the original requester and
persisted human members inherited through the parent task/Project. The owning agent is
not the human requester. Hydrating a task must never replace its persisted requester
with the current viewer or a reused authentication context. Child creation inherits the
authorized parent audience; independent work created from an existing task/chat inherits
that source conversation's humans without changing its hierarchy.

The backend returns read-only `Task.participantEmails` on bounded task pages and exact
reads. Resolve only exact owning-agent session paths and bounded canonical ancestry;
missing or cyclic ancestry does not fall back to the device owner. This presentation
filter never grants access or replaces consolidated authorization.

On refresh, saved task windows and attention opens wait for that participant projection.
Nonparticipants are removed from the saved layout without acknowledging another user's
reply. Explicit clicks remain intentional navigation through normal authorization.
Initial notification stream history must not open windows: only events created after
the current account listener started can request automatic opens. Audience resolution
also applies at the shared notification publication boundary.

```mermaid
flowchart LR
  Parent[Authorized parent Project or task] --> Members[Persisted human participants]
  Members --> Child[Child chat audience]
  Members --> List[Default My tasks view]
  Members --> Attention[Scoped live attention]
  Restore[Refresh saved windows] --> Verify[Resolve exact task participants]
  Verify --> Mine[Restore participant windows]
  History[Replayed stream history] --> Reconcile[Reconcile without opening windows]
```

Employee bootstrap errors retain the shared employee selector and recovery page on web and embedded mobile. Error recovery must not mount the failed runtime or grant runtime readiness; selecting another employee restarts the existing scoped authorization flow.

Remote bootstrap repair must verify the device proof with the existing signed-in account and selected device. Pass the same account/device identity scope used by scoped remote requests; never infer the trusted account from a claimed response email. A missing local account or selected device remains an authentication failure.

Native background reads for other employees use version 1 of the bounded device-read bridge, rather than creating browser-private-key scoped connections. Its canonical inputs are `packages/types/schema/mobile-native-device-asset-read.schema.json` (the root device's latest desktop thumbnail only) and `mobile-native-device-recent-chats.schema.json` (finite `LIST_CHATS` queries). Unknown fields, target/query ambiguity, missing account/device access, and identity-pin mismatch are denied before network work. Requester email is a display filter and never an authorization principal.

The native owner verifies the account's current device catalog and local pin, then uses that target's native-held session and existing native keys. Missing sessions or one 401 may refresh through the canonical authenticate/proof-verification protocol; 403 is terminal. Background repair never generates keys, pairs a personal device, switches the selected employee, or changes its active token/AES context. Scope, keys, catalog, session and pin are rechecked before returning nonce/status-authenticated results. New native bundles advertise bridge version 1; older bundles retain selected-device behavior and fail fast for unavailable off-selected capabilities.

Reads allow four concurrent operations with bounded queue admission and cancellation, a 20-second client budget and 15-second native budget. Images are capped at 4 MiB and encrypted response text at 8 MiB. When the native fetch implementation exposes a stream, the reader enforces the cap during reading. Without streaming, the cap applies after `text()` allocation; it is not a strict network-memory bound. Physical-phone validation must cover that transport, fresh-session refresh, employee switching and logout isolation.

```mermaid
sequenceDiagram
  participant Web as Shared WebView
  participant Native as Native device-read owner
  participant Device as Target runtime
  Web->>Native: Typed thumbnail or Recent read
  Native->>Native: Account, catalog, pin and scope checks
  Native->>Device: Target-specific signed/encrypted request
  Device-->>Native: Nonce/status-bound encrypted response
  Native->>Native: Recheck scope and pin; enforce result bounds
  Native-->>Web: Image bytes or Recent JSON
```
# Homepage downloads

The public homepage has two actions: **Download** and **Console**. Download selects
the supported computer's installer directly, without a sign-in or an intermediate
download page. Old `/download` bookmarks return to the homepage.

Apple Silicon Macs and Windows 11 Intel/AMD computers are supported. Other or
unconfirmed platforms see a disabled Download action and the support caption.
A supported platform also stays disabled until a public, schema-valid release
manifest and its matching asset are available; pending installer validation must
never enable an unavailable or unreviewed release.

Homepage publication and installer publication are separate release boundaries.
Do not hold the homepage wording correction behind an unfinished installer, and
do not treat publishing the homepage as proof of installer acceptance.

A viewer that is disconnected when returning from background must enter the bounded foreground reconnect path, including a real blur/focus return without a document visibility transition. Keep connected peers intact and preserve the remote capture stream and session; an ordinary already-visible focus event must not be treated as a background return. Verify advancing video and visible input after reconnect, separately from runtime/capture readiness.

Desktop WebRTC cleanup must report a confirmed closed peer to its generation supervisor even after removing it from the renderer's current-host map. Do not release a retained pin when close fails, state is nonterminal, or a replacement owns the same session. Signaling-session absence alone does not establish renderer closure or authorize retiring an old generation.


### Mobile keyboard dismissal

The new-chat composer may retry initial focus while its authenticated WebView lays out. Once the user closes the keyboard with native Done/Back or blurs the composer, pending retries and page-resume handlers must respect that dismissal. Only an explicit tap on the composer or a new navigation into the chat page should request the keyboard again. Detect both editor blur and the keyboard viewport expanding while DOM focus remains. Never use a document-wide click listener to reopen the keyboard after toolbar actions.

Verify dismissal stays closed past the initial 20-second focus window, text survives dismissal, and tapping the composer opens it again. Responsive browser captures validate layout only; the native keyboard behavior requires a physical phone.

- Timeline tool preview thumbnails use one primary action to focus the saved target or open the larger preview. Keep the compact preview free of an extra Audit overlay; execution records remain available through the normal tool detail surface.

The new-chat desktop frame clips hidden drawers without creating a scroll container. Focus must not move the whole frame sideways: a retained horizontal scroll offset can hide both the live stream and composer at phone widths.

Task toolbar actions use one 8px gap and matching 36px phone / 40px larger-screen controls. The pending-approval action uses the same bordered neutral button surface and active state as search and filters.

Compact approval actions also use the neutral icon/hover colors of adjacent controls, including Recent chats.

Attachment picker siblings must have distinct stable React keys, including app, camera, audio, video and sketch dialogs. Reusing one storage key across different picker types leaks dialog portals during composer redraws and repeats native window-list requests. Preserve the storage-key reset by prefixing each picker identity.

Recent chats uses ApprovalOversightLauncher for its request inventory; keep its neutral icon and hover surface aligned with PendingApprovalsButton.

The responsive chat-open and narrow/short mobile-stream frame overrides must also use overflow: clip; overflow: hidden there overrides the base rule and reintroduces focus-driven horizontal scrolling. Fullscreen viewer clipping remains independent.

Below the desktop breakpoint, the task action row spans the content width. Keep search, filters, and approvals on the left, with the Board/List/Timeline group pushed to the right edge; an expanded search field occupies the next row.


## Native host chat history

An explicitly disconnected enrolled Mac viewer reports native `disconnected`
state and shows Connect. That action is accepted only from the trusted Console
main frame with the original native owner and original managed enrollment; it
cannot select, start or replace a VM. Unintended transport loss keeps connection
intent and the automatic recovery presentation. State polling never creates
connection intent, and Disconnect, Quit and update cancellation retain their
existing native cleanup semantics.

Native host chat history reads use the same finite 30-second budget as the native
request bridge. A dock that disables transient retries must not impose a shorter
8-second deadline on that transport.

Protected chat receipts remain bound to the original enrolled physical device.
A fresh response must name that exact device before recording a presentation
hint. When native route state uses the configured agent's presentation alias,
map only the hint's route key through the existing native device comparison.
Keep the receipt's physical identity, account, agent, session, workspace,
connection epoch and invalidation checks; the alias never grants API access.
