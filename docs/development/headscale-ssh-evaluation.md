# Aglit-managed Headscale for optional SSH

**Subsequent decision:** use standard SSH over the existing private Cloudflare
WebSocket path to avoid an additional coordinator/relay fleet. This document
retains the upstream alternative evaluation; see [the chosen source design](private-ssh-tunnel.md).

Status: upstream evaluation, not a deployed or integrated product feature.
The custom HTTP SSH transport, native handlers, CLI switches, schemas and its
documentation from this chat were removed. Pre-existing application-update and
Windows-installation edits were preserved. No employee network/account was changed.

Allen selected an Aglit-managed service and asked to minimize additional costs.
The proposed boundary is therefore **existing Cloudflare access for Aglit web/mobile,
Headscale/WireGuard only for optional device-to-device SSH**. Do not migrate all
application traffic or require customers to run Headscale themselves.

## Reuse upstream components

| Responsibility | Component |
| --- | --- |
| Enrollment, peer keys, network policies | Unmodified Headscale |
| Private encrypted networking, traversal, relay fallback | Tailscale/tsnet |
| SSH protocol and OS-account authentication | OpenSSH, Microsoft's maintained Windows port |
| Aglit setup | Component discovery, explicit opt-in, enrollment and status |

The official Headscale v0.29.7 Darwin/arm64 binary was downloaded for isolated
evaluation and matched its release checksum:
`1c2e772f35a61142a1582fba5e8919adaeace9a9b2abddd039f9872141585df0`.
This verifies the release inventory, not an independent security audit. The
version's minimum Tailscale client is v1.80; a supported patched client must also
meet current security advisories. Tailscale v1.104.5 was the latest release found
on November 3, 2026. Do not infer that an old version is safe merely because it
meets the coordinator's minimum version.

Do not fork the cryptography, transport, SSH parser or Windows terminal handling.
Tailscale's stable `tsnet.Server.ControlURL` accepts a different coordinator and
its userspace stack can own independent application state. This is preferable to
changing a user's existing system Tailscale login server, DNS, routes or VPN.
An embedded implementation still needs actual desktop/mobile validation.

## Policy evaluation

`scripts/dev/headscale/owner-policy.cjs` generates one explicit same-user grant
per authoritative Headscale owner, allowing only `tcp:22`. An empty owner list
generates `grants: []`, never the upstream implicit allow-all default. `ssh: []`
does not authorize Tailscale's embedded SSH server; ordinary OpenSSH authenticates
the selected local OS account independently.

Input names must be obtained from trusted enrollment, not caller-supplied email,
role or user fields. Production owner names should map to immutable Aglit account
IDs. Do not use mutable display names/email addresses as authorization identity.
Do not turn personal nodes into shared tagged nodes as an implementation shortcut.

The initial `autogroup:self` candidate parsed but failed its same-owner assertion
in the pinned upstream policy tester. Inspection of that release's
`hscontrol/policy/v2/test.go` showed that the tester evaluates global filters,
while self policies also involve node-specific compilation. This does not establish
that real self-policy traffic is broken. Explicit same-user rules remove this
ambiguity and follow Headscale's documented alternative to expensive per-node
self-policy compilation.

The reusable evaluation command starts an unmodified Headscale process, bound only
to loopback, with a fresh private SQLite database and synthetic Alice/Bob nodes:

```sh
node scripts/dev/headscale/evaluate.cjs \
  --binary /absolute/path/to/verified/headscale \
  --upstream-config /absolute/path/to/v0.29.7/config-example.yaml
```

It uses Headscale's own `policy check` against the live fixture database. Observed:

- Alice's first node to Alice's second node on TCP/22: allowed.
- Alice to Bob, and Bob to either Alice node on TCP/22: denied.
- Other tested TCP ports and UDP/22: denied.
- Deliberately asserting that cross-owner SSH is allowed: rejected.
- The exact evaluation process was stopped afterward. No real clients were enrolled.

This is policy-engine validation, not a real WireGuard, DERP, SSH, OIDC, Windows,
mobile or production tenant-isolation acceptance result. A production design also
needs peer-map/metadata isolation validation; a network ACL alone is not a claim
that one shared tailnet provides a fully isolated multi-tenant service. Headscale's
stated scope remains a single tailnet for personal/small-organization use.

## Windows setup

Connecting **from** Windows and accepting SSH **into** Windows are separate:

1. Discover Microsoft's existing `System32/OpenSSH/ssh.exe` first, including the
   correct system view for a 32-bit process. Many supported Windows installations
   already have it. Do not tell everyone to install PuTTY or another application.
2. If missing, an Aglit installer can offer the Windows OpenSSH Client capability
   or ship a qualified stable Microsoft client with the native runtime. Bundling
   needs the normal publisher/integrity/license/update qualification; do not fetch
   a GitHub "latest" preview and execute it. No bundled client is supplied here.
3. Headscale does not install an SSH server. Tailscale's documented SSH hosting
   platforms remain Linux and the open-source macOS CLI runtime. A Windows support
   proposal or experimental upstream branch is not a supported shipping server.
