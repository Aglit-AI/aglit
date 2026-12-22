# Shared device enrollment

## Current flow

An accepted team member starts enrollment. Reachable trusted team computers receive
their existing local approval challenge automatically; no computer picker is shown.
The user approves on any one device and enters its Anywhere Access code once.
Console and CLI use the same runtime-api function. Requests and code-bound PAKE
verification have at most four concurrent operations, with no background polling.
The code is never sent in plaintext to the provider. One valid signed approval
gives the client a certificate it can present to each trusted team computer.

Entry reuses OneTimeCodeField. Entry and the existing code generator share the
same RemoteSecurityCodeDialog and TwoFactorHeader as ordinary 2FA. There is no
computer selector. The native window renders this surface directly at full height,
with its header at the top and actions at the bottom, without a nested backdrop. The
separate synthetic preview route has been removed; the saved screenshots show the
actual account-settings enrollment UI.

OPAQUE pairing binds the account and client signing/encryption keys. The approving
computer signs the enrollment using its existing decentralized team roster.
The receiving computer verifies that certificate and the client's key proof when
the client connects. A provider roster cannot install peer trust. A computer without existing team
trust fails closed rather than trusting server-supplied keys.

A Personal team roster belongs to its owner account. Invited members use it too:
the approving computer issues a member grant only after the current membership
check passes, and every computer repeats that check before it accepts the grant.
Other uses of the Personal roster stay owner-only. Each computer reads removed
members for the same roster, ends their sessions and keys, and saves a removal
time. Grants approved at or before that time stay refused after a new invitation.
A key revoked on a computer still needs that computer’s own code.

The client retains its signed certificate and supplies it with a fresh possession
proof on connect or reconnect. The approving computer does not contact peers or
retry historical enrollment deliveries. This works with the approving computer offline. No private
keys transit the relay. Certificates bind exact recipient
computer identities and do not expire: a device stays approved until it is removed or
signs out. The `expiresAt` they carry only satisfies versions released before 2026-12-22,
which still refuse certificates older than 30 days. Requests to change team security do expire. Native CLI client signing and ECDH private keys persist in
its original private account/profile; enabling Anywhere Access is not required to
create a client identity.

A membership check on use/reconnect can only remove locally trusted peer keys.
It cannot introduce keys from the provider. Checks have a 30-second cache and no
background polling. New enrollment performs a fresh check. An outage retains the
last roster. A removed peer cannot mint new grants once removal is learned;
independently pinned clients and established sessions remain separate. Revocation
does not remove malicious scripts or data already stored on a computer.

Anywhere Access enablement and the shared Teams security-code toggle belong in
local user settings, with fresh Touch ID or Windows Hello approval on the original
computer or Host. They are not public API-client mutations. The shared backend
2FA default is enabled; explicit existing settings are preserved. Teams includes
the native store links and shared-VM recommendation. The standalone Teams page
has been removed.

## Local behavior verified — November 3, 2026

- Real Console Teams dialog: shared 2FA code component, no selector. One code
  completed enrollment while the second full source Desktop API was stopped.
  Success: “Approved. Enrollment is shared with your trusted team. Offline
  computers connect when they return.”
- Real local Worker and two full source Desktop APIs: one fresh client code
  approval issued one certificate; the encrypted team relay delivered it to the
  second computer, which persisted the exact signed grant. Exchange: 843 ms.
- With the second API stopped, another fresh client completed single-code
  enrollment in 680 ms. The approver was then stopped and the second API restarted:
  the second computer accepted the carried certificate and fresh client-key proof
  without any second code or online issuer.
- Existing isolated fixture trust was restored from the exact previously approved
  roster before these checks. This verifies reuse of existing team trust, not
  establishment of trust from a provider list.
- Actual source-native CLI: normal Google sign-in in its original isolated profile,
  normal invitation acceptance through the Teams API, one-code request, one private
  code-file submission, and `complete: true`. Accepted membership authorizes roster
  discovery; physical code pairing still authorizes the new client. Unknown teams
  returned 403. Multiple-code input was rejected before dispatch.
- Native CLI setup opens Desktop with `requiresLocalApproval: true` instead of
  calling the removed direct-enable mutation. Access remained disabled, 2FA on.
- Earlier focused security checks covered PAKE/session binding, proof possession,
  certificate tampering/expiry/replay, revocation persistence, cross-team relay
  denial and team-move removal while preserving an established client session.
- Approve sign-in / Don't allow gates code display. Native private reads mask the
  code and copying is denied until the owning frame approves the exact challenge.
  Component checks exercised approval, denial, request replacement and foreign
  renderer rejection. Account settings stay mounted when the selected employee
  becomes unavailable.
- Original physical Iris: actual production Windows Hello helper accepted a real
  PIN approval and rejected cancellation. Original Mac: Touch ID unavailable and
  approval failed closed. These are native helper checks, not full Host/VM saves.
