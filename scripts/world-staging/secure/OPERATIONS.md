# Separate Aglitica service candidate

Prepared for review only. The private preview still runs its original user
agent. Do not start a second bridge on its port. See ../ROUTING.md and
RESULTS.md. A compromised host process is outside the guest isolation
boundary. Do not treat the Node permission model as a VM or assume that
any checklist proves the absence of remote code execution.

## Approval-gated installation

After Allen approves account and system job creation, use a maintenance
window on the selected Mac. Run the following as root from a trusted clean
shell, once per environment. Set E explicitly, choose an unused local
system ID (example 411), and abort on collisions. B is an independently
verified root-owned release bundle. Do not execute a writable checkout as
root. Require Python 3.11+ with root-owned libraries and a patched standalone
Node binary. Validate Apple signing, virtualization entitlement and hashes
before installation. Use the kernel extraction and entitlement instructions
in ../RUNTIME.md with this directory's Boot.swift. Include the matching
Alpine v3.25 aarch64 netboot initramfs-virt as alpine.img and pinned APK
cache. Never mount or parse journey images on macOS.

```sh
set -eu
E=staging
N=411
B=/private/var/root/reviewed-aglitica
case "$E" in dev|staging|production) ;; *) exit 1;; esac
U=_aglitica_$E
D=/Library/Aglitica/$E
test ! -e "$D"
! id "$U" >/dev/null 2>&1 || exit 1
test -z "$(dscl . -search /Users UniqueID "$N")"
test -z "$(dscl . -search /Groups PrimaryGroupID "$N")"
if dscl . -read "/Groups/$U" >/dev/null 2>&1; then exit 1; fi
dscl . -create "/Groups/$U"
dscl . -create "/Groups/$U" PrimaryGroupID "$N"
dscl . -create "/Users/$U"
dscl . -create "/Users/$U" UniqueID "$N"
dscl . -create "/Users/$U" PrimaryGroupID "$N"
dscl . -create "/Users/$U" UserShell /usr/bin/false
dscl . -create "/Users/$U" NFSHomeDirectory /var/empty
dscl . -create "/Users/$U" IsHidden 1
dscl . -create "/Users/$U" Password '*'
install -d -o root -g wheel -m 755 /Library/Aglitica
install -d -o root -g "$U" -m 750 "$D"
cd "$D"
install -d -m 700 operator operator/secure apk
install -m 700 "$B/python3" operator/
install -m 600 "$B/runtime.sha256" operator/
install -m 600 "$B"/secure/* operator/secure/
install -m 600 "$B"/apk/*.apk apk/
install -m 600 "$B"/{kernel.efi,alpine.img,trust.json} .
install -g "$U" -m 750 "$B"/{node,boot} .
install -g "$U" -m 640 "$B/kernel" "$B"/secure/{gateway,policy,bridge,guard}.mjs .
touch disabled
operator/python3 -I operator/secure/disk.py create
chown "$U:$U" journeys.img vm.lock
chmod 600 journeys.img vm.lock
operator/python3 -I operator/secure/install.py "$E"
for f in ai.aglit.aglitica."$E".*.plist; do
  plutil -lint "$f"
  test ! -e "/Library/LaunchDaemons/$f"
  install -o root -g wheel -m 644 "$f" /Library/LaunchDaemons/
done
```

The account has no interactive login, home, team group, code checkout,
SSH agent or keychain. Only vm.lock and journeys.img are writable by it.
LaunchDaemon profiles deny outbound traffic except the gateway's exact
localhost TCP port. The bridge profile also wraps the launcher. The
guard and maintenance jobs run separately as root and never relay guest
bytes. Keep runtime and operator paths root-owned. Verify these assumptions
under the final account, including lack of tailnet CLI and keychain access.
sandbox-exec is deprecated. Failure or lack of enforcement blocks rollout.
Verify launchd log paths are writable at startup by precreating root-owned
logs with service group write for bridge and gateway. Rotate locally with
newsyslog at 1 MiB, retain five, reopen during a maintenance restart.

## Release contract

trust.json contains env, origin (the exact HTTPS machine name and port),
frames (exact same-environment Console origins), runtime (mapping of boot,
kernel, node, bridge.mjs, gateway.mjs, guard.mjs and policy.mjs to reviewed
SHA-256), approved (image hashes) and blocked (hashes or versions).
Generate those hashes on a trusted build machine, compare on target and
keep trust.json root-only. Only an authorized operator updates it. Verify
the whole bundle including operator scripts offline. Always use distinct
origins, storage, users, builds and trust files. Do not reuse release
artifacts across environments.

