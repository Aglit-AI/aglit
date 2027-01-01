# Direct SSH and project file streams

The gateway coordinates authenticated bootstrap, open and close. It rejects
SSH and project stream upgrades. Changing the gateway before upgrading clients
will interrupt older versions, so qualify and update both endpoints first.

## Transport and discovery

Both peers generate fresh X25519 keys for each open. The encrypted owner
channel carries the client public key in `wireguard_key`, and returns the
source's public key, candidate UDP endpoints and pinned TLS certificate.
Private keys stay in process memory. The desktop helper receives its local
configuration over stdin. Keep helper input, session headers and open responses
out of logs.

Each pair gets a private wireguard-go userspace stack with two /32 addresses.
Only the session listener on 10.254.0.1 port 443 accepts traffic. It connects
to the source's one-use loopback TLS listener. There is no OS network interface,
DNS change, subnet forwarding, exit node or public TCP service. The embedded
mobile Files client dials the stream directly. Native Android SSH and desktop
clients connect through a single-use loopback socket. The client verifies the
pinned TLS leaf before the signed upgrade. No signed operation is retried.

The initial endpoints cover a connected private IPv4 subnet and reachable
global IPv6. No IPv4 NAT traversal service is configured for WireGuard.
On Staging, updated desktops may fall back before signing to the authenticated
device WebSocket relay when the direct helper fails. A single-use random ticket
from the encrypted open binds the first binary frame to the pending loopback
TLS listener. The client still pins the leaf before sending the session or signed
upgrade. This requires a reachable Staging gateway. All other clients fail closed. Check Local Network permissions and permit Aglit and
its aglit-wireguard helper on trusted private networks. Avoid opening SSH or
SMB to the Internet. The gateway and the general WebSocket listener refuse bare SSH
stream upgrades. There is no Serve fallback. Other services including account
signaling and browser video have separate transports.

Build the Dev helper on each desktop with
`node packages/desktop-app/scripts/build-wireguard.cjs`.
Release builds package the matching native binary. Update both clients together.
An older native shell cannot gain the Go library through a JavaScript update.

The direct connection carries only the device session header and the signed
upgrade. The source checks the one-use signature, viewer session, project scope
and pending tunnel binding. The account roster is shared across streams with a
30-second client freshness cap and invalidation on device notices. Explicit
refusals close a stream. The source has a separate two-minute watchdog for
unanswered authorization checks. Revocation matches the session in both
project and shell bindings.

Agents discover the connection convention using
`p1_system {"action":"get_ssh_access"}`. The generated runtime API exposes
`getSshAccess` (`GET /ssh/access`). Desktop/native CLI discovery (`aglit ssh list`)
returns only candidates from the current authenticated account's personal-device
inventory. A candidate is not proof that Remote Control is enabled on the target. Obtain the independently
verified target fingerprint from `aglit ssh status --json` before connecting.
Discovery does not change settings, enroll a device or open a shell.

The CLI uses bounded local SDK exchanges to bridge OpenSSH to the native
WebSocket. Windows and mobile project clients carry SMB on the private stream.

## Authorization and connection

```mermaid
sequenceDiagram
  participant CLI as CLI / OpenSSH
  participant Local as Local native SDK
  participant Worker as Existing Aglit Worker
  participant Target as Target native runtime
  participant SSH as Unprivileged OpenSSH
  CLI->>Local: Private SDK handshake
  Local->>Worker: Existing OAuth and encrypted viewer bootstrap
  Worker->>Target: Authorized control request
  Target-->>Local: Signed device proof
  Note over Local: Verify independently obtained device fingerprint
  Local->>Target: Signed encrypted open + WireGuard and SSH public keys
  Note over Target: Check current owner, Remote Control, personal enrollment, viewer session
  Target->>SSH: Private per-session configuration and loopback socket
  Target-->>Local: Encrypted host key, stream ID and WireGuard offer
  Local->>Target: Connect over WireGuard and verify pinned TLS
  Local->>Target: One-use signed WebSocket upgrade
  Note over Target: Verify signature, nonce, viewer binding and current access again
  CLI->>SSH: Standard SSH through the stream
```