- Focused syntax checks and the canonical isolated JavaScript main compilation
  passed. The shared Vite CommonJS dependency cache needed explicit
  `AGLIT_VITE_FORCE_OPTIMIZE_DEPS=1` to rebuild. Its immutable URL also needs a
  source-content hash: Vite now includes the shared Teams CommonJS hash in its
  dependency configuration, and actual reload loaded the new module URL correctly.

Evidence is outside Git in `~/.aglit-ai/pipelines/team-enrollment-e2e`:
`live-second-device-approval.png`,
`windows-native-auth-result.json`; CLI request/result logs are under `/tmp`.
No production deployment, employee identity migration or mobile simulator was used.

## Additional shared-component verification

- Both full source APIs received their local approval challenges. One code from
  the second computer completed enrollment and its signed encrypted broadcast was
  persisted by the first computer (792 ms). The user did not select a computer.
- The second/approving API was stopped; the first accepted the carried certificate
  and a fresh client-key possession proof without another code or online issuer.
- Real CLI request fanout plus a code from the second computer returned complete.
- Actual Console, after dependency-cache repair, completed verification through
  OneTimeCodeField with the second computer offline and showed the final approved state.
  The final surface reuses the ordinary 2FA header and has no computer picker.
- This verifies actual local challenge creation on both source APIs. Separate
  physical native popup acceptance on every platform is not established by those
  API observations.

## Live viewing acceptance — November 3, 2026

- Cleared both isolated fixtures' prior remote sessions. The second fixture first
  displayed the ordinary 2FA gate, proving an old session was not granting access.
- Paired the first fixture through the ordinary RemoteTwoFactorPage with one code.
  Switched to the second computer through Console's employee picker without
  entering a second code. A separate cold-opened tab also displayed its live view.
- The second fixture ran the full native Desktop publisher, not only dev:api.
  Video rendered at 1920×1080 initially, adapted to 1440×1080, and playback advanced
  from 9.74 to 79.29 to 212.00 seconds. A second viewer advanced to 124.83 seconds.
- Used the remote video to click Approve sign-in on a task-owned native test
  prompt: it revealed its code. Clicked Cancel through the same remote input;
  the prompt closed, pending layout challenges became zero, and the viewer's
  authenticated session remained active.
- Inspected the actual native window through the live stream: it fills its own
  white window, reuses the ordinary 2FA header, and anchors actions at the bottom.
- Fixed the real integration gap found by viewing: browser endpoint keys were
  scoped per computer and could not satisfy another computer's signed grant.
  Shared enrollment now has an account/client IndexedDB identity containing
  non-extractable signing and ECDH CryptoKeys. Grants are selected only after
  issuer-pin/signature verification, proofs use that exact private signing key,
  and each computer retains its own scoped server key and derived AES channel.
  Ordinary human-code pairing establishes the same identity; native-vault mobile
  keys are not exported or replaced by this browser path. Public-client TypeScript
  compilation passed after the change.
- These are two isolated development runtime profiles on the original Agle
  physical host. This verifies full Console transport/publisher/input behavior;
  it does not claim a cross-physical-host test or close the Host/VM/mobile gates.

## Remaining original acceptance gates

- [ ] Full original Host-to-VM settings save and persisted readback with actual
  Windows Hello/Touch ID, cancellation and navigation during approval.
- [ ] Both local settings toggles reflect the same persisted value after a save.
- [ ] Native mobile signing/enrollment on the actual app without exporting keys
  into the WebView. Native Teams setup currently directs users to desktop Console.
- [ ] Positive Mac OS approval on a Mac with configured Touch ID.

These gates remain open; the completed single-code Console/CLI and offline checks
must not be represented as full native Host/VM/mobile acceptance.

## Revoke a trusted client

Anywhere Access lists remote client sessions grouped by signing key. Each row
has Expand and Revoke controls; the local computer is not a revocable client.
The existing local-owner DELETE remote-session route now revokes every session
for the selected signing key, cancels matching pending pairings, clears cached
E2E/device keys, and keeps a durable enrollment-revocation timestamp. Carried
certificates for a revoked key cannot silently restore trust, including certificates
with a later timestamp. A fresh locally approved code pairing on each destination
can restore access; deleting a key on another computer is not possible.

The original device persists the exact trusted peer roster and revocation intent
before changing local trust. Peers receive signed, sealed revocations and
team-security messages through the enrolled peer endpoint. For updated Tailscale
account servers, the Desktop resolves a current, proof-registered HTTPS route
for each authorized peer identity and sends the sealed message directly to the
device. The account API reads the existing route registry for discovery. Message
authentication, replay protection and revocation acknowledgements remain on the
receiving device. During a mixed-version rollout, older account servers and
deployments using other transports retain their existing delivery path. Devices
validate the current team, account, source identity, destination key and nonce and
acknowledge revocation after persisting it locally. A local outbox records peer acknowledgements. Security inventory
reads report delivery status without driving delivery. The remote gateway starts
a device-owned retry controller immediately and every five seconds, independent
of settings visibility. Each pass attempts at most four peers; failed peers and
jobs rotate so an
offline peer cannot starve others. Retries cannot expand to a new team or silently
substitute a changed peer key. No cloud resources or cloud revocation state are
created.