From D in a root bash shell use the following commands one phase at a time.

```sh
run_release() { /bin/bash operator/secure/deploy.sh "$E" "$@"; }
run_release prepare "$B/distribution"
# Inspect candidate.json, version, image hash and files against the reviewed
# distribution. Approve the exact hash in trust.json before activating.
# First installation only, while disabled and before opening Serve
for role in guard bridge gateway daily; do
  launchctl bootstrap system "/Library/LaunchDaemons/ai.aglit.aglitica.$E.$role.plist"
done
run_release activate
# Only after routing checks, private.json and a fresh route lease
test -s route && rm disabled
# Emergency shutdown, including established streams within 500 ms
run_release close
# Maintenance recovery, only from a still approved image
run_release rollback
```

Before first bootstrap, stage approved candidate.gz as current.gz and
candidate.json as manifest.json with install -g "$U" -m 640 for each.
No service may be exposed before guarded activation. If no safe image
exists the gateway stays closed. A stale maintenance lock needs operator
inspection. Restart disconnects rooms. The 26 s drain admits no new work.

The gateway allows exact GET files checked by size and hash, redacted
GET /health and same-origin /ws upgrade. All other routes and methods
are refused. It does not implement saves or auth. Require the game team
to define the save methods, limits, ownership, quota and atomic writes
under DATA_DIR, and handle a missing /auth/status for anonymous mode.
Require hosted.json environment and preview=false for Production, a
non-preview anonymous client and an explicit asset inventory before release.
No echo or arbitrary upload target. Verify browser gameplay after integration.

Monitor guard.log, bridge.log, gateway.log, launchctl exits, route freshness,
private health, backup age and free disk every minute. Alert the host operator
on two failed probes, lease loss, any restart loop, backup older than 26 h
or less than 2 GiB free. Keep the gateway off on trust failures. Configure
alert delivery and rotation before enabling access. With no guest NIC, no
mounted host share, chroot read-only and UID 1001, the only intended write
target is /data on a synchronous nodev,nosuid,noexec 128 MiB FAT volume.

Backups at 04:15 local stop the guest and interrupt rooms. Budget 512 MiB
for live, daily, temporary and prior restore copies, plus runtime and images.
This is a local crash-consistent copy, not off-device disaster recovery.
To restore in a scheduled window, run run_release close, mkdir .maintenance,
launchctl bootout "system/ai.aglit.aglitica.$E.bridge", then
operator/python3 -I operator/secure/disk.py restore. Archive any prior
before-restore.img first. Bootstrap the same bridge plist, rmdir .maintenance,
verify health and restored data privately and only then remove disabled
and reactivate. Keep backups separate between environments.

## Advisory review on 2026-12-22

[Alpine 3.22 main](https://secdb.alpinelinux.org/v3.22/main.json) lists
fixes through nodejs 22.24.0-r0 (including CVE-2026-143941), openssl
3.5.10-r0 (CVE-2026-84785) and busybox 1.37.0-r24 (CVE-2026-38755).
These match the guest pins. The host used Node 22.18.0 in the trial.
Replace it with a current patched version and check
[Node security](https://nodejs.org/en/blog/vulnerability/) and
[OpenSSL advisories](https://openssl-library.org/news/vulnerabilities/)
before rollout. Do not infer coverage of later advisories from Alpine.
[Alpine 3.25](https://secdb.alpinelinux.org/v3.25/main.json) did not
establish kernel coverage. [Kernel releases](https://www.kernel.org/releases.json)
listed 7.3.10 on 2026-12-19, newer than pinned 7.3.9-0-virt.
Block public release until kernel and matching modules are refreshed and
reviewed against [Linux CVEs](https://www.kernel.org/doc/html/latest/process/cve.html).
The host operator should subscribe to upstream security notices and review
the feeds weekly and before each deployment. For a relevant fix close access,
block affected hashes, verify signatures, update all related pins including
the extracted kernel and module archive, rebuild both image slots and
repeat private restore, protocol, load and routing checks. No auto-update,
notification subscription or public switch was installed.
