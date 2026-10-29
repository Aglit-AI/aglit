# Original Windows output creation checkpoint

The shared `package-build-receipt.begin/finish` path used by Desktop and Host
captures a new Windows producer's kernel process occurrence before its packagers
start. A private `windows-output-origin.json` binds the original operation,
source, planned output paths and admitted helper bytes. Its in-memory token is
required for the same live producer to seal its successful assets. There is no
CLI or legacy-output adoption path.

On success, native Windows read handles bind the original output directory and
every declared release asset to File ID, birth time, volume serial, DACL digest,
length and full SHA256. Reparse points, links, unknown writers and changed native
identities fail admission. The helper writes and flushes the immutable witness
and its separate seal while those handles remain held. Exact original operation,
origin, built-receipt and helper hashes are checked again. This reuses the
existing publication native primitives; it never invokes their disposition
operation. Current Windows signing policy and publication validation are unchanged.

The witness scope is **declared release assets only**. It grants no descendant
closure, signature acceptance, original-output retirement or authority over the
expanded workspace/customer-controller tree. `sourceRetirementAuthorized` and
`nativeDescendantClosureVerified` remain false. Asset sizes above the existing
native 2 GiB digest bound preserve the build without creating a witness. A
post-build custody failure likewise preserves the successful build, selector and
all outputs, and reports that the witness was deferred.

Before this source checkpoint, Windows native-input sealing bound inputs and a
selected receipt, while Mac `afterBuild` owned only Mac output collection. The
Windows publication-copy collector explicitly retained original builds. This
checkpoint supplies original creation evidence for future Windows lifecycle
work; it does **not** close that retention gap. Older/current/queued/review/store/
delta-reader outputs stay protected. Original native Windows execution, installed
runner source-profile adoption, recovery and a complete reader-aware native
retirement policy still require separate evidence. No device, store or service
state was changed by this source implementation.

The appended PackageCD bootstrap reader profile covers the full recursive local
literal-import graph (190 exact files and the same four absent routes), including
the Windows helper's explicit PowerShell inputs. Earlier profiles and other
reader families are retained unchanged. The policy module itself is the trusted
profile root and is excluded from its own digest map to avoid a self-hash cycle.
This prevents the shared receipt's new Windows import from making ordinary Mac
or iOS maintenance an unknown reader; it does not certify a running installation.
