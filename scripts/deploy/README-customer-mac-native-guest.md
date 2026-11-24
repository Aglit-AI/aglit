# First Mac guest native baseline

Build on any macOS ARM64 computer with a standalone supported Node (22 or
newer), owned build inputs and the required signing tools. A physical Mac or a
VM is supported; no employee registration, hardware UUID, username or fixed Node
installation path is required. Input custody follows the current build user.
The small host controller uses
`electron-builder.customer.config.cjs`; this separate full guest uses
`electron-builder.customer-guest.config.cjs`. Later application/UI/provider
updates use the enrolled public compiled-runtime Git feed. No physical-host
developer tools, employee profiles, private identities or credentials enter this
baseline.

Freeze one clean reviewed source checkout created with the mandatory sparse
helper. Include the full required desktop/shared/workspace source, patches,
public company assets, public worker dependencies, icons and Chrome extension.
Use its own filtered frozen dependencies and generated outputs; do not copy a
live installation, share writable dependencies, run tests or launch the App.
The screen helper's obsolete Swift test target is removed; its production target
is unchanged.

Enter the actual heavy and priority-19 finite queues. Install dependencies with
scripts disabled, then run only the required native dependency preparation and
explicit shared/API/UI/Electron/MCP/native helper compilation. Keep
`SKIP_CODE_SIGNING=1` during compilation to prevent capture helper scripts from
discovering/signing with an existing key. Native signing is the release owner's
separate action. Set `AGLIT_SKIP_ELECTRON_TYPE_CHECK=1`; do not invoke the broad
desktop prebuild hook or a test/typecheck gate.

Use the exact public enrollment receipt
`6534c79f61ea7584954dbdf5a5459088230f757995e13e3bc60c67a6eb0ac340`
and its `publicKey`/`feeds.darwin` for
`AGLIT_CUSTOMER_RUNTIME_PUBLIC_ENROLLMENT`,
`AGLIT_RUNTIME_RELEASE_PUBLIC_KEY` and `AGLIT_RUNTIME_RELEASE_FEED_URL`.
Set `AGLIT_BUILD_RUNTIME_RELEASE=1` for minified compiled guest code.
Do not use `build-runtime-release.cjs`: it packages a later JS update and expects
a private runtime release signing key, which this baseline build does not need.

Copy only the actual separately signed and HTTPS-qualified portable Git closure
into `packages/desktop-app/dist-electron/runtime/git`. Run the final
`write-build-info.js` after this copy. Its actual manifest SHA is the required
`AGLIT_CUSTOMER_NATIVE_GIT_MANIFEST_SHA256`. A pending compile, port, source
review or caller-written `passed` record is insufficient.

For the release owner's real signing/package operation, remove the compilation
signing-disable flag, preserve bundled runtime tools, and use the guest builder
variant with `AGLIT_RELEASE_DIR` set to a new absolute path under this task
checkout's `release/customer-native-guest-<v4-uuid>`. It preserves exactly Git's
three already-signed executables through pinned osx-sign 1.3.3's function ignore,
checks their bytes/signatures before and after signing, and carries only the
canonical public fleet-key exclusion export. Existing Chrome hooks verify their
source/tree/count receipt. The inherited native provenance hook binds final
signed screen helper bytes before recomputing the final fingerprint and sealing
the outer App. This guest baseline is signed once; it does not submit a full-App
notarization. The separate host controller owns notarization through its existing
Keychain profile. No credentials enter this tooling's source, argv or environment.

After strict Developer ID/hardened-runtime signing and final native sealing, invoke
`package-customer-mac-native-guest.cjs` with one protected input matching
`customer-mac-native-guest.schema.json` inside the actual queues. Supply the real
reviewed immutable GitHub release URL, source commit, final App, public
enrollment and a fresh output UUID. It verifies the final native source/key/feed,
actual runtime/UI hashes, Node/Codex/SQLite/Gemini/capture/Chrome/Git closure and
fresh App namespace. It creates a new streamed-hash ZIP, runs the shared recursive privacy scanner
against its actual bytes and source binding, then derives
`customer-guest-baseline.json` from the actual final App's build-info fingerprint
and final archive bytes. Failed partials stay unqualified; no publication or VM
activation occurs here. A privacy failure retains the private ZIP but emits no
baseline descriptor. `privacy-receipt.json` binds the passing scan to that exact
archive hash and source; it grants no native or publication authority.

The existing customer guest installer verifies the exact downloaded ZIP SHA and
strict Developer ID App signature before launching its supervisor through the
original guest's launch agent. It does not require a notarization receipt or
change Gatekeeper/quarantine policy. This source boundary does not prove Apple's
actual cold-launch behavior: if the fresh VM blocks the signed guest, record that
native failure and resolve it without disabling OS verification or stripping
quarantine to force launch.

