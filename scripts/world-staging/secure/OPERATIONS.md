# Private Production candidate on Miki

Review only. Nothing here authorizes installation, a network change or release.
Use a separate Tailscale node named aglitica-prod on Miki with independent
state and a game-only policy. This needs the owner's approval for a node,
its identity, ACL and HTTPS name. Do not reuse Miki's device hostname on
another port. Cookies ignore ports. Do not create the node, enable Funnel
or replace an existing Serve configuration. No Staging deployment.

## Owner approval 1 — accounts and offline files

One-time commands for a trusted root Bash shell on Miki. Stop on any error.
Require a separately reviewed root-only bundle and independently approved
SHA256SUMS covering every input, including the operator, standalone Python
3.11+ and its libraries, signed virtualization launcher, runtime files,
distribution, trust policy and a freshly initialized empty 1 GiB ext4 disk.
Prepare that disk only in a disposable unprivileged VM with disk.py create,
pack.sh DISTRIBUTION initialize and the signed boot launcher. Require
!initialized, a stopped launcher and verified image hash. Never use the
formatter image in either game slot or initialize an existing journey disk.
Do not run unreviewed checkout code as root.

```bash
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
B=/private/var/root/reviewed-aglitica
D=/Library/Aglitica/production
E=production
test "$(id -u)" = 0
test ! -e /Library/Aglitica
cd "$B"
shasum -a 256 -c SHA256SUMS
test "$(stat -f %z blank.ext4)" = 1073741824
codesign --verify --strict boot
for pair in bridge:411 gateway:412 login:413; do
  U=_agp_${pair%:*}
  N=${pair#*:}
  if id "$U" >/dev/null 2>&1 || dscl . -read "/Groups/$U" >/dev/null 2>&1; then exit 1; fi
  test -z "$(dscl . -search /Users UniqueID "$N")"
  test -z "$(dscl . -search /Groups PrimaryGroupID "$N")"
done
for pair in bridge:411 gateway:412 login:413; do
  U=_agp_${pair%:*}
  N=${pair#*:}
  dscl . -create "/Groups/$U"
  dscl . -create "/Groups/$U" PrimaryGroupID "$N"
  dscl . -create "/Users/$U"
  dscl . -create "/Users/$U" UniqueID "$N"
  dscl . -create "/Users/$U" PrimaryGroupID "$N"
  dscl . -create "/Users/$U" UserShell /usr/bin/false
  dscl . -create "/Users/$U" NFSHomeDirectory /var/empty
  dscl . -create "/Users/$U" IsHidden 1
  dscl . -create "/Users/$U" Password '*'
done
install -d -o root -g wheel -m 755 /Library/Aglitica
install -d -o root -g _agp_gateway -m 751 "$D"
cd "$D"
touch disabled
install -d -m 700 operator operator/secure apk modules packages
install -m 700 "$B/python3" operator/
install -m 600 "$B"/secure/* operator/secure/
install -m 600 "$B"/apk/*.apk apk/
install -m 600 "$B"/modules/*.ko modules/
install -m 600 "$B"/packages/*.apk packages/
install -m 600 "$B"/{kernel.efi,trust.json} .
install -m 755 "$B/node" .
install -g _agp_bridge -m 750 "$B/boot" .
install -g _agp_bridge -m 640 "$B/kernel" "$B/secure/bridge.mjs" .
install -g _agp_gateway -m 640 "$B"/secure/{gateway,policy}.mjs .
install -m 600 "$B/secure/guard.mjs" .
install -o _agp_bridge -g _agp_bridge -m 600 "$B/blank.ext4" journeys.img
printf 'clean\n' > vm.lock
chown _agp_bridge:_agp_bridge vm.lock
chmod 600 vm.lock
ditto --noacl /Applications/Tailscale.app operator/Tailscale.app
chown -Rh root:wheel operator/Tailscale.app
chmod -R go-w operator/Tailscale.app
codesign --verify --deep --strict -R='anchor apple generic and identifier "io.tailscale.ipn.macsys" and certificate leaf[subject.OU] = "W5364U7YZB"' operator/Tailscale.app
shasum -a 256 -c operator/secure/runtime.sha256
operator/python3 -I operator/secure/install.py production
for f in ai.aglit.aglitica.production.*.plist; do plutil -lint "$f"; done
```

Set cliSHA256 in the reviewed trust.json to the exact approved executable's
digest. Miki's signed binary measured a8d539cb475bdbb2dcea329194700410b385b0f46642ee5476e6c214b1dee13a.
Updates require revalidation. The guard checks root ownership and modes on
the entire path and refuses symlinks. A dedicated node must have its own
status client. The current system client may describe the device node,
so a correct game-only baseline and node-bound status checks are gates
before enabling any access.

## Owner approval 2 — private service and maintenance

