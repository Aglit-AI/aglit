# Private device routing

The public Aglit gateway can reach device APIs through per-device Workers VPC
bindings. The phone/browser stays on the shared gateway. Existing application
encryption and device authorization remain mandatory. No viewer VPN is needed.

## Transport contract

`AGLIT_DEVICE_TRANSPORT=private` selects Workers VPC. Production code defaults to
private when this setting is absent. Production Wrangler files now select
private. Device bindings and ports now come from explicit protected operator
setup rather than a checked-in roster; see Operator setup below.
Production rejects an explicit `public` mode rather than restoring public fetch
fallback. Development may still use local transport for HMR.

Each selected computer has a `DEVICE_VPC_<UPPERCASE_DEVICE_ID>` network binding
to its original named tunnel UUID (hyphens become underscores), plus an entry in
the deployment-owned `AGLIT_PRIVATE_DEVICE_PORTS` JSON map. Private forwarding
always targets `127.0.0.1` at that configured port through that binding. The
VPC and Tailscale adapters use the same request builder. It preserves the
signed method, path and query, encrypted body, streaming and WebSocket headers,
and cancellation signal. Each adapter supplies the destination and transport.
Missing bindings, invalid ports, failures and redirects never cause public fetch
fallback. Binding configuration is not application authorization.

Private registration replaces **all** published ingress rules on that dedicated
device tunnel with `http_status:404` and does not create
public DNS. VPC bindings supply private connectivity. The deprecated
`warp-routing.enabled` field is ignored by current cloudflared and can read back
false; it is not a privacy or connectivity acceptance signal. The public
device-alias Worker returns 404 in private mode. The
hostname returned to Desktop remains a logical label for compatibility, not a
publicly reachable API. Public registration refuses to reopen a tunnel whose
private routing is enabled. Old DNS records can remain without reaching the API;
DNS removal alone is never accepted as proof of privacy.

Desktop uses the gateway's generated `/api/subdomains/device-health` contract.
The consolidated parent middleware verifies its enrolled device signature; only
that signing device can be probed. The endpoint accepts no query destination and
returns a status-only result after reaching the actual device health handler.

## Shared relay for Anywhere Access

In a Cloudflare deployment, set `relayByDefault: true` in the main Worker's
protected `routing.json` entry after approving use of the existing
`HostedRelayState` namespace. Anywhere Access then enrolls eligible computers
on the shared relay automatically. Every Worker preserves configured private
tunnels. `relayDeviceIds` still supports a limited rollout or an explicit
migration of a computer with a private tunnel.

An OpenOrange server with `deviceTransport: "relay"` automatically admits
eligible computers. Set `relayDeviceIds` to a nonempty list to limit admission.
The Public API checks the device signature and current enabled enrollment
before admitting either connection.

The guest signs discovery and connects outbound over TLS to its existing API
origin. The same enrollment, signature, fresh nonce and authorization checks
apply to both platforms. The relay forwards HTTP and SSE to the guest's
loopback device API. Before cutting over a guest, exercise Console sign-in,
live video, keyboard and mouse input, and reconnect. Private SSH and viewer
WebSocket upgrades are outside this transport's scope.

The relay moves bodies in acknowledged 64 KB frames. A computer announces how many
it accepts before the first acknowledgement in `x-aglit-relay-window` when it
connects (16 today). A computer that announces nothing runs an older version and
gets one frame at a time, so either side can be released first. For a slow or
failed upload, compare `[HostedRelay] Upload ...` in the Worker log (round trip per
frame) with `[DeviceRelay] Upload ...` on the computer (local write time per frame).
Every dropped connection logs `[DeviceRelay] Relay disconnected` with its cause.

## Requirements and migration

- Workers VPC is beta. The connector must be cloudflared 2025.7.0 or newer and
  use **QUIC**, with outbound UDP/7844 permitted. HTTP/2 does not support this
  path. Private registration advertises `transport=private`, which selects QUIC
  in the Desktop connector. Corporate firewalls can still block it even though
  no system VPN interface or routing/DNS changes are involved.
- The deploy credential needs Connectivity Directory Admin for direct tunnel
  bindings.