Native compilation, signing, descriptor production, distribution, fresh VM
launch/setup, imported-account inference and real browser control remain separate
acceptance gates. This tooling does not mark any of them ready from source alone.

Artifact inputs distinguish the actual signed App's `sourceCommit` from the clean
packaging checkout's `toolingSourceCommit`. Only the native packaging source, this guide and the explicitly enumerated
shared privacy/provenance tooling may differ between them. Any application, dependency, API schema
or other source change rejects reuse. The descriptor retains the App's actual
source; the private archive receipt records both revisions. This permits a
reviewed validator correction to inspect an unchanged signed App without relabeling
its compilation or signature. Strict App and complete runtime/UI checks still run
before and after ZIP creation.

The account-data guard admits only the two exact packaged copies of the six public
`tool-schemas/profile/*.yaml` files when each matches the signed App source commit.
It rejects extra entries, changed bytes and every other profile/account path.

## Current private candidate and publication hold

The original Agle builder produced a strictly signed native guest ZIP from App
source `dcbe0e8a07b86ded80411dbba4f3d7a17f1c85d7`, using reviewed packaging source
`f82f2e5dafbcccd985c7d74bb81b28d2d5c5b958`. Its actual archive is 843,143,886 bytes,
SHA-256 `6e96c1f35cf31c477e69893f3b5397c981703b37f3c43b5c06762da25f643dbd`.
The packaged Node 22.18.0 performed a successful in-memory SQLite write/read.
This proves archive/native admission, not host notarization, installation, VM
startup, account import, model execution or browser control.

On October 15 the release owner made `desktop-app-release` private and explicitly
withheld all future public publication pending new approval. Authenticated private
pulls may be used for development validation. Never embed operator GitHub credentials
in an installer, image, URL, recording or release artifact. Keep public download and
anonymous-update acceptance unproven while the repository is private.

The existing compiled runtime candidate includes the managed-device registry and
bundled team-access catalogs containing internal workspace/email metadata. Minification
is not data removal. The desktop API build explicitly copies registry resources and
bundles worker JSON closures; this is a known customer/public packaging boundary gap.
The current guest archive must also remain private and must not be treated as public
release eligible until its payload is audited and that boundary is corrected. Do not
print the metadata values in diagnostics. Public release requires both a corrected
payload and the owner's renewed explicit approval; changing repository visibility or
removing a visible file does not itself clear that gate.


## Native host compilation and remaining local capacity

The original Agle builder also compiled the separate eight-file host controller
from `f82f2e5dafbcccd985c7d74bb81b28d2d5c5b958`: 774,806 bytes of application
code, excluding Electron and Tart. This is an unsigned compilation result; no
host installer or notarization result exists yet. Host packaging still requires
the actual qualified factory VM catalog and signed bootstrap helpers.

The October 15 local cleanup removed four inactive task-owned Swift module
caches after native process/open-file checks, preserving binaries, source and
compilation receipts. The measured free-byte increase was 980,774,912 bytes.
The subsequent local sample was 57,190,219,776 bytes free, below the factory
preparer's 68,719,476,736-byte admission reserve. Do not lower that reserve or
claim the cached restore image is a finished VM. No fresh local VM was created.

Windows native qualification exposed an atomic heartbeat replacement failure
before Git packaging. The reviewed queue correction keeps Windows `owner.json`
immutable and writes continuing heartbeats to a separate `heartbeat.json`.
Admission still verifies the genuine process ancestors, source bytes, lease
ownership and protected output paths. Syntax checks passed. The actual source-bound retry on the original Windows
builder kept the ownership record unchanged while the separate heartbeat advanced,
then exited without a heartbeat error. It failed at native output admission before
Git packaging; bounded custody-stage diagnostics are now required to identify that
next failure. Windows packaging remains unverified. Native guest compilation
source stays `8818669172e4bdce4f4ec0fdc073ae675e514b5f`; build-tool corrections
must not relabel that compiled source.


