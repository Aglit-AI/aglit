# Device data channel (design)

Status: proposed, November 22, 2026. Nothing here is implemented yet.

## Why

Opening a chat in the Console today is several separate HTTPS requests. Each one goes
browser → Public API (Cloudflare in Production, Milly on Staging) → device transport → device
runtime. Every hop re-runs authentication, the remote-session check and the enrolled-device
identity check, and the device does fresh work per request.

Measured on `console.staging.aglit.ai/chats` on November 22, 2026, with five chat docks opening
on activity:

| Request per dock | Observed duration |
| --- | --- |
| `GET /chats/:id` | 0.4–7.2 s, about 2.6 s typical; 27 calls for 5 docks in ~10 s (duplicates) |
| `GET /chats/:id/live-streams/devices` | 1.2–1.6 s |
| `POST /chats/:id/viewed-update` | 3–6 s |
| `/auth` (remote-session repair) | 1.2–5 s, some 401 |

At the same time Milly's Staging runner was at 110–130% CPU, mostly from fleet device traffic,
and Agle (the device serving the chats) was slow enough that SSH timed out. Latency comes
from the number of hops and the cost per request, not from any single slow endpoint.

"Unable to focus this target. Reconnect the device and try again." is the same problem: the
focus request fails or times out on the way to an overloaded device.

## Goal

Chat surfaces feel instant: cached content renders on the first frame, and fresh data arrives
in one round trip to the device (target under 150 ms on a direct path). Activity reaches every
connected participant as a push, not a poll or a reload.

The security model does not get weaker anywhere: same authentication, same end-to-end payload
encryption, same revocation guarantees.

## Design

One persistent, multiplexed connection per (client, device) pair carries requests,
responses and subscriptions. It is opened once, authorized once, and reused for everything.

```mermaid
flowchart LR
  C[Console / mobile] -- 1. authenticated signaling (existing HTTPS) --> W[Public API]
  W -- channel grant --> C
  C <-- 2. WebRTC data channel, direct only --> D[Device runtime]
  C -. fallback: same frames over relay WebSocket .-> W -. existing transport .-> D
```

### Transports, in order of preference

1. **WebRTC data channel, direct.** Reuses the authenticated direct WebRTC session machinery
   the desktop streams already use (`createRemoteDesktopWebRtcSession` /
   `connectRemoteDesktopWebRtcHost`, STUN-only ICE by default, and
   `remote-media-transport-policy.ts`, which keeps provider-terminated paths disabled). When a
   desktop stream is already open to that device, the channel can share its peer connection.
2. **Relay WebSocket** through the Public API's existing WebSocket proxy, carrying the same
   frames, when no direct pair forms (strict NAT, corporate networks). This alone removes
   per-request auth and connection setup, even without WebRTC.
3. **Plain HTTPS**, today's path, as the last resort and for anything not yet migrated.

There is no TURN server. Nothing configures one today: the desktop app defaults to a public
STUN server, and its TURN settings are optional environment variables no pipeline sets. The
relay WebSocket covers the cases TURN would, over infrastructure that already exists.

No new Cloudflare resources: signaling uses existing Public API routes, and the fallback uses
the existing WebSocket proxy.

### Framing

Frames mirror the existing HTTP API so `runtime-api.ts` can swap the transport under
`request()` without touching callers:

```ts
type ClientFrame =
  | { t: 'req'; id: number; method: string; path: string; body?: Sealed; sig?: RequestSignature }
  | { t: 'sub'; id: number; topic: Topic; since?: Cursor }
  | { t: 'unsub'; id: number }
  | { t: 'cancel'; id: number };
type DeviceFrame =
  | { t: 'res'; id: number; status: number; body?: Sealed }
  | { t: 'chunk'; id: number; body: Sealed }   // streamed responses (today's SSE)
  | { t: 'evt'; sub: number; cursor: Cursor; body: Sealed }
  | { t: 'revoked'; reason: string };
```

- `Sealed` is the existing end-to-end payload envelope (the AES key derived from the client
  and device keys in `runtime-api.ts`). The channel's DTLS is a second layer, never a
  replacement, so the relay fallback and the direct path carry identical ciphertext.
- Mutations keep their existing per-request nonce and signature.
- Large payloads (screenshots, files) are chunked with backpressure on `bufferedAmount`, so
  one big transfer cannot block chat frames; they get a separate ordered channel.

### Subscriptions instead of polling

| Topic | Replaces |
| --- | --- |
| `chat:<sessionId>` (events after a cursor) | `GET /chats/:id` re-fetches and the per-chat SSE |
| `chats:<workspaceId>` (list deltas) | recent-conversations refresh and polling |
| `attention` | the device's half of chat-attention fan-out |
| `streams:<sessionId>` | `GET /chats/:id/live-streams/devices` |

