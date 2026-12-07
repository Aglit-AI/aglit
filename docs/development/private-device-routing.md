# Private device routing

The public Aglit gateway reaches device APIs through **one shared relay**. Phones
and browsers stay on the gateway. Application encryption and device
authorization remain mandatory. No viewer VPN is needed.

Per-device Cloudflare tunnels and Workers VPC bindings (`DEVICE_VPC_*`,
`AGLIT_PRIVATE_DEVICE_PORTS`, `prepare-private-device-routing.cjs`) are retired.
`POST /api/subdomains/register-device` answers `410 device_tunnel_retired`, and
Desktop never starts a per-device `cloudflared` connector. Do not create new
per-device tunnels.

## Transport contract

`AGLIT_DEVICE_TRANSPORT=private` is the Production mode, and the default when the
setting is absent. Production rejects an explicit `public` mode. Development and
Staging use Tailscale Serve routes (`AGLIT_DEV_TAILSCALE_ORIGINS` or registered
Tailscale routes); Development may also use the local loopback transport.

A deployment that binds `AGLIT_HOSTED_RELAY` (`HostedRelayState`) routes every
enrolled device through it. An optional `AGLIT_PRIVATE_DEVICE_ROUTES.relayDeviceIds`
list limits that to the listed devices (self-hosted servers only). A private
deployment without the relay binding fails closed; there is no public fetch
fallback.

## Shared relay

Desktop signs discovery at `GET /api/devices/relay` and connects outbound over
TLS. The relay admits a connection only for the current enabled enrollment
(owner and key fingerprint), written when the device registers through
`POST /api/users/me/devices`; a missing enrollment answers 428. The relay carries
HTTP, SSE and WebSocket upgrades (protocol `aglit-http-relay-v1`, message frames
up to 16 MiB, 64 concurrent requests and sockets per device) to the device's
loopback API. Desktop uses the relay only: when discovery or connection fails it
logs `[RemoteAccess] Shared relay connection failed; retrying` and retries with
backoff from 15 s up to 5 minutes.

An OpenOrange server with `deviceTransport: "relay"` routes every enrolled device
through the relay. Set `relayDeviceIds` to a nonempty list to limit it.

Desktop also uses the gateway's generated `/api/subdomains/device-health`
contract. The parent middleware verifies the enrolled device signature; only
that signing device can be probed.

## Operator setup

Device enrollment and authorization remain mandatory. Source has no device
roster, site registration or artifact-builder identity pins.

On the original publisher, the protected owner-only file
`~/.aglit-ai/deployment/public-api/routing.json` (or an absolute file selected with
`AGLIT_PUBLIC_API_ROUTING_CONFIG`) contains `version: 1` and `workers`, keyed by
Wrangler config filename. Each entry has `sites` and `routes` for hosted device
sites. Older keys (`ports`, `bindings`, `relayDeviceIds`, `relayByDefault`,
`hostedRelayDeviceId`) are accepted and ignored. Install the file with mode 0600
and keep it outside source and public archives. New Cloudflare resources still
require explicit human approval.

Publication binds `AGLIT_HOSTED_RELAY` in every private Worker (other Workers
reference the `aglit-public-api` script's namespace) and adds `AGLIT_HOSTED_SITES`.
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