A device with a saved team 2FA preparation reads the committed proof from its
enrolled teammates when its verified Tailscale route returns. One route discovery
serves the recovery pass. The device tries at most four teammates, stops when it
verifies the full signed quorum, and backs off when the proof is unavailable.
A device that already acknowledged a change to require 2FA enforces it while
waiting for the quorum. Decreasing the requirement still requires the full proof.

A partial broadcast is reported as pending rather than completed. Offline peers
cannot learn a revocation until reachable. Local SSH sessions revalidate every
second, encrypted push recipients require a currently active client session, and
WebRTC sessions created through authenticated client requests are bound to that
client session and removed when its trust is revoked. Existing unbound WebRTC
sessions acquire a client binding when read by an authenticated viewer. Revocation
cannot retract already delivered codes, data, or commands already performed.

```mermaid
flowchart LR
  Row[Revoke client] --> Intent[Persist exact peer scope and intent locally]
  Intent --> Key[Revoke key and sessions locally]
  Key --> Transport[Existing signed encrypted peer transport]
  Transport --> Peer[Verify source, team, account and replay nonce]
  Peer --> Persist[Persist revocation and stop access]
  Persist --> Ack[Record peer acknowledgement locally]
  Transport --> Pending[Keep unavailable peers pending]
```

Source qualification on November 5, 2026 used two task-owned clients with actual
PAKE pairing and device-local persistence, plus native OpenSSH. It observed token
and encryption-key denial, pending-pairing cancellation, encrypted-push recipient
denial, active SSH termination, new SSH denial, viewer-lease removal, unaffected
control-client access, and denial after a service restart. These checks do not
establish release adoption or physical-device/peer-relay acceptance.

Revocation uses the destination’s local receipt time when invalidating existing
sessions, rather than comparing session creation times from different clocks.
Duplicate deliveries preserve that receipt time so they do not undo a subsequent
explicit local code approval. Certificate-based silent enrollment stays blocked
for the revoked signing key; it cannot manufacture re-approval from a newer
certificate timestamp.

The two previously configured, idle Peer A/Peer B development profiles also ran
the current signed, sealed peer admission middleware through a loopback relay.
Both denied the selected task-owned client after acknowledgement while retaining
a separate control client. A simulated unreachable peer remained pending; retry
after reconnect acknowledged the durable job and denied the client there too.
Only task-owned client sessions were added/revoked. The original QA identities,
accounts and peer rosters were retained, and the bounded peer processes stopped.
This is multi-profile source acceptance on Agle, not distinct physical-machine or
installed-release acceptance.


November 5 follow-up security audit closed two source-level gaps: retry delivery
had depended on reading settings, and a second native process could merge an
in-memory WebRTC lease back into the on-disk inventory after deletion. Revocation
now also writes a deny-only, per-auth-session native marker; every synchronous
stream-inventory read prunes marked leases, including previously cached leases
in other processes. Failed marker reads deny access. A newly approved session
uses a new session ID and is unaffected by an old marker.

The inventory response advertises `revocationProtocolVersion: 1` and an explicit
`pendingRevocations` count. Successful inventory reads remain successful while
peer acknowledgements are pending, preserving pairing-dialog consumers. The UI
disables Revoke when connected to an older backend without this capability.

Bounded actual-source checks passed with an independent child process caching
both viewer leases before revocation: only the revoked lease disappeared on its
next read. The two existing idle QA profiles also passed offline/reconnect
revocation using the autonomous controller, without a settings read or explicit
retry call. Actual PAKE, native SSH, persisted restart denial, push eligibility,
control-client preservation, cross-account rejection and nonce replay rejection
were rechecked. The relay in that check was loopback forwarding of actual signed,
sealed requests; it was not the full production Worker/private tunnel path.

The live private Dev browser reached device verification and subsequently stayed
at Connecting. The running Dev API did not advertise the new protocol. No normal
browser-to-owner Revoke journey, distinct physical-device acceptance, deployed
Worker path or installed-release security acceptance is claimed. Those remain
release gates; source/manual service checks are not a substitute for them.


Active SSH revocation is also delivered directly to the native SSH service. Its
awaited revocation handler closes incoming streams whose account/session binding
is no longer active, joins their native SSH process and removes their ephemeral
material before the Revoke operation acknowledges. Periodic trust checks remain
as fallback for missed/cross-process notifications. A bounded actual-source check
opened native OpenSSH, exercised the real SSH service constructor's handler,
confirmed the revoked stream had finished teardown before acknowledgement, kept
a second client's SSH stream available and denied a new tunnel for the revoked
client. This strengthens service qualification; it does not turn the idle-client
live UI check into an active-stream end-to-end result.
