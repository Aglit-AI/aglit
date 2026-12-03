# Device data channel (design)

Status: Phase 0 and Phase 1 implemented, November 22, 2026. Subscriptions and WebRTC are not.

## Phase 1 as built

Console requests to a device use the WebSocket at `/remote-access/api/channel`
(subprotocol `aglit-channel-v1`). The browser pools these sockets by API origin,
account cookie and target computer. Requests without an explicit computer use
a separate pool. If a socket fails before dispatch, the browser uses the same
authenticated HTTPS route. It never automatically resends on HTTPS after dispatch.

- **The channel ends at the Public API, not the device.** The Public API checks workspace
  and team access on every HTTP request and the device relies on that, so each channel
  message is rebuilt as a Request and dispatched through the whole Public API app: the same
  authentication, scope checks, CSRF policy and signed hop to the device. The socket grants
  nothing by itself; the browser's request headers, signatures and end-to-end sealed bodies
  are unchanged. Ending the channel on the device would remove those per-request checks.
- **Admission:** the upgrade must come from an allowed credentialed-CORS origin and offer the
  channel subprotocol. Cookies and client IP headers are taken from the upgrade, never from
  messages.
- **Stays on HTTP:** the remote-session handshake (`/auth`, `/auth/*`, `/sessions`,
  `/sessions/auth`) because it sets cookies, voice and SSH sockets, and account APIs
  (`/api/*`). `Set-Cookie` never crosses the channel.
- **Socket rotation:** after five minutes, the next request uses a fresh socket.
  A changed account cookie drains older pools for that origin. A device authorization
  failure drains its own pool. Idle device sockets close after 30 seconds.
- **Limits:** 64 concurrent requests per socket, 16 MB per message, 64 KB response chunks.
- **Code:** `packages/public-api/src/worker/remote-access/device-channel.ts` (mounted first in
  `public-api-worker.ts`) and `packages/runtime-ui/src/api/device-channel.ts` (`deviceFetch`).
- **Production caveat:** a stateless Cloudflare Worker holding a long socket may hit the
  per-invocation subrequest limit, because every message makes a device subrequest. Check
  this before promoting; hosting the channel in a Durable Object would be a new Cloudflare
  resource and needs approval.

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

One persistent, multiplexed connection per (tab, device) pair carries requests, responses
and subscriptions. It is opened once, authorized once, and reused for everything.

```mermaid
flowchart LR
  C[Console / mobile] -- 1. authenticated signaling (existing HTTPS) --> W[Public API]
  W -- channel grant --> C
  C <-- 2. WebRTC data channel --> D[Device runtime]
  C -. fallback: same frames over relay WebSocket .-> W -. existing transport .-> D
```

### Two transports, one protocol

1. **WebRTC data channel**, peer to peer. Reuses the authenticated signaling the desktop
   streams already use (`createRemoteDesktopWebRtcSession` / `connectRemoteDesktopWebRtcHost`)
   and `remote-media-transport-policy.ts`, which keeps provider-terminated paths disabled.
2. **Relay WebSocket** through the Public API's existing WebSocket proxy, carrying the same
   frames, when no peer-to-peer connection forms.

Both carry identical frames, so everything above the transport is written once. HTTPS remains
only for issuing and renewing the channel grant, and for routes until they move onto the channel;
it is not a third transport to keep working. No new Cloudflare resources.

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
- Frames are capped at chat size. Screenshots and files keep their existing asset routes, so
  the channel needs no chunked-transfer or priority scheme.

### Subscriptions instead of polling

| Topic | Replaces |
| --- | --- |
| `chat:<sessionId>` (events after a cursor, including its live streams) | `GET /chats/:id` re-fetches, the per-chat SSE and `GET /chats/:id/live-streams/devices` |
| `chats:<workspaceId>` (list deltas) | recent-conversations refresh and polling |

Opening a chat becomes one `sub` with the cached cursor. The device answers with only what
changed. `viewed-update` becomes a fire-and-forget frame that the device coalesces.

Chat-attention fan-out to participants stays on the account-wide notification stream
(`/me/push/attention` → each recipient's notification stream) and nowhere else, because a
participant may have no channel open to that device. One fan-out path, no duplicate copies.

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
6. **Bounded resources.** One channel per tab per device, 64 concurrent requests per channel
   and a frame size cap. A channel closes after 5 minutes idle or hidden.

## Where the code goes

| Piece | Location |
| --- | --- |
| Channel grant issue and renewal | `packages/public-api/src/worker/remote-access/` (new route on existing auth middleware) |
| Client transport and frame codec | `packages/runtime-ui/src/api/` behind `runtime-api.ts` `request()` |
| Device channel host | Next to the existing WebRTC host; frames dispatch into the local API in-process, not over loopback HTTP |
| Shared frame types | `packages/types` |
| Relay WebSocket fallback | Existing Public API WebSocket proxy, new allowlisted path |

## Phases

Each phase ships on its own and is measured on Staging before the next one starts.

0. **Quick wins, no new transport.** De-duplicate concurrent `getChat` calls (27 calls for 5
   docks), fold `live-streams/devices` into the chat response, coalesce `viewed-update`, and
   render cached transcripts first. Expected to roughly halve chat-open time.
1. **Channel over the relay WebSocket.** `runtime-api.ts` sends requests and the `chat:` and
   `chats:` subscriptions over one WebSocket per device, and the matching polling and SSE are
   retired. This removes per-request auth and connection cost on the Public API, which should
   cut Milly's load sharply.
2. **WebRTC data channel.** The same frames peer to peer, keeping the WebSocket as the
   fallback. This takes the Public API out of the data path whenever a direct connection forms.

Success measure per phase: p50 and p95 time from dock open to first rendered message, requests
per minute on the Staging Public API, and the device runtime's CPU use while 5 chats are open.

## Open questions

- Should a team participant get a direct channel to another member's device, or always go
  through the relay WebSocket? The grant model supports both; direct exposes the
  participant's network address to that device.
- Mobile background behavior: iOS suspends WebRTC in the background, so the app will
  reconnect on foreground and resume subscriptions from cursors.
