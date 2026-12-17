# Normal Mac package outputs

> **Not wired (2026-12-17).** 9876ad2954 (2026-11-08, "Honor manual-only Pipeline
> cleanup policy") removed the only `afterBuild` call from `package-build-receipt.cjs`.
> Nothing runs this collector automatically, so no capsule records `collection-runs/`.
> Payload retention for `native-packages/github-build-*` is enforced by the storage
> budget's `native-package-payload` family (newest two complete packages; see
> `docs/development/disposable-build-storage.md`), which also runs before every
> Pipeline capacity wait. The protocol below describes the collector if it is re-wired.

Desktop and Host builds reserve their output paths before allocating payloads.
New Mac builds use the original Pipeline runner configuration's artifact root
(`artifactDirectory`, then `buildDirectory`, then its state artifact directory),
or `~/.aglit-ai/purgeable-artifacts` when that configuration is absent. PackageCD's
capacity-only storage override does not select the payload root.

Payloads live under `native-packages/github-build-<original output identity>`.
Original allocations, receipt selection, logs, timings, native witnesses, reader
uses and retirement journals remain in private package operation capsules under
`~/.aglit-ai/release-artifacts/.package-operations-<package>`.
Existing output paths are not moved or adopted into the new protocol.

After the original build command and every recorded heavy/finite process group
close, the original operation becomes terminal. Before allocation, the Pipeline
customer publisher creates the same original reservation as package commands.
It registers its prepared reader under the output admission lock before finishing
the build, preserving the gap before inspection or upload. The GitHub publisher
consumes an explicit saved native build; its cloning and independent inspection
readers register the actual input scope. Ordinary readers require a completed
build. Reader scopes close only after
the actual synchronous or awaited input work closes. Independent Pipeline
customer reconciliation registers its own input scope as well as initial upload.

V2 reader records bind the actual reader source root/revision and held helper and
consumer digests. Committed blobs and native process/source timing qualify that
history; the producer revision is not substituted for the reader revision.
Git-less or staged tooling can still read under a registered protected scope.
Its unavailable historical qualification defers retirement. Closed records can
use exact recorded Git blobs and reviewed helper compatibility after source
advancement; a missing original source checkout is not itself a live reader.
Explicitly reviewed v1 consumer digests have closed-scope compatibility. Active,
missing, malformed or unknown-version/source records remain protected.

Finishing an original Mac build attempts an immediate native component seal
under the output lock. A later collector requires that original witness; it
does not recreate missing initial membership. Collection runs through the
supported heavy wrapper in explicit nonallocating maintenance mode, including
below the build reserve, without force-releasing another owner's lease. A busy wrapper,
unknown native custody or incomplete reader adoption preserves the output and
does not turn a completed build or upload into a retry.

The collector preserves the newest two complete usable packages, exact current and
queued inputs, selected publication and installer inputs, paused work, registered
readers, and actual delta or incremental bases. Artifact files are independent
components, so retaining a delta ZIP does not itself retain an unrelated DMG or
raw App. Native directory custody is still required for any tree retirement.
Warm dependency, CAS and Nx caches, source, Git history, user data, logs and audit
records are outside this payload retirement scope.

For an explicitly selected older expanded App, the existing maintenance command
accepts `--inside <trigger-capsule> <allocation-sha256> --operation <older-operation-id>
--component expanded-app`. This admits only the original `artifacts/mac-arm64`
directory, requires a newer complete usable package, and preserves every other
component and the broad collection cursor. Newest-package, reference, native
custody and one-use commit checks still apply; unknown selections are rejected.

Before each component commit the collector repeats typed reference projection
and verifies its unchanged controls while holding that output's admission lock.
Each projection admits at most 4,096 controls within 16 MiB and 30 seconds. The
authoritative Pipeline current/queued input graph must also be available; an old
backend or incomplete graph defers collection rather than treating a bounded
UI snapshot as the complete queue.
The native helper independently rechecks original volume/inode/birth/metadata,
full file digests, native process/cwd/open/mapped references, the original global
lease and exact maintenance ancestry. It claims only the original component and
records durable per-member unlink intent and completion. Unknown, legacy or
unadopted current readers defer retirement. Old audit receipts are provenance;
current selectors and unresolved operations provide active references.

Exact reviewed legacy reader closures can establish a finite input role for an
expanded App component. The current invocation or registered future launch route,
held source bytes, native occurrence, configuration and canonical input routes
remain mandatory. Unfinished resources keep their custody and exact input paths;
a disjoint finite role does not declare them closed. These compatibility roles
do not qualify ZIP or DMG retirement. Unknown source versions, aliases, roles or
inputs still defer. Ordinary current readers retain their registered-read
contract across source revisions.

The reviewed Mac GitHub inspection publisher revisions `ae09c1f4` and
`12a4e257` share the existing first-byte input admission and selectors. The
latter only adds optional pinned introduction source blobs for inspection.
Their exact hashes participate in the existing Mac-only input compatibility
list; helper provenance, native occurrence and complete reader inventories
remain required. This does not equate publication success or adopt unknown readers.

The exact selected vendor-bootstrap schema pair `cace91b7` → `3b4c0587`
changes only the request password pattern. Its native-manifest/compilation
input projection is identical. Mac input inspection records that narrow
compatibility with the existing helper and native-occurrence checks; it does
not change the actual schema, approve password/authentication behavior or
accept publication. Other schema versions and input paths remain unqualified.

Runtime health updates do not change the input-policy fingerprint. Every read
still validates the exact durable key and namespace migration, and compares all
active, rollback, session, live and recovery input selectors, paths and statuses.
A stored-versus-fallback winner change remains a policy change.

Deferred collection rows include bounded family counts, matches and source
control digests so an adoption gap is visible in the normal run record.

Each invocation visits up to eight original output capsules. Its private cursor
wraps and advances across completed, selected and deferred capsules. A separate
65,536-entry metadata bound protects inspection; there is no payload slot quota
that requires deleting a valid delta base. Completed control records remain
preserved rather than being counted as retained payload slots.

The recorded group checks do not prove historical descendant genealogy.
Escaped descendants, interrupted initial custody, unknown selectors, unsupported
volumes and frozen old producer versions remain explicit adoption or recovery
work. This source change does not hot-edit frozen builds or establish production
adoption by itself. Host descriptor, configured producer and stored admission
readers keep an explicit deferral until original output read admission spans
descriptor/base reads through durable reference publication. Windows keeps its
existing output lifecycle.


New original Mac package builds observe the canonical ten GB reserve once per
second across cwd/home/tmp and their original artifact/capsule volumes. A low or
unavailable inventory stops only the retained heavy-wrapper ChildProcess through
its existing shutdown path. The aglit-package-build-wrapper-capacity-v1 frame
reports wrapperStarted:true; package compilation may not have started while the
wrapper was waiting for its lease. Original native group records retain that
execution evidence. This frame is distinct from a before-start waiting outcome.

The observation closes before native completion recording, receipt publication,
first sealing and retention. Windows and older immutable reservations retain their
existing admission behavior. Original physical-host guards remain separate.

Original Host archive DMGs can gain the native `com.apple.diskimages.recentcksum`
cache attribute after sealing. The native collector admits only that single added
attribute and ctime change while the original full SHA-512, volume, inode, birth,
size, modes, ownership, links, flags and ACL remain unchanged. A versioned private
`dmg-checksum-cache.json` receipt binds the original witness/row and the exact new
metadata snapshot; it never rewrites the original seal or strips metadata. Normal
strict held-file checks and the fresh one-use caller commit remain mandatory.
Other metadata changes and unknown interrupted claims remain protected.