The target requires **Remote Control** with local owner approval. An enrolled personal
client can initiate SSH with Remote Control off. Project tunnels require Project Sync. Every connection remains bound to the current
authenticated owner and personal registration. A team invitation, employee signature, role, requested
device ID or forwarded email is insufficient. Impersonation cannot open the Worker
stream. Existing Remote Control security-code preferences remain in force.

The gateway checks tunnel preparation. On upgrade the native destination
independently validates the viewer token, a one-use URL signature and the exact
prepared owner/session binding.
Unknown/duplicate query fields and caller-selected hosts/ports are rejected.

The encrypted bootstrap and open response bind the destination to its persistent
device identity. Obtain its fingerprint outside the relay being authenticated;
do not auto-accept a fingerprint downloaded from that relay. OpenSSH then checks
the temporary SSH host key with `StrictHostKeyChecking=yes`. It performs its own
end-to-end key exchange and encryption. The SSH client and server own the protocol.

This inherits Aglit's account/authorization trust model. It authorizes an owner's
authenticated viewer, not independently attested source hardware. A compromised
owner account remains a risk after enabling Remote Control. Host verification and encryption do
not remove the need to protect the authorization service and endpoints.

## Host behavior and revocation

Hosting currently requires a macOS personal Computer Use installation, running as
a non-root user. Each session has a fresh Ed25519 client key and host key, private
configuration, and private authorized-key file. System Remote Login and `~/.ssh`
are untouched. The allowed SSH username is the runtime's actual OS user.
Password/root login, agent/Unix-socket/X11 forwarding, and user SSH rc execution
are disabled. Command sessions also disable TCP forwarding. The shell still has that OS user's normal authority; it is not a
sandbox and disconnecting does not undo commands or detached work already started.

A temporary listener binds only `127.0.0.1`, accepts the local socket handoff to
`sshd -i`, and closes before returning the prepared session. The SSH process does
not retain a listening socket. This socket handoff is necessary for macOS audit
session behavior; a stdio-only banner was insufficient in the local experiment.

The destination rechecks local owner, setting and viewer-session validity on a
one-second timer. It also rechecks personal cloud enrollment, with a five-second
permission cache and five-second network timeout, failing closed on unavailable,
disabled, removed or shared-only registration. A successful upgrade is not a
permanent grant. These intervals bound checks; they are not a production revocation
latency guarantee. An abandoned prepared/stream session expires after 30 seconds
without activity; the normal client uses WebSocket heartbeat activity.

Disabling SSH/Remote Control, signing out, changing accounts or revoking the
viewer closes the applicable connections. Cleanup waits for the exact owned sshd
process, escalating only that process if necessary, and removes session key files.
The per-profile service registry is shared across native/API bundles so open,
upgrade, disable and quit refer to the same live sessions.

Limits are four prepared/live incoming sessions per profile, 16 KiB local SDK
chunks, 64 KiB WebSocket messages and bounded stream buffers. The Node and `ws`
stream implementations provide backpressure. No network exchange or SSH bytes are
automatically replayed after an uncertain outcome. Logs contain lifecycle IDs,
never SSH keys, security codes or shell contents.

## CLI after a compatible release

On both Macs, signed into the same Aglit account:

```sh
aglit init                      # then approve Remote Control in local user settings
```

On the destination:

```sh
aglit ssh status --json
```

Obtain `device_id` and `identity_fingerprint` locally or through an already trusted
channel. On the connecting Mac:

```sh
aglit ssh DEVICE_ID
aglit ssh DEVICE_ID --command 'uname -s'
```

For an existing SMB3 server bound to loopback on the enrolled destination, use
`aglit ssh DEVICE_ID --smb-port 1445`. Keep the command running and connect the
native SMB client to `smb://127.0.0.1:1445/SHARE`. The SSH server permits only
the destination loopback socket at TCP 445 and disables shell, command, and
subsystem sessions. The existing SSH enrollment and revocation checks still
apply. Configure the SMB server to require SMB3 and authenticate the user for
the specific share.

SSH has no independent setup flag. Change Remote Control in local user settings
on the target to allow or revoke incoming SSH. Normal `ssh user@public-host` is not introduced. This wrapper prepares the
private route and strict host verification before launching the standard client.

