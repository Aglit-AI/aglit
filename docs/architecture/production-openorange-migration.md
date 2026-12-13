# Production onto OpenOrange

Status: plan, written 2026-12-06. Nothing here is deployed. Every Production step
needs Allen's explicit approval; no new Cloudflare resources without it.

Goal: hosted Production runs the same OpenOrange server a self-hosted company runs.
Only configuration differs (origin, sign-in providers, keys, optional TURN). DNS layouts
stay as they are; standardizing them is not a goal.

Priority: getting today's Production release out comes first. This plan starts after it.

## Already shared

- App code. `packages/server/src/worker.ts` re-exports the Public API Worker, so the
  OpenOrange server and the Cloudflare Worker run the same routes.
- Streams. Every environment uses direct WebRTC with optional TURN. Provider SFU
  fan-out is disabled as a security invariant
  (`packages/desktop-app/shared/remote-media/remote-media-transport-policy.ts`:
  `isProviderMediaFanoutEnabled() === false`).
- TURN. `GET /remote-access/api/webrtc/turn-credentials` is shared code. A deployment
  without a key answers `{iceServers:[],configured:false}`. A self-hosted operator can
  set their own key the same way.
- Shared relay. Both runtimes have it: `relayDeviceIds`/`relayByDefault` on the Worker,
  `deviceTransport: "relay"` on OpenOrange
  ([private device routing](../development/private-device-routing.md)).

## Production-only today

| Piece | Production now | Target |
| --- | --- | --- |
| Runtime | Cloudflare Workers `aglit-public-api` plus the notification, subdomain-proxy, third-party-api and live-security Workers. Bindings: 11 KV namespaces, R2 `AGLIT_ARTIFACTS`, Durable Objects (team access, passkeys, notifications, chat stars, Sites, subscription expiry, VM restart, realtime session, hosted relay), Workers Assets for the Console, service binding `NOTIFICATION_CAPABILITIES` | `aglit-server start --open-orange` on a Production host |
| Device transport | Workers VPC: 24 devices, each with its own Cloudflare Tunnel and `DEVICE_VPC_*` binding. 3 devices on the shared relay (`4fe753f1`, `8f5620d7`, `72e2ef70`) | Shared relay for every device: outbound from the device, no per-device Cloudflare resources |
| Stream fan-out | Cloudflare Realtime SFU publisher/viewer code is present but disabled by policy | Delete the dead code |
| Billing | Live Stripe | OpenOrange `billing` accepts test mode only; needs a live mode |

The relay is not a stream-only path. It carries all device API traffic: HTTP and SSE
for chats, tools and stream signaling. A device leaves VPC only for the relay, never
for nothing.

Staging differs from self-hosted too: it reaches devices over Tailscale, which
customers do not have. To make Staging exercise what customers and Production run,
move its device transport to the relay. Its tailnet-only DNS can stay.

## Gaps to close before Production moves

1. Relay quality. On Dec 5, the Demo Mac (`72e2ef70`) moved from VPC to the relay and
   the Console handshake returned 502 `tunnel_unreachable`. Today's release moves it
   back to VPC. Since the relay is the destination, find and fix that failure on
   Staging first.
2. Data migration. No Cloudflare KV/Durable Object/R2 to OpenOrange export/import
   exists. The server README calls it "a separate data migration". It needs an
   exporter, an importer, read-back checks and a rehearsal on an isolated copy
   (pattern: `scripts/staging/qualify-durable-restore.cjs`).
3. Host and ingress. The Production OpenOrange host needs a public HTTPS endpoint. A
   cloud deployment ("AWS ... still unverified") or a tunnel in front of an owned
   machine; a new Cloudflare resource needs approval.
4. Deployment executor. `aglit server deploy --apply` is a topology preview only
   ([unified OpenOrange deployment](unified-openorange-deployment.md)). One host can run
   `aglit-server start --open-orange` the way Staging does; multi-host failover is not
   built.
5. Live billing on OpenOrange (see table).
6. The other Production routes: `sites.aglit.ai` (Sites), `pipelines.aglit.ai`, the
   third-party API and live-security Workers. Each gets an OpenOrange equivalent or is
   retired. The subdomain proxy already returns 404 in private mode and can retire.
7. Engine storage backup and restore for the Production host.

## Order, each step reversible

1. Delete the disabled Cloudflare Realtime SFU code and its Durable Object usage.
   Verify streams on Dev and Staging. Rollback: revert the commit.
2. Staging devices onto the relay. Fix gap 1. Qualify Console sign-in, live video,
   input, reconnect, chats and tools on the Console and the QA phone. Rollback: set
   the transport back to Tailscale.
3. Production devices onto the relay, in small batches, on the existing Worker, via
   `relayDeviceIds` in Mike's `~/.aglit-ai/deployment/public-api/routing.json`
   (Mike runs the Production deploy since 2026-12-13; Agle's copy is retired).
   Rollback: remove the batch from the list and redeploy. Retire each device's tunnel
   only after a week without fallback.
4. Build and rehearse data export/import (gap 2) against a copy. Prove a full
   read-back.
5. Stand up the Production OpenOrange host (gaps 3–7) next to the Worker, with no
   traffic.
6. Cutover in an announced window: stop writes, final export/import, read-back, point
   the Console, app and API routes at the new host. Rollback: point the routes back to
   the Worker. That is safe only until the new host has taken writes, so decide in
   advance how long the window stays open.
7. After a quiet period, retire the Worker's KV/Durable Object/R2 resources and the VPC
   tunnels, each with approval.

## Decisions for Allen

- Where the Production host runs and how it is reached publicly (gap 3).
- Live billing on OpenOrange, or billing kept elsewhere (gap 5).
- Single host with backups at cutover, or multi-host first (gap 4).
- The cutover window and how long the rollback stays open.
- Whether Staging moves to the relay (step 2) so it mirrors customers.
