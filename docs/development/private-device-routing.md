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

  This reads Cloudflare and writes a protected `routing.json` operator setup file. It does not deploy or mutate DNS/tunnels. Discovery selects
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

## Partial gateway publication, November 1, 2026 UTC

PRs #2987, #2988 and #2989 are merged. Frozen source
`8748768aaca3e6720b4a32aaac6c1803c5181717` built the production Workers and UI.
The canonical publisher uploaded `aglit-public-api` version
`c480368a-0496-4fb4-a445-78d1ed5cac37`, then timed out during provider verification.
Publication `acda5b73-3b49-4fee-ba6d-336b78ce1d89` is pending in the frozen
source's `.deploy-state/public-api-production/`. Do not replay it or publish
from a different source directory to evade the pending selector.

Live readback confirms all 18 original tunnel ingress configurations remain
404-only; the gateway has private mode and 18 VPC bindings. The existing local
development device `b4894ad3-c534-4798-848a-1da9fa80d049` has a QUIC connector
on its original Agle host, tunnel and port. Its device-signed production
`/api/subdomains/device-health` returned `{"success":true}`. Browser chat did
not pass acceptance: remote scope authentication/request-proof errors remain.
No completed chat, mobile acceptance or fleet restoration is claimed.

Notification, alias and third-party Workers remain at their prior versions.
The registration hold and public-host blocks remain active. Existing canonical
reconciliation requires the original Package CD attempt journal and registered
configuration; this explicitly authorized CLI run has neither. Preserve the
receipt and original outcome for supported recovery. Current evidence is in
`~/.aglit-ai/pipelines/private-device-routing/cutover/status.json` and
`post-gateway-private-readback.json`.

## Verified private backend cutover, November 1, 2026

PR #2991 adds explicit CLI reconciliation in the original frozen checkout. Its
native process/cwd quiescence and retained source checks do not fabricate a
Pipeline job. The original partial operation was reconciled with immutable
receipt `aba882f0fb9ff936c3510d48f73523626fcd437b46b5db15b43dea72ece29192`.
Worker content needs a separate bounded download budget: the 9 MB gateway took
27 seconds, so the previous 12-second metadata/body timeout rejected valid uploads.

All four Workers were then published at
`c5caa964bae8f46ccbba62a9f17f4ec199672f0f`; canonical production verification
passed, including uploaded content, provider versions, UI hashes and unauthenticated
boundaries. The original development device completed its normal owner 2FA and
pinned-identity E2EE handshake through private routing. Its encrypted model catalog
and authenticated response stream returned 200 and the expected reply. No plaintext
success exception was introduced.

The temporary registration holds are removed. Unsigned registration returns 401;
a correctly signed legacy registration without private capability returns 409.
The `aglit.ai` block is now `ends_with(http.host, "-api.aglit.ai") and http.host ne
"3p-api.aglit.ai"`; the exact existing third-party Worker gateway must not be
mistaken for a device hostname. The `aglit.app` block remains
`ends_with(http.host, "-api.aglit.app")`. Both rules are active.

A complete named-tunnel inventory found a nineteenth legacy device tunnel,
`17c690a8-79ef-42ce-9911-e201750e8846` (`6274c588cc041450-api.aglit.app`),
which was offline/edge-blocked but still carried published ingress. Its original
configuration was retained and ingress made 404-only, without changing identity.
There are now 18 primary private bindings plus this retired private-only tunnel.
One device tunnel is healthy; the others remain offline.

Other account tunnels were outside the device cutover: `models-aglit-ai` remains
publicly routed and healthy; `allen-mcp`, `allen-mcp-working` and
`allen-rtx-music-assets` remain publicly configured but down. `allen-tunnel` and
`enterprise-mcp` are inactive/local-config and are not certified private.
The account inventory is retained in `cutover/tunnel-exposure-inventory.json`
under the Pipeline task directory. Browser-client signing fixes are still owned
by the coordinated remote-auth task; backend E2EE acceptance does not establish
browser/mobile release acceptance or restoration of the offline fleet.

## CLI runner enrollment recovery (November 2)

Mike Host retains device `f7a52289-a221-4bb9-adaf-c4e79e73c0b0` on original
`mike.tailnet.ts.net`. Its private tunnel is
`908787fa-94ee-4150-a1c0-7ed6eef1b145`, forwarding to its verified loopback
API port 49118. Gateway, alias and notification bindings were added through
settings-only updates, inheriting all other bindings and secrets. The runtime's
ordinary retry then reported connected without restarting or changing identity.
New CLI enrollment is not sufficient while its private binding is absent.

A coexisting employee application can also own the default loopback ports.
The CLI persists five available ports in its private `runtime-ports.json`; the
installed runtime reconstructs the same ports on login-item launch. Existing
employee listeners must remain intact. Provision the private binding only for
the actual CLI-owned remote listener, never another profile's occupied port.

Mike's Desktop release keychain refresh uses the exact provisioned Developer ID
backup in the deployer OS credential store. It derives the dedicated keychain
password in memory and passes it to the native unlock helper through stdin;
no login-keychain ACL or search-list change is required. The actual lock,
refresh, fresh-process signing and strict verification were exercised on Mike.
His notarization profile uses the existing company Apple API key, validated
before storing; no Apple credential was created or rotated.

An incomplete pnpm 12 installation left its text bootstrap marker in place.
Node's shell fallback could report the version while the native Pipeline child
could not execute it. Run the installed vendor's `install.js`, verify the actual
native command/closure, and give the admitted executable a private byte-identical
copy when its installer hardlinks the download. Preserve prior failed evidence.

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