4. Windows hosting should use Microsoft's maintained OpenSSH server. First-time
   installation/service configuration can require elevation; state that only when
   hosting is chosen. Connecting alone should not need a new admin service.
5. Preserve an existing Windows sshd, keys, firewall policy and user Tailscale
   installation. Aglit-owned hosting needs its own qualified configuration/service
   when reuse would change another installation. Bind it to loopback behind an
   app-owned tsnet node, or only the intended private interface with explicit
   firewall scoping. Do not accept a default all-interface port-22 firewall rule
   as evidence of private-only access.
6. Keep standard host verification and public-key authentication, bind the allowed
   OS username explicitly, and disable password/root/admin escalation and forwarding
   unless separately required. Shell access still grants the local OS user's full
   normal authority; it is not a command sandbox.

Source inspection of Tailscale v1.104.5 `cmd/tailscale/cli/ssh.go` confirms that
`tailscale ssh` calls `findSSH()` and fails when no system SSH executable exists.
Merely wrapping that command would not solve the missing-client problem.

No Windows services, capabilities or firewall rules were installed/changed in this
evaluation. Actual Windows setup remains unimplemented and unqualified.

## Cloudflare compatibility and mobile

Headscale is a coordination server for Tailscale/WireGuard nodes. It does not wrap
arbitrary existing Cloudflare VPC sessions, nor does a Cloudflare connector become
a Headscale/WireGuard node automatically. Keep the transports side by side.

Headscale's published reverse-proxy guidance says Cloudflare Proxy/Tunnel is
unsupported because the control protocol uses POST connection upgrades with
`Upgrade: tailscale-control-protocol`. The page is explicitly community-maintained;
do not assume a new Cloudflare binding mode changes compatibility without testing
the actual native protocol. Do not invent a proxy protocol to bypass this limit.
Plan a compatible coordinator/relay endpoint, while device SSH ports remain private.
Cloudflare DNS-only hosting is different from proxying that endpoint through Tunnel.

Normal Aglit mobile/web use can retain the existing authenticated HTTPS/Cloudflare
path, with no VPN changes or separate app installation. If mobile later needs raw
SSH, investigate upstream `libtailscale`/tsnet inside Aglit. Its userspace networking
can serve only Aglit's sockets without taking the device-wide VPN slot. This does
not give other apps access. iOS/Android integration, Wi-Fi/cellular transitions,
memory/battery, background suspension and store qualification must be measured;
no always-on/background hosting capability is implied. Using the standard Tailscale
mobile app instead requires system VPN configuration and may conflict with another
VPN. Aglit must not silently switch it.

## Incremental cost constraint

Headscale and the proposed upstream libraries have open-source licenses; there is
no Headscale per-seat license charge. Aglit-managed coordination still needs compute,
persistent storage/backups, upgrades, monitoring and operational ownership. Use
existing suitable shared infrastructure only after capacity/isolation is verified.
No new paid resource or production deployment has been provisioned here.

Direct WireGuard SSH traffic does not traverse the coordinator. When direct
connectivity fails, DERP relays encrypted bytes and creates relay compute/egress
cost. File transfer and long streams can dominate that cost; interactive shell
usage alone is not a useful prediction of total usage. Do not assume the public
Tailscale relay network is an unlimited free commercial backend. A production
plan needs an approved relay arrangement, usage measurement and a budget.

Budget = incremental coordinator/storage/operations cost + metered relay egress.
No credible monthly dollar estimate is available without a hosting plan, active
node count, transfer volume and measured direct/relay ratio. A small pilot should
measure those before deciding whether the extra service is worth operating.

Cloudflare Workers VPC currently has no extra VPC fee during open beta, but normal
Worker request/compute pricing applies. That does not make a separate Headscale
coordinator or DERP relay free. Preserving the existing web/mobile transport avoids
moving its traffic into the new relay budget.

## Sources

- [Headscale source, scope and license](https://github.com/juanfont/headscale)
- [Headscale policy and explicit-user alternative](https://headscale.net/stable/ref/policy/)
- [Headscale Windows connection](https://headscale.net/stable/usage/connect/windows/)
- [Headscale reverse-proxy compatibility](https://headscale.net/stable/ref/integration/reverse-proxy/)
- [Headscale DERP](https://headscale.net/stable/ref/derp/)
- [tsnet server API](https://tailscale.com/docs/reference/tsnet-server-api)
- [Tailscale client SSH implementation, pinned release](https://github.com/tailscale/tailscale/blob/v1.104.5/cmd/tailscale/cli/ssh.go)
- [Tailscale SSH hosting prerequisites](https://tailscale.com/docs/features/tailscale-ssh)
- [libtailscale userspace library](https://github.com/tailscale/libtailscale)
- [Microsoft OpenSSH overview](https://learn.microsoft.com/en-us/windows-server/administration/OpenSSH/openssh-overview)
- [Cloudflare Workers VPC pricing](https://developers.cloudflare.com/workers-vpc/platform/pricing/)