- Prepare bindings for explicit existing device IDs, preserving original
  physical hosts and tunnel identities:

  ```sh
  node scripts/deploy/prepare-private-device-routing.cjs \
    --output "$HOME/.aglit-ai/pipelines/private-device-routing/configs" \
    <device-id> [<device-id> ...]
  ```

  This reads Cloudflare and writes a protected `routing.json` operator setup file. It does not deploy or mutate DNS/tunnels. Discovery selects
  the configured production hostname exactly: a tunnel can also carry a dev
  hostname on a different local port. Never infer the port from the first rule.
- Private tunnel routes require a binding for each computer. With the shared
  relay enabled by default, newly enrolled computers can use it without a
  dedicated tunnel. Missing private routing fails closed. Keep existing tunnel
  bindings during a scoped rollout so their computers remain reachable.
- Coordinate gateway, notification worker, alias worker and compatible Desktop
  connector delivery. Existing HTTP/2 connectors are not private-ready. Keep
  existing identities and generations; do not switch production ingress before
  validating the new connector. Reserved canaries require released installers,
  never a source development session.
  Registration requires `deviceTunnel.private_transport_version=1` before
  changing any ingress. Older clients receive a compatibility error. The
  supervisor also verifies transport before adopting a persistent connector;
  a running HTTP/2 process is not private readiness.
- Confirm a real signed device-health probe, authenticated chat, assets/files,
  native voice WebSocket, native notification enrollment/action/image and WebRTC
  signaling on an authorized development device and physical phone. Reconnect
  after a connector restart. Check unauthorized gateway requests remain denied.
- Verify former public hosts cannot reach the API, including old ingress names
  and alternate aliases; inspect ingress configuration as well as responses.
  Public gateway access remains intentional. WebRTC TURN allocations and
  outbound third-party/provider traffic are separate from device HTTP exposure.

## Cutover and enrollment checks

Keep direct public device API hostnames blocked. The separate third-party API gateway is not a device hostname. Do not temporarily reopen public ingress to work around private connector or registration failures.

Private enrollment requires the binding for the enrolled device's actual API listener. On a computer with multiple profiles, use the CLI runtime's persisted port assignment and leave other listeners intact. Treat private gateway health, authenticated browser and mobile access, and installed connector readiness as separate checks.

Provider reference: [Workers VPC](https://developers.cloudflare.com/workers-vpc/) and [Tunnel connector requirements](https://developers.cloudflare.com/workers-vpc/configuration/tunnel/).

## Operator setup


Device enrollment and authorization remain mandatory. Source has no device roster,
API port map, site registration or artifact-builder identity pins.

On the original publisher, configure the protected owner-only file
`~/.aglit-ai/deployment/public-api/routing.json` (or select an absolute file with
`AGLIT_PUBLIC_API_ROUTING_CONFIG`). It contains `version: 1` and `workers`, keyed
by the selected Wrangler config filename. Each entry has `ports` (device ID to
local API port), `bindings` (existing `DEVICE_VPC_...` names and tunnel IDs),
`sites` and `routes`. Empty entries are explicit empty setup. Unknown devices
have no fallback.

The file lives on the computer that runs the Public API Production stage: Mike since
2026-12-13 (previously Agle, whose copy is retired). Edit it there.

`node scripts/deploy/prepare-private-device-routing.cjs --output <private-dir>
<enrolled-device-id> ...` reads existing tunnels and writes a new `routing.json`;
it never enrolls a device, changes tunnels, deploys, or creates resources.
After removing public ingress, discovery requires the exact previously configured
tunnel/port pair. Install the reviewed file on its original publisher with mode
0600. Site entries must match the original device's separate private site setup.
Keep all private setup outside source and public archives. New Cloudflare
resources still require explicit human approval.

Normal production publication materializes an owner-only effective Wrangler
config, retaining the source configuration plus this setup. The publication
snapshot binds the setup and effective config digests; provider-secret collision
checks and original publication/lease/source checks remain in force. Missing or
invalid setup stops before upload. Historical receipts keep their original
commands and are not rewritten. Direct source Wrangler configs intentionally
contain no installed-device bindings; use the normal guarded publication path.

Artifact handoff uses `~/.aglit-ai/deployment/public-api/builders.json`, optionally
selected by `AGLIT_PUBLIC_API_BUILDERS_CONFIG`. Set `version: 1`, `defaultBuilder`
and a `builders` map. Each configured builder retains its exact host, OS user/uid,
hardware UUID, SSH host fingerprint and absolute source/config/capsule/Node paths.
Those checks remain mandatory; network reachability never grants access.
