# Signed host artifact reuse

Pipeline host builds keep the requested job source separate from the source
actually embedded in the immutable signed installer. A cache hit returns the
original installer, original manifest, original host entry and original notary
ticket. It never changes those bytes to claim the host was built from a later
whole-repository commit.

The host identity covers frozen host/shared source, authoritative viewer schemas,
packaging/admission helpers, icons, host dependency importer and transitive lock
closure, relevant dependency patch bytes, Node binary/version, native platform,
OS/Xcode toolchain, artifact flavor, public resource hashes and pinned publisher.
An unrelated guest application commit can reuse the host; changed host inputs
require a new native build. Actual bundled dependency bytes are also checked
against the retained compiler-input pins before reuse. Closed schemas reject
unknown inputs before native packaging or installation.

On a hit the producer skips compilation, Electron packaging, signing and notary
submission. It reruns native admission on the retained bytes: exact publisher,
strict code signature, stapled ticket and Gatekeeper on Mac; pinned Authenticode
on Windows. Original-host installation still independently admits the contained
application, original managed enrollment and VM preservation. Guest deployment,
model readiness and visual/control acceptance remain separate requirements.

`PipelineHostControllerInstaller.sourceCommit` and native receipt `sourceCommit`
are the actual host artifact source. Optional `requestedSourceCommit` plus
`hostInputSha256` bind a verified equivalent artifact to the requested Pipeline
build. Pipeline release bindings retain their requested source; native host
acceptance uses the actual artifact source. No receipt relabels the old signed
artifact as newly built.

## Retention

A successful host build records the exact source owner and device/inode identity
of its job-specific compiler and Electron output directories. Once the owner is
finished and its exact sealed release receipt and installer hashes are present,
normal artifact retention can retire these generated intermediates. Unknown,
failed, active, replaced, foreign-owner, mounted and source-registration trees
remain protected. Sealed manifests and ownership records are retained.

The immutable cache admits at most eight entries / 64 GiB. The sealed host store
admits at most eight releases / 128 GiB. Copies require independent disk headroom.
These are growth bounds, not authorization to delete an installed or uncertain
release. Until authoritative active-job, current-installation and pending-
acceptance pins authorize retirement, a full store rejects a new admission with
a concrete retention blocker. It never removes an old release merely by age.

## Required native acceptance

No existing fleet cache hit is implied by this change. Verify a real Pipeline
host build, then an unrelated guest-only requested revision with the same host
identity. Confirm unchanged signed bytes, actual built source, stapled ticket,
no second compiler/package/sign/notary execution, original-host installation and
actual screen/click/type/terminal/reconnect acceptance. Verify changed host,
dependency, toolchain, flavor, resource or signer inputs force a new build.
Observe normal retention after a finished successful job; verify generated
intermediates are retired while current/pending/uncertain sealed releases remain.