Keep disabled present. Require the dedicated private node and verified
private.json baseline before starting the guard. Require trust.json with
env production, exact HTTPS origin including port 8443, frames, public false,
runtime (SHA-256 by filename for boot, kernel, node, bridge.mjs, gateway.mjs,
guard.mjs and policy.mjs), cliSHA256, approved image hashes and blocked
versions or hashes. Never approve a hash just because a build produced it.
The controller uses ignored .aglit/ship.env, PUBLIC=0, and an empty PREPARE
for rehearsal. The private package requires --forwarded --environment
production, no --public and no --preview. No remote pipeline receives root.

```bash
run_release() { /bin/bash operator/secure/deploy.sh production "$@"; }
run_release prepare "$B/distribution"
# Stop here for independent review of candidate.json and candidate.gz.
# Resume only once an approved policy covers this exact hash.
operator/python3 -I -c 'import runpy,json,pathlib as p; r=runpy.run_path("operator/secure/release.py"); r["safe"](json.load(open("trust.json")),p.Path("candidate.gz"),json.load(open("candidate.json")))'
install -g _agp_bridge -m 640 candidate.gz current.gz
install -g _agp_gateway -m 640 candidate.json manifest.json
for role in gateway bridge guard daily; do
  f=ai.aglit.aglitica.production.$role.plist
  test ! -e "/Library/LaunchDaemons/$f"
  install -o root -g wheel -m 644 "$f" /Library/LaunchDaemons/
  launchctl bootstrap system "/Library/LaunchDaemons/$f"
done
curl -fsS -H "Host: $(operator/python3 -I -c 'import json;print(json.load(open("trust.json"))["origin"][8:])')" http://127.0.0.1:58382/health
run_release activate
```

No sign-in job is registered. The separate profile denies all outbound
traffic. Production needs a reviewed exchange restricted to Aglit's exact
login endpoint, plus a guest account binding that never forwards a login
cookie. Never enable the Dev-only handler or give the guest a NIC.
Sign-in, reboot, true launchd rollback, private team HTTPS and monitoring
must pass before launch. Require the coordinator to verify the external
address header on a controlled route and check every other port stays
private. No public switch is provided here.

## Recovery and monitoring

Run each operation separately under the same root shell after approval.

```bash
run_release close
# To roll back to an approved, unblocked image after closing
run_release rollback
# To restore a snapshot in a separate maintenance window
run_release close
mkdir .maintenance
launchctl bootout system/ai.aglit.aglitica.production.bridge
# Wait until clean unmount and exclusive disk access are confirmed.
test "$(cat vm.lock)" = clean
operator/python3 -I operator/secure/disk.py restore
launchctl bootstrap system /Library/LaunchDaemons/ai.aglit.aglitica.production.bridge.plist
rmdir .maintenance
```

Closing cuts the gateway lease and disconnects clients. Disabled stays in
place through recovery. Recheck health and the journey privately. Never
remove the maintenance lock after an interrupted operation without checking
launcher and disk state. The daily 04:15 local backup interrupts rooms.
The 1 GiB live disk plus seven snapshots, one pending and one pre-restore
copy need 10 GiB plus runtime and build space. Keep extra room for repeated
restores. Use encrypted off-device storage with an independent access
policy before real saves. Only a synthetic off-device copy was tested.

Check every minute for a stale 15-second route lease, two failed health
checks, restarts, snapshots older than 26 hours or less than 2 GiB spare.
Set up alerts and rotate service logs at 1 MiB with five copies before
enabling access. No alert destination or backup transport has been enabled.

## Review guide

Run node gateway.test.mjs against local stubs. Inspect the size and time
bounds, isolated cookie handling and the four-per-address and 16-total
socket limits. Check the fail-closed operator with a disposable VM, both
versions and a synthetic journey. Tests on Miki used a temporary launcher,
simulated browser addresses and reduced drain waits. They did not install
accounts or jobs. The sandboxed launcher and gateway returned health
success together and denied unrelated file and socket operations.

## Advisory review on 2026-12-22

[Alpine 3.22 main](https://secdb.alpinelinux.org/v3.22/main.json) lists
fixes through nodejs 22.24.0-r0 (including CVE-2026-143941), openssl
3.5.10-r0 (CVE-2026-84785) and busybox 1.37.0-r24 (CVE-2026-38755).
These match the guest pins. Miki used Node 22.24.0 for the latest private tests.
Replace it with a current patched version and check
[Node security](https://nodejs.org/en/blog/vulnerability/) and
[OpenSSL advisories](https://openssl-library.org/news/vulnerabilities/)
before rollout. Do not infer coverage of later advisories from Alpine.
[Alpine 3.25](https://secdb.alpinelinux.org/v3.25/main.json) did not
establish kernel coverage. [Kernel releases](https://www.kernel.org/releases.json)
listed 7.3.10 on 2026-12-19. The private VM now pins 7.3.10 and its modules.
Block public release until kernel and matching modules are refreshed and
reviewed against [Linux CVEs](https://www.kernel.org/doc/html/latest/process/cve.html).
The host operator should subscribe to upstream security notices and review
the feeds weekly and before each deployment. For a relevant fix close access,
block affected hashes, verify signatures, update all related pins including
the extracted kernel and module archive, rebuild both image slots and
repeat private restore, protocol, load and routing checks. No auto-update,
notification subscription or public switch was installed.
