# Aglit World · isolated Staging host

See [private routing policy](ROUTING.md) and [character replies](REPLIES.md).
The optional echo fixture accepts only short masked unfragmented
frames up to 125 bytes. Never publish it or use it for authenticated play.

## Placement

Brian had no managed guests or Tart entries, 20 GiB free, load 2.87 on eight
cores, 74% reported free memory. Reserve one virtual CPU and 512 MiB. Runtime
used 109 MiB disk before a second 30 MiB rollback image. No additional spend.
Miki (47 GiB, 1.57) has a demo guest and two EFTO-429 entries. Milly (31 GiB,
2.20) runs CLI-E2E-Mac and Staging. Mike (18 GiB, 20.23) controls pipelines.
Agle (93 GiB, 8.81) owns Git. No demo VM or simulator lifecycle changes.

## Operator steps

See [secure operations](secure/OPERATIONS.md) and [measurements](secure/RESULTS.md).
The top-level bridge and packer remain compatible with the current private
Staging VM only. Never expose that instance. From the existing private runtime
use bash "$SOURCE/deploy.sh" /absolute/reviewed/distribution or rollback.
The migration recognizes only the measured initial image and installed
launcher. Subsequent images carry version and hash metadata. Put one blocked
version or hash per line in blocked.txt. No implicit echo or automatic
deployment of the echo fixture. The private packer accepts explicit echo for
offline use only. Do not switch 8443 or install the candidate without review.
The secure path uses a separate runtime and explicit environment. The game
release owner must adopt its prepare and approval steps before migration.
