# Customer Mac setup storage capacity

Ordinary customer setup checks Foundation's capacity for important usage before
downloading its pinned factory image. Apple recommends this query for downloads
the user explicitly requests and resources required for application functionality.
It includes space macOS expects to reclaim from nonessential or cached resources.
See [Checking Volume Storage Capacity](https://developer.apple.com/documentation/foundation/checking-volume-storage-capacity).

The controller first verifies its signed app and the bundled Aglit Developer ID
restore helper. Native filesystem metadata must place the actual private setup
directory on the startup Data volume; native disk metadata must bind that volume
to the startup system's APFS volume group and container. Setup then invokes only
the helper's read-only `--important-capacity` branch with that admitted private
destination, so another volume's quota cannot inflate the estimate. A missing or
changed helper, failed signature, unknown volume, timeout, cancellation or noncanonical bounded
integer response stops setup. The owned native command is awaited through cleanup.

The required capacity remains the complete archive length, declared uncompressed
disk length and 16 GiB of headroom. This estimate neither reserves storage nor
proves immediately free bytes. Actual download and import errors remain
authoritative; archive length, digest, exclusive destination and native custody
checks remain required. Setup performs no purge, snapshot removal or allocation
probe. The separate factory qualification retains its existing immediate-space
check and 32 GiB reserve.

On the current MacBook Air on October 20, 2026, the original hash-verified native
helper reported 267,867,513,820 bytes for important usage while `statvfs` reported
62,179,692,544 immediately available bytes. System Settings displayed approximately
267.88 GB available. For the retained 19,378,762,624-byte archive and
50,000,000,000-byte disk, ordinary setup requires 86,558,631,808 bytes. The native
important-usage estimate passes that preflight; this read-only measurement does
not establish a completed download, VM setup or factory qualification.
Fresh signed packaging and native setup acceptance remain required.