Opening a chat becomes one `sub` with the cached cursor. The device answers with only what
changed. `viewed-update` becomes a fire-and-forget frame that the device coalesces.

Chat-attention fan-out to participants keeps the account-wide notification stream
(`/me/push/attention` → each recipient's notification stream), because a participant may
have no channel open to that device. A participant who does have one also gets the event
directly over it. The client de-duplicates both copies by `eventId`, as it does today.

### Client cache

Extend the existing scoped cache ([client cache architecture](client-cache-architecture.md))
from chat lists to chat transcripts, keyed by `authEpoch / deviceId / workspaceId / sessionId`
with the last event cursor:

- Render the cached transcript immediately, then apply deltas from the subscription.
- Persist in IndexedDB encrypted with a non-extractable WebCrypto key. Clear it on logout,
  auth-epoch rotation and device revocation. A cached transcript never marks a scope
  authorized; the channel grant does that.
- Scroll-up history pages are `req` frames over the same channel, prefetched one page ahead.

## Security

The channel moves authorization from "every request through the Worker" to "a grant checked
once, then enforced by the device". These rules make that at least as strict as today:

1. **Grant issued only after the existing boundary.** The Public API issues a channel grant
   only after the full consolidated check: OAuth, the 2FA remote session, team or workspace
   membership, and `enrolledComputerIdentity(..., {requireEnabled: true})` for the target.
   The grant is short-lived (10 minutes), signed by the Public API, and bound to user,
   client signing key, remote session, `deviceId`, authorized workspace scopes and expiry.
2. **No signaling man in the middle.** The device signs its DTLS fingerprint with its enrolled
   identity key, and the client signs its own with its client signing key. Each side checks
   the other's signature before accepting any frame. A compromised signaling path cannot
   insert itself, which is stronger than today's proxied HTTPS.
3. **Device-side enforcement.** The device verifies the grant's signature and applies its
   workspace scopes to every frame. It applies the same scope rules the Worker applies
   today (see [worker architecture](worker-architecture.md)), so a route identifier still
   never grants access.
4. **Revocation closes channels.** Device-trust revocation, team removal and logout already
   reach devices (the team enrollment broadcast and device-trust revocation services). On
   receipt, the device sends `revoked` and closes every channel for that principal. The
   10-minute grant expiry bounds the window if a broadcast is missed: renewal re-runs the
   full check over HTTPS.
5. **Same payload encryption.** Every body stays sealed with the existing end-to-end envelope,
   and mutations stay signed per request.
6. **Bounded resources.** At most 8 channels per principal per device, 64 concurrent requests
   per channel and a frame size cap. Channels close after 5 minutes idle, or when the tab has
   been hidden for that long.

## Where the code goes

| Piece | Location |
| --- | --- |
| Channel grant issue and renewal | `packages/public-api/src/worker/remote-access/` (new route on existing auth middleware) |
| Client transport and frame codec | `packages/runtime-ui/src/api/` behind `runtime-api.ts` `request()` |
| Device channel host | Device side of the existing direct WebRTC session; frames dispatch into the local API in-process, not over loopback HTTP |
| Shared frame types | `packages/types` |
| Relay WebSocket fallback | Existing Public API WebSocket proxy, new allowlisted path |

## Phases

Each phase ships on its own and is measured on Staging before the next one starts.

0. **Quick wins, no new transport.** De-duplicate concurrent `getChat` calls (27 calls for 5
   docks), fold `live-streams/devices` into the chat response, coalesce `viewed-update`, and
   render cached transcripts first. Expected to roughly halve chat-open time.
1. **Transport seam.** Route `runtime-api.ts` requests through a `DeviceTransport` interface,
   with HTTPS as the only implementation. No behavior change.
2. **Relay WebSocket transport.** Same frames over the existing WebSocket proxy. This removes
   per-request auth and connection cost on the Public API, which should cut Milly's load sharply.
3. **WebRTC data channel.** Direct, falling back to the WebSocket. Takes the Public API out of
   the data path whenever a direct pair forms.
4. **Subscriptions.** Move chat events, chat lists, attention and stream lists to `sub` topics.
   Retire the matching polling and SSE.

Success measure per phase: p50 and p95 time from dock open to first rendered message, requests
per minute on the Staging Public API, and the device runtime's CPU use while 5 chats are open.

## Open questions

- Should a team participant get a direct channel to another member's device, or always go
  through the relay WebSocket? The grant model supports both; direct exposes the
  participant's network address to that device.
- Mobile background behavior: iOS suspends WebRTC in the background, so the app will
  reconnect on foreground and resume subscriptions from cursors.