Windows SSH hosting/client execution is not qualified or enabled by this source
version. Do not silently install a server or enable a public Windows port-22 rule.
The maintained Microsoft client/server discovery and setup work described in the
Headscale evaluation remains a separate platform acceptance task. Normal Aglit
web/mobile access remains on its existing route and needs no new VPN configuration.

## Historical validation before embedded WireGuard

Local checks used generated disposable keys, fixture OAuth/bootstrap principals,
an isolated private development profile, real OpenSSH, the real CLI proxy/private
SDK handshake, the actual native service code, and the actual signed WebSocket
authorization/stream code. No employee account, phone, VM or network was changed.

Observed on November 3, 2026:

- Real CLI command plus an exact 64 KiB output comparison passed through encrypted
  HTTP preparation and the signed SSH WebSocket. Remote HTTP handled open/close,
  not shell polling; separate enrollment/permission reads remain periodic.
- A real PTY command passed. Wrong client key, wrong SSH host key, root login and
  TCP forwarding were rejected. Each owned sshd process exited after cleanup.
- No native SSH listening socket remained after handoff.
- Replayed upgrades, an added destination-port query, wrong destination identity
  and target opt-out were rejected.
- A running shell was disconnected after local owner change, and an existing
  stream closed after the fixture cloud registration became shared-only.
- The Worker policy admitted only a private, non-impersonated human owner and
  rejected public modes, other owners, missing enrollment, employees and public
  principals. This exercised the actual predicate, not deployed OAuth middleware.

The stream check caught an EOF-reporting bug in the local adapter: checking only
`readableEnded` could miss a closed WebSocket while buffered data was drained.
The adapter now considers WebSocket closure too. The adversarial rerun passed.

A later Tailscale-address relay run exposed a second race: the upgrade and first
SSH banner could arrive in one TCP read before the awaiting caller installed its
WebSocket stream. Attach the stream immediately after WebSocket construction,
before awaiting `open`. The rerun passed wrong-key/host/root/forwarding rejection,
PTY and running-shell revocation through the real CLI/OpenSSH. This exercised a
same-host Tailscale-address relay, not two computers or a deployed VPC binding.

Additional focused checks exercised the actual mobile native discovery API/tool
with fixture sessions, unknown-field rejection and invalidation; real local
Tailscale-address fetch; production binding dispatch with a fixture binding; and
missing-binding/public-route denial. Live anonymous/invalid-bearer requests to
`console.aglit.ai/remote-access/api/ssh/{open,stream,access}` and uppercase open
returned metadata-free `401`. Those live negative checks do not establish an
authenticated production SSH session or deployment of this source.

These local results do not qualify the deployed Cloudflare binding, real account
login/security-code flow, native package integration, sleep/reconnect or WAN
behavior. A signed source/destination pair through the real private binding remains
required before release. No production/canary deployment or new paid infrastructure
was started by this implementation. Do not describe it as a deployment-wide audited
or 100%-secure feature based on fixture checks.

This avoids a new Headscale/DERP hosting bill. Existing Cloudflare usage pricing
still applies, including permission reads during live sessions.

The shared working-tree CLI dry run encountered a publisher-source privacy hash
mismatch in unrelated `updates.cjs` changes. The isolated SSH candidate uses the
already-admitted updater from `origin/master`; its real npm tarball and complete
privacy scan passed, with matching integrity. Those unrelated working-tree changes
and the privacy allowlist were preserved. No package was published by that check.
The ten additional real CLI sessions through the same-host Tailscale-address
relay passed after the banner-race fix. The actual consolidated Worker authorize
callback also passed private-owner admission and public/employee/capability,
impersonation and shared-owner denial before target record/team fallback (fixture
identity and billing dependencies).

The final development transport probe rejected HTTP, numeric-IP, public-host,
credential, path and query origins; an actual verified HTTPS Tailscale Serve fetch
passed. Twenty-five signed upgrades (including ten extra CLI sessions and a
four-of-five concurrent source-capacity check) passed on the same host. An
additional real CLI connection from Agle to Brian's original physical host over
verified HTTPS Tailscale Serve ran a command that asserted Brian's existing OS
username and hostname. This used a random, disposable fixture capability and
fixture account/bootstrap data, not real OAuth or production admission. Brian's
owned SSH profile and Serve process were confirmed removed afterward. Its prior
Serve configuration was empty and was restored; Agle's preexisting port 443
forwarder was preserved.