The subsequent Windows failure was localized to `native-create-directory`.
Read-only inspection of the exact ancestor chain found strict ownership/write
access below `C:\`; the volume root had the standard TrustedInstaller owner and
Authenticated Users `AppendData` (create-folder) ACE. The directory guard now
admits only that exact standard volume-root case while holding the complete
non-reparse ancestor chain. Non-root ancestors and private output ACLs retain
the existing rules; no Windows permissions are changed. The corrected native C#
compiled successfully on the original builder from reviewed implementation
`9e5fbe8e1fe9634211a32adf9b487b2d77b632b4`. Actual output creation and Git HTTPS
qualification remain pending until their source-bound retry succeeds.

The native-admission driver now streams its bounded diagnostics and allows up to
900 seconds for the existing sequential checks. On timeout it terminates only
its exact owned command tree. This replaces an outer 180-second limit that could
expire before all individually bounded custody checks completed; it does not
relax an individual check or classify a timeout as acceptance.


## Host setup ownership and private-repository validation

The host installer owns the setup UI, original-host VM creation, account-import
consent, VM viewing and the initial runtime bootstrap handoff. Runtime source,
compiled release publication and subsequent guest updates stay with the runtime
release owner. Keep validation private until the user explicitly authorizes a
public release. A private-repository test must not embed or copy GitHub credentials
into the host package, VM image, artifact URL or recording.

On October 15 an actual SSH-authenticated shallow Git fetch of the private release
repository succeeded using the operator's existing key, with agent forwarding off.
It retrieved candidate commit `61685adae260b22610aceae3c7de3f1fba0f7083`, envelope
SHA-256 `c6d23efdc937e500261275e7b7e58ef8c9db9724f74b2c1ae31d794de4c421a8`,
containing 1,858 application files totaling 73,527,535 bytes. This proves private
transport, not runtime execution or the installer journey. That candidate does
not match this branch's embedded customer enrollment key or its signed guest
native baseline. No `runtime-production` branch was returned by the fresh ref
query. Obtain a matching signed release/native-bootstrap contract before wiring
activation; do not bypass signature or native compatibility checks to make the
private pull appear accepted. Master was freshly fetched at
`9926cacb2ed6a7f215031510cf6cced660c963e8` for integration review.

The latest original Windows builder retry successfully created the protected
native output directories with the volume-root correction. Its subsequent Git
producer exited unsuccessfully; there is no qualified Windows artifact. Keep
that separate from the host setup work and do not claim packaging completion.


The host-only setup recovery correction compiled natively on the local Mac under
both genuine build queues from `6b5542f2b6ed2d4dcdeeabe3a31974d9dea71a09`.
The actual host closure is eight files totaling 776,000 bytes, excluding Electron
and VM resources. A failed first state load now offers Retry setup instead of
being mislabeled as optional account-discovery failure. Account discovery no
longer keeps initial setup loading after native state is available, and a
cancelled load cannot publish its stale state into a retry. This proves focused
TSX syntax and full host compilation, not an installed UI, native cold launch,
VM creation, account import or browser acceptance.


October 19 counts-only inspection confirmed that the retained candidate above
contains a private registry inside ASAR. It remains rejected for public delivery.
Do not reuse or modify its signed App/ZIP. Build a fresh baseline from reviewed
source containing both the pre-ASAR exclusions and the desktop worker catalog
fix, then obtain a passing full recursive privacy receipt. The desktop API build
resolves the three internal JSON imports into virtual runtime-loader modules
before filesystem reads; the old filter used the stale `pipeline/data` path.
Its team catalog uses only identity-bound runtime workspace data, and rejects a
compile closure containing private workspace sources or unredirected data.


## Baseline from a normal public Desktop package

New Desktop producers retain `.deploy-state/desktop-app-<40-character-source>-package.json` for each exact source. Supply the existing original receipt filename; the legacy `desktop-app-package.json` input below remains supported for old sealed builds. The guest archive reader verifies the filename against the receipt source and never migrates or reconstructs a selector.

The archive helper also accepts `aglit-customer-mac-package-guest-archive-input-v1`
with `toolingSourceCommit`, the original absolute `.deploy-state/desktop-app-package.json`
`buildReceipt`, a fresh `outputId`, and `channel` (`canary` or `stable`). Run the same
`package-customer-mac-native-guest-archive.cjs <absolute-input.json>` entry point on
the original Mac builder under the canonical heavy and finite-work queues.

This mode consumes the genuine completed normal package and its already published
GitHub release. It reruns the normal full privacy/native inspection, matches every
saved asset hash, verifies published release metadata, and derives the existing
archive-v2 baseline from that exact signed ZIP and source/version/fingerprint.
It admits both legacy release directories and the original source-bound central
package allocation. Central outputs retain their native output admission lock
through public readback and descriptor writes, after ordinary inspection closes
its separate input scope. Unknown or changed allocations remain rejected.
It does not rebuild, copy, republish, install or relabel the guest. The descriptor
uses the canonical public Desktop release URL. This archive path has no obsolete
compiled Git feed or embedded fleet requirement; Host keeps its independent fleet
exclusions and qualified factory/restore inputs. The historical native packagers
and their admission rules are unchanged. A failed check leaves the original build
and publication records intact.

```mermaid
flowchart TD
  A[Normal signed Desktop package] --> B[Full native inspection and public GitHub release]
  B --> C[Existing archive-v2 guest baseline descriptor]
  C --> D[Normal Host build with independent factory and restore inputs]
```
