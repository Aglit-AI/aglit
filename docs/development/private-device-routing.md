# Private device routing

The public Aglit gateway can reach device APIs through per-device Workers VPC
bindings. The phone/browser stays on the shared gateway. Existing application
encryption and device authorization remain mandatory. No viewer VPN is needed.

## Transport contract

`AGLIT_DEVICE_TRANSPORT=private` selects Workers VPC. Production code defaults to
private when this setting is absent. Production Wrangler files now select
private and retain bindings/ports for the 18 existing device tunnels. These
source settings still require Worker publication; see live shutdown below.
Production rejects an explicit `public` mode rather than restoring public fetch
fallback. Development may still use local transport for HMR.

Each selected computer has a `DEVICE_VPC_<UPPERCASE_DEVICE_ID>` network binding
to its original named tunnel UUID (hyphens become underscores), plus an entry in
the deployment-owned `AGLIT_PRIVATE_DEVICE_PORTS` JSON map. Private forwarding
always targets `127.0.0.1` at that configured port through that binding. The
original signed path, encrypted body, streaming and WebSocket headers survive.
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

## Requirements and migration

- Workers VPC is beta. The connector must be cloudflared 2025.7.0 or newer and
  use **QUIC**, with outbound UDP/7844 permitted. HTTP/2 does not support this
  path. Private registration advertises `transport=private`, which selects QUIC
  in the Desktop connector. Corporate firewalls can still block it even though
  no system VPN interface or routing/DNS changes are involved.
- The deploy credential needs Connectivity Directory Admin for direct tunnel
  bindings. The Aglit AI deployment credential was updated with Allen's explicit
  approval on October 31, 2026. No credential was rotated or printed.
- Prepare bindings for explicit existing device IDs, preserving original
  physical hosts and tunnel identities:

  ```sh
  node scripts/deploy/prepare-private-device-routing.cjs \
    --output "$HOME/.aglit-ai/pipelines/private-device-routing/configs" \
    <device-id> [<device-id> ...]
  ```

  This reads Cloudflare and writes three complete private Wrangler JSON configs
  plus a manifest. It does not deploy or mutate DNS/tunnels. Discovery selects
  the configured production hostname exactly: a tunnel can also carry a dev
  hostname on a different local port. Never infer the port from the first rule.
- Bindings are currently deployed per device. New enrollment needs its binding
  added and deployed before private connector provisioning succeeds. Missing
  configuration fails closed; there is no automatic public enrollment fallback.
  Private mode applies to the whole Worker: include every device that Worker
  must serve. A single-device config is for a separately named development
  Worker, not a partial production rollout.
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

## Investigation and evidence, October 31, 2026

Mobile's direct device-origin helpers return null and runtime URL resolution
uses the shared gateway. Native voice, notification recipient enrollment and
native asset reads also use that origin. Shared web requests and WebRTC session
signaling use the runtime API. Notification asset/action forwarding has a
separate server handler and must use the same private transport.

The actual private forwarding module was exercised locally with preserved
encrypted envelope bytes, signed path and signature header. Missing private
configuration rejected the request. Temporary Cloudflare resources with no
published ingress then carried HTTP POST, streamed responses and a WebSocket
echo through a QUIC connector and the module's real VPC fetch path. Those
temporary Workers/tunnels were removed after the checks. These connectivity
checks do not establish real mobile or fleet acceptance.

A further temporary private-only tunnel reached the real local Aglit API at
`/remote-access/api/health` and returned `{"status":"ok"}`. The actual management
handler returned 401 without an authenticated device principal. Source gateway,
alias and notification bundles compiled. Physical-phone acceptance, signed
gateway health success and installed supervisor migration remain unverified;
production config and fleet tunnel ingress were not switched.
The real-API check was repeated using the changed Desktop tunnel-provider class
to launch its QUIC connector, and passed with the same result. The local CLI
reported the existing Agle Host remote access disabled/disconnected; that setting
was preserved rather than enabling public sharing for validation.

## Live public shutdown, October 31, 2026

Allen explicitly authorized CLI cutover after the Pipeline UI returned
`Remote scope authentication required`, and then instructed shutting down the
active public tunnels without waiting for restored connectivity.

All 18 existing device tunnels had their published ingress replaced with the
sole `http_status:404` rule, preserving their UUIDs and original hosts. Both
previously active tunnels were included. Original configurations and readbacks
are retained under `~/.aglit-ai/pipelines/private-device-routing/cutover/`.

The `Private-only device APIs` Cloudflare rules are active on `aglit.ai`
(`75fc0a353454422d8552fa258879b42e`) and `aglit.app`
(`d61dd7188c634c4ab9f127684b76b1a7`). They block device `-api` hostnames and
`/api/subdomains/register-device`. This deliberately holds registration until
the private-compatible gateway/connector rollout is complete; do not remove the
guard to restore public connectivity. Remove only the registration-path clause
after the private backend is published and its compatibility gate is verified.
Keep the public-device-hostname block.

This completes public exposure removal, not restored private fleet access.
The production gateway publication and compatible installed-runtime acceptance
remain separate, unverified release work. Never report public shutdown as a
successful private desktop/mobile session.

References: [VPC binding API](https://developers.cloudflare.com/workers-vpc/api/),
[connector requirements](https://developers.cloudflare.com/workers-vpc/configuration/tunnel/),
[VPC networks](https://developers.cloudflare.com/workers-vpc/configuration/vpc-networks/).
