# Direct device connections and team-removal audit

Status: November 22, 2026. The direct path (section 2) is a design only. Fixes for audit gaps
G1–G7 are in the code but not deployed or checked on Staging yet: see [3.5](#35-fixes-in-the-code).
This builds on [device data channel](device-data-channel.md) (Phase 2 there) and
[worker architecture](worker-architecture.md).

**Summary.**

- An optional WebRTC DataChannel from the Console, the mobile app and the desktop client to the
  host device is feasible. It can be built without weakening anything, provided the device takes
  over the membership check that the Worker does today (see the next point).
- **Today the device does not know team membership.** For a team member's request, the device
  trusts the Worker's signed email assertion. The Worker checks team policy on every request.
  So on a direct path, the device needs a short-lived, Worker-signed **membership grant**, and
  it needs a removal push. Without these, a removed member could keep using a direct connection.
- Removing a member from a team does **not** revoke that member's client keys on any device. It
  does not close their live streams or sockets either. The Worker simply stops authorizing new
  requests. The audit below lists seven gaps, each with a fix.
- Gains: large on LAN or tailnet. Modest on remote networks, where most of the latency we
  measured is per-request authentication and device load, not distance. None on UDP-blocked
  networks, which keep using the Worker channel. Relay load drops roughly in proportion to how
  many sessions connect directly.

## 1. Where things stand

| Piece | Today | Code |
| --- | --- | --- |
| Console → device requests | One WebSocket to the Public API. **Every message is rebuilt as an HTTP Request and dispatched through the whole Public API app.** That covers authentication, team and workspace checks, and the signed hop to the device. In-flight responses stream back in 64 KB chunks. | `packages/runtime-ui/src/api/device-channel.ts`, `packages/public-api/src/worker/remote-access/device-channel.ts` |
| Worker → device | Private device transport (reverse relay, tunnel or tailnet Serve). The Worker attaches a signed email assertion (`email, timestamp, nonce`). | `private-device-transport.ts`; device side `utils/remote-worker-identity.ts` |
| Device auth of a remote user | A valid Worker email assertion sets `authenticatedViaOAuth`. **The client-signature/session lookup (`findSessionBySignature`, which checks `isKeyRevoked`) runs only when no Worker assertion is present.** E2E bodies still need an active, unrevoked session key to decrypt. | `middleware/remote-api-access-security-middleware.ts` ~1190–1370 |
| E2E key binding | The device signs `aglit-bootstrap-v2` = {deviceId, email, sessionId, client signing and encryption keys, server encryption key, 5 min expiry} with its enrolled identity key. | `RemoteSessionService.createDeviceIdentityProof` |
| Existing P2P WebRTC | Desktop streams: device-hosted `RTCPeerConnection` in the Electron renderer (`RemoteDesktopWebRtcHost.tsx`). Signaling is stored by `RemoteDesktopWebRtcService` and relayed through the Worker. ICE is **STUN only** (`stun:stun.l.google.com:19302` plus env overrides; `isValidIceServerUrl` accepts only `stun:`/`stuns:` and credentials are stripped). Provider-terminated media is forbidden by `remote-media-transport-policy.ts`. | `remote-desktop-webrtc-service.ts` |
| DTLS fingerprint binding | **None today.** SDP fingerprints are not signed by either identity. | grep: no `a=fingerprint` handling |

## 2. Direct connection design

### 2.1 Shape

```mermaid
sequenceDiagram
  participant C as Client (Console / mobile / desktop)
  participant W as Public API (existing channel)
  participant D as Host device
  C->>W: POST /remote-access/api/direct/offer (sealed + signed, over the device channel)
  W->>W: Full existing checks (OAuth, 2FA session, team policy, device identity)
  W->>W: Mint membership grant (user, teamId, deviceId, scopes, policy revision, exp 10 min)
  W->>D: Signed hop: offer + grant
  D->>D: Verify grant, session key, revocation, replay
  D-->>W: Sealed answer + device signature over DTLS fingerprints
  W-->>C: Answer
  C->>C: Verify device signature with pinned device identity key
  C<<->>D: DTLS DataChannel "aglit-direct-v1" (same frames as aglit-channel-v1)
  Note over C,D: Worker channel stays open, is the fallback, and carries grant renewals
```

- **Signaling rides the existing channel as ordinary device requests.** Example routes are
  `POST /remote-access/api/direct/offer`, `/direct/candidates` and `/direct/close`. They get the
  Worker's full per-request checks for free. No new socket, route family or Cloudflare resource
  is needed. Candidates trickle over the same route. Batch them, because the channel caps
  concurrent requests at 64.
- **Frames are identical to `aglit-channel-v1`** (`req`/`res`/`chunk`/`end`/`err`/`cancel`).
  `deviceFetch` picks the transport per request. Above the transport, nothing changes.
- **No added latency on start.** Requests keep using the Worker channel until the DataChannel
  opens and the device's `hello` frame is verified. Then new requests move over. In-flight
  requests finish where they started.
- **Fallback.** Requests go back to the Worker channel on ICE `failed` or `disconnected` for more
  than 3 s, on a missed grant renewal, on a DataChannel `close`, or on any `revoked` frame. They
  never fall back for an auth refusal (401/403), because that must surface, not be retried.
- **Device host.** The device has no `RTCPeerConnection` in Node. Host the peer in the Electron
  renderer the way `RemoteDesktopWebRtcHost.tsx` does. Bridge frames to the main process over
  IPC and dispatch them in-process into the same Express stack, the way loopback requests run
  today. Each frame then passes through `remote-api-access-security-middleware` with a
  **direct-path principal** in place of the Worker assertion.
- **ICE.** Reuse `getRemoteDesktopWebRtcIceServers()` unchanged (STUN only) and
  `createWebRtcPeerConnectionConfiguration`. Mobile uses `react-native-webrtc` (already a
  dependency) with the same configuration.

### 2.2 Security requirements and how each is met

1. **Signatures and E2E encryption stay on top of DTLS.** Each `req` frame carries the same
   headers as today: request nonce, signature and timestamp, with the body sealed with the session
   key. DTLS is a second layer, so a frame is byte-identical on either transport.

2. **The DTLS fingerprint is bound to the signed device identity.** The device answers with a
   signature from its enrolled identity key (the key already used for `aglit-bootstrap-v2`) over:

   ```
   aglit-direct-v1 | deviceId | remoteSessionId | sha256(client offer SDP) |
   client DTLS fingerprint | device DTLS fingerprint | grantId | issuedAt | expiresAt
   ```

   The client signs its own fingerprint with its client signing key, as part of the signed offer
   request. WebRTC's DTLS already refuses a peer certificate that does not match the
   `a=fingerprint` in the remote description. So each side only has to check that the remote
   description's fingerprint equals the signed one, and refuse any renegotiation that changes it.
   Before sending any frame, each side waits for a `hello` exchange over the DataChannel that
   echoes the signed tuple.
   The client verifies the device signature against the **device identity key pinned in its
   enrollment certificate** (`computers[]`), never against a key the Worker supplies in the same
   response. A compromised Worker or signaling path can then drop the connection, but cannot sit
   in the middle of it.
   This also fixes the unbound fingerprints of the existing desktop streams. Apply the same
   signature there (audit gap G7).

3. **The device checks auth, revocation and replay on every frame.** On the direct path there is
   no Worker assertion, so the device runs:
   - the client-signature check, `findSessionBySignature`, which includes `isKeyRevoked` and the
     remote-client lease;
   - the existing nonce replay guard, claimed per frame;
   - the membership grant: Worker signature, `exp` not passed, `deviceId` equal to its own,
     `email` equal to the session's email, and the requested workspace inside the grant's scopes;
   - the same scope rules the Worker applies today.

   The owner's own clients can skip the grant, because the device already knows its owner. Team
   members cannot. Every frame re-reads the revocation tombstone and the grant. There is no
   decision cached at connect time.

4. **Revocation tears down live peer connections at once.** Register an `onClientRevoked`
   handler, like the existing desktop-stream and SSH handlers, plus a new `onMemberRemoved`
   handler (fix F1). Either one sends `{t:'revoked'}`, calls `RTCDataChannel.close()` and
   `RTCPeerConnection.close()`, and cancels the in-flight dispatches for that
   (email, signingPublicKey) or that email. The grant expiry (10 minutes, renewed every 5 over
   the Worker channel) bounds the window if a removal push is missed. A renewal refused with
   403 closes the peer.

5. **No downgrade.** A client never accepts a direct path to a device whose identity key is not
   pinned in its enrollment. A device never accepts a direct frame without a session-bound
   signature. Direct frames get no route the Worker would refuse, so the grant's scopes are
   always a subset of what the Worker would allow.

6. **Exposure.** A direct path reveals the client's IP to the device and the device's IP to the
   client. This is fine for the owner's own clients. For other team members, make it a team
   setting that is off by default. This is the open question in
   [device data channel](device-data-channel.md).

### 2.3 TURN

- **Decision: STUN plus Worker fallback. No TURN.** Hosted TURN (Cloudflare Realtime TURN) is a
  new Cloudflare resource and needs Allen's explicit approval. TURN relays DTLS without
  decrypting it, so it would not break the transport policy. But the Worker channel already
  covers every network where TURN would help, so TURN adds cost for a small latency gain on
  those networks only.
- The code enforces STUN only today: `isValidIceServerUrl` rejects `turn:` and credentials are
  dropped. Keep that.
- If TURN is ever wanted, two options exist without new Cloudflare resources. Neither is
  recommended now:
  - a self-hosted coturn on an existing managed device, with short-lived HMAC credentials minted
    by the device in the signed answer;
  - a tailnet-only path (below).
- **Tailnet.** When both ends are on the tailnet, the device's `100.x` host candidates connect
  directly. Browsers hide their own host candidates behind mDNS, so the browser→device direction
  relies on the device's candidates. That is enough for ICE. Verify on Agle or Milly before
  claiming it.

### 2.4 Honest latency and load estimate

Measured baseline from [device data channel](device-data-channel.md): `GET /chats/:id` takes
0.4–7.2 s and about 2.6 s typical, with Milly at 110–130% CPU. **Most of that is per-request
authentication and device load, not network distance.** A direct path removes the Worker hop
and its authentication. It does not remove the device's own per-request work.

| Network | Direct path forms? | Round trip per request vs Worker channel | Relay load |
| --- | --- | --- | --- |
| Same LAN / tailnet | Yes (host candidates) | Network part falls from ~30–120 ms (out to edge or Milly and back) to ~1–10 ms. **The Worker/Milly authentication and proxy cost (hundreds of ms on a loaded Staging) is gone.** | Eliminated for that session |
| Remote, typical home or office NAT | Usually (srflx). Estimate 70–85% of pairs, unmeasured | Network part about equal or 10–40 ms better. The Worker's edge is already near both ends, and the direct internet path can be longer. The gain is the removed Worker processing. | Eliminated for those sessions |
| Symmetric NAT / carrier-grade NAT on both ends | Often not | Same as today (fallback) | Same as today |
| UDP blocked (corporate, some hotel and guest Wi-Fi) | No | Same as today. Fallback after the ICE timeout, with no added wait because requests never waited | Same as today |
| Mobile (iOS background) | Drops in background | Reconnects on foreground. Requests use the Worker channel meanwhile | — |

Expected overall: a clear win on LAN and tailnet. That includes the internal team on Staging,
which mostly runs on the tailnet. On remote networks the gain is mostly Worker and Milly
offload, not milliseconds. Device CPU stays about the same, because the device still verifies
and decrypts every request. Measure as in the data channel doc: p50 and p95 from dock open to
first message, Public API requests per minute, and device CPU.

Note the Staging-specific reason: the Staging Public API runs on Milly, so every direct session
takes load off a managed Mac that is already saturated.

### 2.5 Where the code goes

| Piece | Location |
| --- | --- |
| Signaling routes `direct/offer`, `direct/candidates`, `direct/close` | Device: next to `remote-desktop-webrtc-service.ts`. Worker: allowlisted as device-channel paths. Grant minting goes on the existing auth middleware. |
| Membership grant (sign/verify) | `packages/crypto` (shared). Worker signing key = the existing worker identity key |
| Device peer host and IPC bridge | Electron renderer, beside `RemoteDesktopWebRtcHost.tsx`. Dispatch into the in-process Express app |
| Client transport selection | `packages/runtime-ui/src/api/device-channel.ts` (`deviceFetch`). Mobile reuses it through `react-native-webrtc` |
| Fingerprint binding helper | `packages/crypto`, shared with the desktop stream fix (G7) |

### 2.6 Phases

1. Fix the audit gaps G1–G4 first. They matter with or without a direct path.
2. Owner-only direct path (the owner's own clients to the owner's devices; no grant needed).
   Measure on Staging over the tailnet.
3. Team-member direct path behind the grant and the team setting.
4. Apply the fingerprint binding to desktop streams (G7).

## 3. Audit: what happens when a member is removed from a team

### 3.1 What actually happens today

1. An admin calls `POST /api/team/access {action:'revoke'}`, or the member calls
   `/api/team/membership {action:'leave'}`. The team policy marks the member
   `status:'revoked'`. `syncTeamNotificationMembership` then deletes that member's notification
   key in KV. Code: `team-management-worker.ts`, `team-access-state.ts` ~437.
2. From then on, the Worker refuses every **new** request. `isDeviceViewerAuthorizedByTeam` →
   `authorize_devices` returns no devices for a member that is not accepted. Because the device
   channel re-dispatches every message, new channel requests are also refused at once.
3. **Nothing reaches any device.** No device learns of the removal. The member's
   `RemoteClientSession` records stay `active` on every team device. Their lifetime is 100 years
   (`SESSION_LIFETIME_MS`), and they keep their keys and E2E key material. No client key is
   revoked.
4. Client-key revocation (`revokeClientKey`) exists, but only the key's own session can trigger
   it (`handleRevokeEstablishedRemoteAuthSession`), or the device's owner can, from settings
   (`system-router.ts` ~2065). Team-membership changes never call it.
5. `team-membership-reconciliation.ts` prunes **computers (deviceIds)** from the owner's
   enrollment team, and only when the device itself makes a request (piggybacked, never polled).
   It never touches user sessions or keys.

### 3.2 Gaps and fixes

**G1 — Removal does not revoke the member's client keys on any device.** *(High)*
Today the Worker check alone is what blocks the member. That holds only while every path goes
through the Worker. A direct path, a future transport, or a Worker bug would expose
still-active sessions.
*Fix:*
- Add a Worker → device `member_removed` notice: {teamId, email, policyRevision, removedAt},
  signed with the worker identity key.
- Deliver it on the device's next signed request. Also deliver it actively over the private
  transport to every `team.deviceIds` device.
- On receipt, the device calls a new `RemoteSessionService.revokeAccount(email, removedAt)`.
  This writes a per-email tombstone and calls `revokeClientKey` for every
  (email, signingPublicKey) it holds for that email. Then it runs `finishRevocation`.
- Make re-invitation explicit. A tombstone with `removedAt` only rejects sessions created before
  it, so a re-invited member enrolls fresh.

**G2 — Offline devices never catch up.** *(High)*
There is no outbox for membership changes. `team-membership-reconciliation` returns only
`deviceIds`.
*Fix:*
- Extend the signed `GET /teams/:id/membership` response with
  `removedMembers: [{email, removedAt, revision}]` since a revision cursor.
- The device calls it on reconnect (start-up, network regained, first request after more than
  60 s) and applies G1.
- Keep removal records in the team policy, which already persists `status:'revoked'` members.
  This needs no new Cloudflare resource.
- Until the device has applied the current revision, fail closed for non-owner principals on
  any non-Worker path.

**G3 — Peer revocation broadcast rejects every non-owner key.** *(High, a bug)*
`receiveClientKeyRevocation` throws `Revocation account mismatch` unless `revocation.account`
equals the receiving device's own account. A team member's session on the owner's device has
the member's email, so when the owner revokes that member's key, every peer rejects it. The
outbox entry never gets `accepted` and retries every 5 s forever. The settings route keeps
returning 503 "delivery is pending".
*Fix:* accept a revocation when the sending peer is in the current approved team
(already checked in `team-enrollment-broadcast-auth.ts`). Drop the equality check between
account and the local owner; it can only narrow revocation, never widen it. Keep the guard
that a broadcast can only revoke, never grant.

**G4 — Live streams and sockets survive a member removal.** *(High)*
`onClientRevoked` handlers exist for desktop WebRTC sessions (`remote-desktop-webrtc-service.ts`
~454) and SSH tunnels (`ssh-tunnel-service.ts` ~37). They fire only on client-key revocation,
which removal never triggers (G1). Also:
- In-flight streamed responses on the device channel (SSE-style chat streams) keep streaming
  until they end. The Worker checks authorization at dispatch only.
- A P2P desktop stream keeps flowing until its viewer heartbeat ages out. The heartbeats go
  through the Worker and start failing at removal, so the stream dies after about 2 minutes
  (`ANSWERED_SESSION_VIEWER_IDLE_TTL_MS`) plus host polling. That is bounded, but not immediate.
- Voice and SSH WebSockets appear to be checked only when they open. This was not verified for
  voice.

*Fix:*
- G1 makes the existing handlers fire.
- Add the same handler to voice sockets and to the device-side stream responses: track
  in-flight responses by session and abort them in `finishRevocation`.
- In the Worker channel (`device-channel.ts`), abort an in-flight streamed response whose user
  is removed. To do that without polling, re-check team policy every 60 s while a stream is open.
  Use the existing `requestTeamPolicy`; no new resource.

**G5 — The worker email assertion is not bound to the request or the device.** *(Medium)*
The signed payload is `email, timestamp, nonce` only. It has no deviceId, method, path or body
hash. Its lifetime is 5 minutes, and the nonce cache is in memory, so it resets on every device
restart or HMR reload. A captured assertion could therefore be replayed against another device,
or against the same device after a restart, inside the 5-minute window. This is also why the
device skips the client-key check on Worker-asserted requests.
*Fix:*
- Add `deviceId`, method, path and the body hash (or the client's request signature) to the
  signed payload.
- Persist the nonce claims with `RemoteRequestReplayGuard`, which is already used for
  team-enrollment nonces.
- Run `isKeyRevoked` for the client's session on Worker-asserted requests too. The client
  already sends its signature, so this is defense in depth at the cost of one storage read.

**G6 — There is no auditable record of who a key belongs to and when it was used.** *(Medium)*
What exists:
- `RemoteClientSession` stores userEmail, signingPublicKey, deviceLabel, userAgent, IP and
  location, createdAt, `lastAccessedAt` (overwritten, persisted every 15 s) and revokedAt.

What is missing:
- `cleanupExpiredEntries` **deletes** every non-active session, revoked ones included, on its
  next run. After revocation, the only thing left is the tombstone `{revokedAt, receivedAt}`
  under `sha256(email, key)`. It says nothing about who revoked the key, why, or when it was
  last used.
- There is no per-use log. The Worker does not log key use either.

*Fix:* add an append-only, local audit journal on each device, for example
`security/client-key-audit.jsonl`, rotated by size and kept 180 days. The journal stays on the
device, in line with the device-owned state rule, and needs no cloud storage. It records:
- `enrolled` {email, keyFingerprint, sessionId, clientInstanceId, deviceLabel, ip, at};
- `used`, coalesced to one row per (key, hour) with a count, a transport
  (worker|direct) and an ip;
- `revoked` {by: self|owner|peer:<deviceId>|team_removal:<teamId>, at};
- `member_removed` {teamId, revision}.

Keep revoked session metadata (without the key material) in the journal instead of deleting it.
Show it in the device's remote-session settings as "Key history".

**G7 — Existing P2P desktop streams do not bind the DTLS fingerprint.** *(Medium)*
SDP goes through Worker signaling, and no identity signs the fingerprints.
- If the SDP travels inside sealed E2E bodies, the E2E key already protects it. Verify per route.
- If any signaling route carries SDP in plaintext or Worker-visible JSON, a compromised Worker
  could sit in the middle of desktop media and input.

*Fix:* use the same signed fingerprint tuple as §2.2 point 2, through the shared helper.

### 3.3 Fix order

G3 is a small, isolated bug fix. Then G1 + G2 (one protocol: a signed removal notice plus a
reconcile cursor), then G4, G6 and G5. G7 ships with the direct path's helper. All of these fit
existing routes and storage. None needs a new Cloudflare resource.

### 3.5 Fixes in the code

Not deployed and not checked on Staging. The Worker and the desktop runtime ship separately.
Until the Worker change is live, computers read `removed-members` once a minute and get 403.

| Gap | Change | Code |
| --- | --- | --- |
| G3 | A team peer's revocation is accepted for any account's key. A revocation can only deny. The audit records `peer:<deviceId>` as its source. | `device-trust-revocation.ts`, `team-enrollment-broadcast-auth.ts` |
| G1, G2 | The team policy records `revokedAt` on revoke, leave, decline and retire. It has a new read action, `removed_members`. The device-signed route `GET /remote-access/api/teams/:teamId/removed-members` returns `{removedMembers: [{email, revokedAt}]}`. Each team computer reads it on start-up and then every 2 minutes, from the existing 5-second security loop. After a failure it retries in 60 s. The computer then calls `RemoteSessionService.revokeAccount(email, revokedAt, 'team_removal:<teamId>')` for each removal it has not applied yet. That revokes every key and session the account enrolled there before the removal. The computer never revokes its own owner. Members removed before `revokedAt` existed are revoked once, as of the moment the computer reads the list. Each applied removal is stored in `security/team-member-removals`, so a re-invited member is not revoked again. An offline computer catches up on its first read. | `team-access-state.ts`, `enrolled-team.ts`, `employee-task-delegation-auth.ts`, `ee/packages/team-desktop/src/member-removal.ts`, `remote-session-service.ts` |
| G4 | The remote-worker gate registers every Worker-verified response by account. `revokeAccount` ends that account's open responses. A new `onAccountRevoked` handler deletes desktop WebRTC sessions whose viewer email matches. The host then closes the peer after its usual bounded lookup retries. The existing `onClientRevoked` handlers (SSH, desktop streams) now fire on team removal too, because removal revokes the keys. | `live-remote-responses.ts`, `remote-worker-api-gate.ts`, `remote-desktop-webrtc-service.ts` |
| G5 | The canonical remote-API gate already verifies the full Worker identity before the email assertion is used: method, path, body hash, email and nonce. So the email assertion cannot be moved to another request. The remaining hole was the in-memory nonce cache, which a restart or HMR reload clears. Signatures issued before the module loaded are now refused as expired. | `remote-worker-identity.ts` |
| G6 | New append-only journal `<userData>/security/client-key-audit.jsonl`, at most 5 MB, plus one previous `.1` file. It records `enrolled`, `used` (one row per session per hour, with a count), `revoked` (with source, created and last-used times, device label and IP) and `account_revoked`. Keys appear only as SHA-256 fingerprints. | `client-key-audit.ts`, `remote-session-service.ts` |
| G7 | A key-bound remote session must seal any desktop-stream signaling body that carries `sdp`, `candidate` or `candidates`. Plaintext gets 400. Sealed, the DTLS fingerprints are protected by the device-signed session key. The signed fingerprint tuple of §2.2 ships with the direct path. | `remote-desktop-webrtc-subrouter.ts` |

Still open:
- **G5:** check `isKeyRevoked` on requests the Worker asserts. Today a key revoked only on the
  device can still make *plaintext* requests while its account is still authorized. Sealed
  requests already fail.
- **G4:** cut voice WebSockets on account revocation.
- **G4:** push removals to computers instead of reading every 2 minutes.
- **G6:** add a "Key history" view in settings.

Check on Staging after deploying:
- Remove a member. Their open chat stream and desktop stream should end within about
  2 minutes, `client-key-audit.jsonl` should show `account_revoked`, and their next request
  should need a new handshake.
- Revoke a team member's key from the owner's settings. It should return success, not 503.
- Open a desktop stream from the Console and from mobile, to confirm the G7 sealing
  requirement did not reject a client that sends plaintext signaling.

### 3.4 To verify before implementing

- Confirm on Staging that a team member's handshake creates a `RemoteClientSession` with the
  member's email on the owner's device. The code path accepts any Worker-asserted email.
  Then reproduce G3 by revoking that session from the owner's settings.
- Check whether the desktop-stream signaling routes carry SDP sealed or in plaintext (G7).
- Measure the srflx success rate over the tailnet and from an outside network, before quoting
  the 70–85% estimate.
