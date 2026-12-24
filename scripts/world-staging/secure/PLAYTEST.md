# Production rehearsal on Miki

This is an offline package. Nothing is installed under /Library and the reviewed
trust template has an empty approval list. Keep disabled present. No Serve or
Funnel changes are part of provisioning. A release and public access each need
Allen's approval. Dev and Staging remain private.

Miki has 16 GiB RAM, normal memory pressure, 44 GiB free disk, 10.8% CPU
and load 2.04 on eight cores during preparation. The tradeoff is a demo VM
on the same physical host. Leave it untouched. Milly is the fallback, with
a larger impact on Staging web and API availability. Avoid the signing Mac,
pipeline controller and source host. Reserve one vCPU, 512 MiB guest RAM
plus host processes, 128 MiB for a new raw disk and 512 MiB total disk-copy
budget. The private build directory including archives and restore copies
used 915 MiB. Never share disks, users, releases or trust between environments.

## Checks on 2026-12-22

The manual-room reference 382da76 used the exact private origin
from the operator inventory on port 8443, environment production, forwarded true,
preview false and public false in a private copy of server/hosted.json.
The working repository was not changed. This image is not a release candidate
for automatic matchmaking. Browser storage only. Voice, Creator, auth and
save routes remain closed. Require an anonymous browser entry check with
the new game build. Repack on every origin, mode or version change.

* Image SHA-256 db56d801f2ccc776711d14495fd85de2a216f30e34299e68f9c647eab8b73b94.
  The temporary loopback test guest reported the expected version in 4.94,
  3.23 and 3.25 seconds. Same-image slot rehearsal only. Wrong environment,
  public mode, missing approval and blocked version were refused. Blocked
  rollback removed the enabled marker. Rehearse two distinct approved versions
  before rollout.
* Blank disk backup and restore matched byte for byte with SHA-256
  44adb14ad7c6005c745a2500eb0e7deb68e7c9b7003cb9b8d38b4e1a0d184db1.
  This does not test saved journeys. The game requires separate storage work.
* Node 22.24.0 on the host reports OpenSSL 3.5.10. All four plists linted.
  Review the kernel and modules as required by OPERATIONS.md before use.
* Run node scripts/world-staging/secure/gateway.test.mjs on a clean checkout.
  Local synthetic peers held 24 sockets, the 25th and fifth on a /64 got
  429, and health remained available. Budget 12 upgrade attempts per address
  per 10-second window after origin and peer checks, four concurrent per
  address and 32 independent HTTP streams with eight per address. Up to
  three full eight-player worlds fit. Partially occupied rooms may increase
  world count. These are ceilings, not measured simulation throughput.
  Check matching, reconnect, solo fallback and invite behavior separately.

## Administrator handoff

After approval to provision only, use the root bash installation block in
[OPERATIONS.md](OPERATIONS.md) on Miki with E=production. Verify ID 411 is
unused as in that block. Use a clean root-owned bundle at
/private/var/root/reviewed-aglitica with audited sources and release files.
Do not execute the user-writable rehearsal tree as root. The distribution
must include environment, forwarded, public, preview and exact origin.
Set public to false in both trust.json and hosted.json. Keep approved empty
until an independent operator verifies the new image hash. Never authorize
the reference digest above. After the install block, before launch, run

```bash
test "$E" = production
test "$D" = /Library/Aglitica/production
cd "$D"
test -f disabled && test ! -e enabled
for role in bridge gateway; do
  install -o root -g "$U" -m 660 /dev/null "$role.log"
done
install -o root -g wheel -m 600 /dev/null guard.log
/bin/bash operator/secure/deploy.sh production prepare "$B/distribution"
plutil -lint ai.aglit.aglitica.production.*.plist
shasum -a 256 candidate.gz boot kernel node *.mjs
```

Stop here for independent review. For a later authorized private activation
use the release block in OPERATIONS.md, including the first-boot copies,
and check the sandbox, reboot, rotation, alerts and restricted account.
Keep disabled in place until routing and release approval. The sole existing
private 9443 mapping to 127.0.0.1:59518 must remain unchanged. Route drift
or missing lease closes the game. Never grant the game access to that service.
For an emergency stop as root use

```bash
/bin/bash /Library/Aglitica/production/operator/secure/deploy.sh production close
```
