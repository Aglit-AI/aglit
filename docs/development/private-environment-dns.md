# Private Dev and staging DNS

The active authoritative resolver runs on the original Windows controller,
`DESKTOP-M7SSBMQ`, user `shiki`, hardware UUID
`89A8789A-A446-7914-AD3D-D843AE4E4089`. Its existing Tailscale node is
`eglit.<tailnet>.ts.net`, node ID `4162605987231746` (read its IPv4 with
`tailscale ip -4 eglit`).
These are identity checks, not permission to remap another device.

| Setting | Active value |
| --- | --- |
| Nameserver | Eglit's Tailscale IPv4, UDP and TCP 53 |
| Restricted Tailscale DNS routes | `dev.aglit.ai`, `staging.aglit.ai` |
| `dev.aglit.ai` apex and wildcard A answer | Brian's Tailscale IPv4 |
| `staging.aglit.ai` apex and wildcard A answer | Milly's Tailscale IPv4 |
| Resolver | Official CoreDNS 1.15.0 Windows amd64 |
| Supervisor | `Aglit Private Environment DNS`, limited current user, hidden, at logon |
| Private runtime root | `C:/Users/shiki/.aglit-ai/development/private-dns` |
| Launcher | `run-private-dns.ps1` under that private root |
| Durable nonsecret receipt | `provisioning.json` under that private root |
| Repository launcher source | `scripts/dev/run-private-environment-dns.ps1` |

Brian runs the shared Dev public API, its OpenOrange store and the Dev web surfaces. Tailnet clients enter through Brian on TCP 443. Agle terminates TLS with its existing certificate, hosts Metro and the local device runtime, and runs its own Vite instance. Its loopback API port 58887 forwards to the authoritative API on Brian at 59787. Agle keeps the original closed Dev store for recovery. The Dev mail transport remains on Agle and is available to Brian over a private loopback tunnel. Milly serves Staging.

Agle publishes committed `dev-swarm` source to Brian with `ai.aglit.development.follow-brian`. An additional development laptop can follow the same source and run its own web or native UI against the shared Dev API. The shared API database and signing keys belong on the API host. Brian receives its recipient-encrypted Dev configuration from the team's Staging Deploy Credentials project. A fresh API projection needs the generated types, the public API client, the shared UI management output and the Pipeline UI output before its worker can start. Verify the candidate on its own loopback port and check account continuity before switching the shared route.

For QA, use the testing device's own browser profile. Check the shared endpoint from a second device while a cold client loads. An exhausted SSH transport can reset TLS on every client even if the loopback API is healthy. On Agle the running `ai.aglit.development.brian-transport` job has a per-process file-descriptor limit of 8192. After replacing its plist, verify launchd has loaded it and check HTTPS through Brian.

For recovery, the resolver retains `dev.zone.before-brian-20261126` and Agle retains the previous web LaunchAgent under `~/.aglit-ai/development/ai.aglit.development.private-web.before-brian.plist`. When restoring DNS, bump the SOA serial above the active value and verify both names from another tailnet device.

The release ZIP came from the official
[CoreDNS release](https://github.com/coredns/coredns/releases/tag/v1.15.0) and was
verified against its official SHA256 file. The archive digest is
`873A0A73EDBA0930C05EC58F4C62CF1E6D19A4564A38E7914BD305E15912F52B`;
the extracted executable digest is
`8B544EB7DF51FC8342FB15C2671647A76235191C51DE783DC1464F3911E1FE75`.
The launcher rechecks that executable digest and the original physical host,
account and Tailscale identity before each start. Keep runtime installation
outside the repository; no provider secrets or signing keys belong here.

The Corefile contains three listeners sharing only the exact Tailscale IP. The
two environment blocks read `dev.zone` and `staging.zone` with 60-second TTLs.
Increase the affected zone's SOA serial when editing its address and verify the
new answer after CoreDNS reloads the zone. The catch-all
block returns `REFUSED`. There is no forwarder, cache or query-log plugin, and no
HTTP/admin listener. Do not replace the bind address with an all-interface
listener. Existing Windows DNS-related service sockets are unrelated and remain
untouched. No firewall, ACL, administrator privilege or stored password was
required for this deployment.

The scheduled task runs the system Windows PowerShell executable with
`-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File` targeting the
private launcher. Its principal is the existing interactive user with limited
run level. It has no execution time limit, allows operation on battery and
restarts confirmed failures up to three times one minute apart. CoreDNS itself
runs with `GOMAXPROCS=1`. This setup resumes at user logon; it is not qualified as
an unattended pre-logon system service. Preserve this controller's existing
accounts, sessions and other scheduled tasks.

## Verification and maintenance

Use `Get-ScheduledTask -TaskName 'Aglit Private Environment DNS'` and inspect only
the matching executable's process and UDP/TCP endpoints. The fixed launcher is
suitable for the scheduled task; invoking another copy while it is running
would race the same port. Update through one service owner and compare the
existing task/action before replacing it. Do not stop unrelated port-53 owners.

From Agle, actual queries are:

```sh
ns=$(/Applications/Tailscale.app/Contents/MacOS/Tailscale ip -4 eglit)
dig @"$ns" dev.aglit.ai A
dig @"$ns" test.staging.aglit.ai A +tcp
dig @"$ns" example.com A
```

Require authoritative environment answers with recursion unavailable and the
external query refused. Then verify normal system resolution on an actual
Tailscale client; direct queries alone do not prove split-route adoption. The
control-plane route readback and Agle system resolver were verified after both
restricted routes were saved. An exact task-owned restart also passed the same
cross-device checks. Keep public production resolution unchanged and preserve
all existing nameservers/routes. Do not publish the private resolver or its
answers as public DNS records.

The old Agle 1053 user service was stopped and its exact autostart descriptor
removed. Its private evidence and unused privileged Mac installer remain retained
for review; they are not active dependencies or pending manual setup steps.
