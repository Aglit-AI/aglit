# Windows guest archive-only baseline

The public Windows host is a thin controller. It downloads the separately
versioned `aglit-customer-windows-native-archive-v2` guest ZIP after establishing
the customer's original guest ownership. The archive contains software, never a
managed-device profile, account, enrollment, employee registry or private key.
This does not require rebuilding the clean Windows OS/export.

Use one clean reviewed native Windows x64 task checkout with its own frozen
dependencies and full desktop/workspace inputs. The original physical Windows
builder observation and the genuine heavy-build and finite queue
owners are required. Do not substitute another employee machine, reuse an
uncertain build, or copy an installed employee App into the release directory.

The normal public Desktop Electron graph reaches Host controller source. Include
these paths in the task checkout:

```text
--include packages/host-app/electron
--include packages/host-app/schema/customer-windows-guest-credential-policy.schema.json
--include packages/host-app/schema/host-generation.schema.json
```

Trace JSON imports alongside TypeScript across all normal Electron entries,
including `public-desktop-activation-worker.ts`; selected entry checks alone can
miss a required schema. Materializing the exact
tracked `host-generation.schema.json` restored Electron compilation for
5.0.13626 at source `285e220`; build and release acceptance remain separate.

Windows x64 producer preparation also admits the pinned Claude optional native
package before compilation. It reproduces the upstream postinstall placement
without executing lifecycle scripts or accessing the network: only the exact
known installer placeholder may be replaced, using a verified fresh file and
atomic rename. Correct existing native entries are reused; unknown bytes fail.
Root and same-version Desktop-local copies are checked again before packaging,
and the actual unpacked pair is verified after packaging. This prevents an
`--ignore-scripts` dependency refresh from shipping the 500-byte error stub.
Preserve prior failed installers and ZIPs; this correction requires a normal new
build and does not relax vendor provenance or prove installation/publication.

Before a normal public Windows Desktop build (including native package CD) or
either baseline invocation, start a fresh operator process outside active queue
wrappers and prepare its process-local environment:

First confirm that the original owned command has closed and its real leases
have settled. Do not clear hints inside an active queue wrapper, replace a live
owner, or change lease files to make a retry pass.

```powershell
$queueHints = @(
  'AGLIT_LOW_RESOURCE_ALLOW_CONCURRENT', 'AGLIT_LOW_RESOURCE_ACTIVE',
  'AGLIT_LOW_RESOURCE_LEASE_HELD', 'AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID',
  'AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH', 'AGLIT_HEAVY_DEPLOY_LOCK_ROOT',
  'AGLIT_DEPLOY_WORK_DIR', 'AGLIT_LOW_RESOURCE_LOCK_ROOT'
)
foreach ($queueHint in $queueHints) {
  $queueHintPath = 'Env:' + $queueHint
  if (Test-Path -LiteralPath $queueHintPath) {
    Remove-Item -LiteralPath $queueHintPath -ErrorAction Stop
  }
}
node -e 'if (process.argv.slice(1).some(name => process.env[name] !== undefined)) process.exit(1)' @queueHints
if ($LASTEXITCODE -ne 0) { throw 'Queue environment cleanup failed' }
$env:AGLIT_LOW_RESOURCE_SERIALIZE = '1'
```

In the measured PowerShell runtime, `SetEnvironmentVariable(name, $null,
'Process')` left the key present with length zero. Node observed a defined empty
`AGLIT_DEPLOY_WORK_DIR`, which failed native custody's exact canonical-path check.
Removing that key through `Env:` made the child observe `undefined`. Use the
provider removal above and verify every listed hint in the actual child runtime;
an empty string is not an absent key.

The package/archive command names do not automatically select the finite-work
queue. `ALLOW_CONCURRENT` overrides serialization, and stale inherited ownership
flags can skip acquiring a real lease. The existing heavy and low-resource
wrappers must acquire the canonical shared leases at Windows Normal priority; do not
set ownership flags manually, alter queue files or disturb active jobs. These
settings apply only to the new invocation, never user/machine environment state.

The Windows Desktop and Host packagers also select HighQoS for their own process.
Windows applies a separate QoS policy to hidden work even at Normal priority; the
measured metadata pass performed 20 times more operations with explicit HighQoS.
The setting is process-local and does not carry into child processes. Direct
native children receive their own tag through Node's child-spawn diagnostic;
the native helper verifies their original parent. Keep the existing worker caps,
native custody, queue ownership and machine power policy.

The ordinary Windows Host package build re-admits genuine inherited canonical
queue owners before compiling directly under them; partial or stale ownership
claims fail admission. Standalone Host builds and the existing Pipeline job path
retain their real wrapper acquisition. The compiler independently rechecks queues.

For standalone native PowerShell checks launched from PowerShell 7, invoke
`%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` with its child-only
`PSModulePath` set to `%SystemRoot%\System32\WindowsPowerShell\v1.0\Modules`.
An inherited PowerShell 7 module path can make native `Get-Acl` unavailable.
Preserve the parent environment and existing ACLs; the normal Windows build and
custody helpers already scope this native module path to their own children.

Before **all** required workspace/API/UI/Electron compilation, select the public
desktop build (`NODE_ENV=production`, `AGLIT_GITHUB_RELEASE=1`,
`AGLIT_GITHUB_RELEASE_PACKAGE=desktop-app`) so the public-safe catalog projections
are compiled. Use the normal native runtime/helper preparation and the explicit
production compilation steps; do not run tests, broad prebuild/typecheck gates,
or a managed fast-pack/controller-service revision. Bundle Node, the Windows
InputHelper, Codex and the compiled Gemini worker, and write final build-info
after native preparation. The writer binds the actual package version as well
as the compiled runtime/UI fingerprint. Its source commit must match the clean
checkout. A minified employee build is not a public-safe build.

For this explicitly user-selected unsigned release, retain
`AGLIT_GITHUB_WINDOWS_SIGNING_POLICY=unsigned-user-accepted`,
`AGLIT_FORCE_WIN_SIGN=0`, `CSC_IDENTITY_AUTO_DISCOVERY=false`,
`SKIP_CODE_SIGNING=1`, and no signing credentials or publisher pins. The unsigned
policy does not claim an Aglit signature, strip vendor signatures, or relax OS
verification. Native installer signature/policy admission remains separate.

Supply `AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS` and its actual SHA-256 in
`AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS_SHA256`. Both the normal public Windows Desktop
config and the guest config require this input. The shared resource admission reads only the
manifest-backed Pipeline registry to verify the existing public-key-only
projection; only that projection is copied into the App. Do not package the raw
registry or reintroduce removed worker registry paths.

Set `AGLIT_DEPLOY_SOURCE_COMMIT` to the reviewed checkout HEAD and
`AGLIT_RELEASE_DIR` to a **new absolute** path under
`release/customer-native-guest-<v4-uuid>`. Within the existing admitted native
queues, assemble the already compiled complete App with:

```text
pnpm --dir packages/desktop-app exec electron-builder --config electron-builder.windows-guest.config.cjs --win --x64 --dir
```

The config requires that fresh namespace, native x64 context, the explicit public
unsigned flags, and unchanged source/projection before and after native hooks.
It produces `win-unpacked`; it does not publish or qualify it.
Both public Windows configs omit the exact `resources/workspaces/.keep` mapping after
verifying that the frozen source blob is empty. That Git placeholder has no
runtime content, and the existing v2 file contract requires nonempty files. No
blanket filtering, source modification or consumer relaxation occurs.

## Baseline from the normal public Windows Desktop release

New Desktop producers retain `.deploy-state/desktop-app-<40-character-source>-package.json` for each exact source. Supply the existing original receipt filename; the legacy `desktop-app-package.json` input below remains supported for old sealed builds. The guest archive reader verifies the filename against the receipt source and never migrates or reconstructs a selector.

Prefer the existing normal Desktop release ZIP when producing a new public Host
release. Build Desktop normally from the reviewed source with the public fleet
file and its digest above in the native build environment. Use the existing
source-bound native PackageCD build input and producer, which records the
original `.deploy-state/desktop-app-package.json`. Publish that
actual Desktop release through the authorized stable or canary release flow
before deriving its Host baseline. An older Desktop package without the public
fleet resource or containing the empty workspace placeholder needs a normal
future build. Never patch, copy or repack its unpacked App to manufacture admission.

An original `unsigned-build-only` receipt requires the existing private Desktop
publication acceptance for the selected channel, as described in
[Windows local builds and explicit public acceptance](README-customer-windows-unsigned-public.md).
The baseline producer holds and rechecks that exact acceptance, original receipt
and three asset tuples through inspection and output. Only that admission supplies
the effective `unsigned-user-accepted` policy; the original receipt stays unchanged.
Legacy explicitly accepted original receipts retain their existing behavior.
Missing, changed or wrong-channel acceptance rejects; canary acceptance does not
authorize a stable baseline.

Create one protected input matching
`customer-windows-package-guest-archive-input.schema.json`:

```json
{
  "kind": "aglit-customer-windows-package-guest-archive-input-v1",
  "toolingSourceCommit": "<clean-reviewed-tooling-commit>",
  "buildReceipt": "C:\\path\\to\\original-producer\\.deploy-state\\desktop-app-package.json",
  "outputId": "<fresh-v4-uuid>",
  "channel": "canary"
}
```

Run the same archive-only command and canonical heavy/finite wrappers below
with this input after the process-local queue preparation above. There is no
caller URL, source/version override, file list or
success receipt. The producer re-admits the original native builder, clean
producer checkout, source-derived continuous version, local ZIP/NSIS/blockmap
bytes, exact unsigned policy and all immutable published asset digests in the
fixed `Aglit-AI/desktop-app-release-canary` or `Aglit-AI/desktop-app-release`
repository. It runs the ordinary public release privacy, Authenticode and
NSIS/ZIP equality checks before inspecting the existing ZIP without extraction.

The ZIP collector verifies actual ASAR package/runtime/UI bytes, Codex wrapper
and native binary, native dependency PE32+ x64 closure, source-bound Chrome
receipt and exact extension resources, public fleet projection, and any optional
portable Git manifest/resources/public CA bundles. The unchanged v2 consumer and
ZIP admission run afterward. Source and native artifact proofs are re-admitted
after observation. PE headers do not establish SQLite ABI or installation health.

Successful output is a new protected
`~/.aglit-ai/purgeable-artifacts/customer-package-windows-guest-archive-<uuid>`
folder with `inspection-receipt.json`, `customer-windows-guest-baseline.json`
and `artifact-receipt.json`. It references the original published ZIP, preserving
its actual source, version, fingerprint, SHA-256 and canonical release URL; no
App or ZIP is rebuilt or copied. The receipt records `rebuilt: false`,
`publishedByThisOperation: false` and `installationVerified: false`. Use the
descriptor as `AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST` for the normal
Windows Host build. Host installer qualification remains a separate required
native operation.

## Archive from a separately built native guest

Create one protected input matching
`customer-windows-native-guest-archive-input.schema.json`. `appPath` is that exact
source-contained `release/customer-native-guest-<uuid>/win-unpacked` directory;
`sourceCommit` records the actual compiled guest, while `toolingSourceCommit` records the clean reviewed packaging HEAD. They normally match. The producer contains one explicit compatibility admission for the measured `b89f15a38ac7f74a274902b8ca8eaccc6134f61c` guest: every intervening non-guest source change is pinned to exact old/new Git blobs, the reviewed tooling base must be an ancestor, and subsequent changes are restricted to the six exact archive-tooling/schema/documentation files. Any other change requires a normal rebuild. Build-info, Chrome receipt, consumer, fleet bytes and descriptor/privacy provenance retain the original guest source; no runtime is relabelled. Supply a
fresh output UUID, `signingPolicy: "unsigned-user-accepted"`, and the release
owner's real immutable GitHub release-asset HTTPS URL. No token/query parameter
or caller-written native/signature/qualification receipt is an input.

Invoke the archive-only producer inside the canonical wrappers, retaining the
same public/unsigned environment and process-local queue preparation above.
Run from the reviewed tooling repository root and resolve these exact source
scripts there. Native queue admission requires rooted wrapper script arguments;
relative paths are not counted as actual heavy/finite ancestors.

```powershell
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
$heavyWrapper = (Resolve-Path -LiteralPath 'scripts/deploy/with-heavy-deploy-lease.js' -ErrorAction Stop).Path
$finiteWrapper = (Resolve-Path -LiteralPath 'scripts/dev/low-resource-run.js' -ErrorAction Stop).Path
$archiveProducer = (Resolve-Path -LiteralPath 'scripts/deploy/package-customer-windows-native-guest-archive.cjs' -ErrorAction Stop).Path
$archiveInput = 'C:\path\to\absolute-protected-input.json'
& $node $heavyWrapper --label customer-windows-native-guest-archive --wait-ms 60000 -- $node $finiteWrapper -- $node $archiveProducer $archiveInput
```

For a continuous-delivery App, retain `AGLIT_PACKAGE_CD_SOURCE_COMMIT` equal to
that App's `sourceCommit`, as selected during compilation. Archive validation
derives the expected version with the same `package-release-version.cjs` helper
as the native build: the source manifest version plus the complete source-history
count for CD, or the source manifest version otherwise. It never accepts a
caller-supplied `AGLIT_PACKAGE_RELEASE_VERSION` as proof. Build-info and the actual
ASAR package must both equal that exact derived version; source, fingerprint and
file-closure checks remain unchanged.

The producer never compiles or launches the App. It verifies the original native
builder, actual queue ancestors, clean source, source-contained App, complete
case-distinct file inventory, native SID/DACL/open-handle hashes, real x64 PEs,
build-info runtime/UI bytes, packaged version, Chrome source receipt and public
fleet projection. It shares the managed full-bundle read-only native closure
check, including required Electron resources, the SQLite native addon and
cloudflared x64 PE bytes. These checks do not load SQLite or prove its runtime
ABI; the native release owner must still verify an in-memory database operation.
Gemini is the compiled customer worker; the generic package
intentionally excludes the standalone Gemini CLI. Any optional portable Git
payload must match its actual manifest; v2 still has `fastGitUpdates: false` and
does not manufacture a Git feed. The exact tracked host consumer contract admits
the descriptor and the existing ZIP validator checks its file closure.

ZIP creation streams the admitted files with root `Aglit AI.exe`, without a
parent directory. The native source streams cannot be written while copied.
No symlink/reparse/hardlink, secret/profile path, case collision, zero-length
file, unknown file or partial closure is admitted. Per-file/ZIP production is
conservatively limited to 2 GiB minus one byte, below the public scanner and
classic ZIP limits. The existing consumer's larger limit is not lowered.

The existing recursive native privacy scanner runs against the actual ZIP using
isolated native Python. The source/App tree, fingerprint, queues, native builder
and ZIP identity/hash are re-admitted afterward. Successful output is a new
protected folder below `~/.aglit-ai/purgeable-artifacts/` containing the ZIP,
`privacy-receipt.json`, `customer-windows-guest-baseline.json` and
`artifact-receipt.json`. Native custody hashes large files as streams; compiler
and small-byte input limits remain unchanged. A failed scan retains the private
partial and a bounded rejection category, with no baseline descriptor.

These receipts explicitly say `published: false`, `installationVerified: false`
and `configurationVerified: false`. They do not prove guest startup, first run,
reopen, sign-in, model execution, browser/video/input, hardware integration or
public download. The release owner must upload and prove the exact anonymous
HTTPS ZIP before public host publication, run fresh guest/installer acceptance,
and then build the separate host using the actual produced descriptor:

```text
node scripts/deploy/build-github-package.cjs host-app win --windows-signing-policy unsigned-user-accepted
```

That host build requires `AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST` pointing
to the produced descriptor and the actual public fleet input. Preserve failed
partials and existing native jobs; source review or an archive receipt cannot
settle an uncertain job or authorize its replay.

Windows SSH admin tokens can default a new file's owner to Administrators even
inside a protected user-owned directory. Create input JSON with
`custody.writePrivateWindowsFile(path, bytes)` in a directory made by the existing
private directory creator. The closed native writer sets the exact current SID
owner and SID/SYSTEM-only protected DACL atomically with `CREATE_NEW`, holds the
original parent chain through write/fsync/close, and proves the actual bytes.
JSON receipts use that writer; ZIP streaming uses the same exclusive native
output stream. Unknown existing paths are refused and failed private files are
retained. No post-write ACL repair or Administrators-owner exception is used.

The original-builder observation launches the exact vendor-signed Tailscale
status command with an owned process, a 10-second query deadline, stdout capped
at 64 KiB and stderr at 4 KiB. It requires real exit zero, EOF on both pipes,
empty stderr and the same PID/birth before accepting the existing exact DNS
check. Timeout cleanup targets only that retained read-only child (up to five
seconds to observe closure); it never signals a daemon, VM or product task.
The qualification worker keeps its separate scrubbed Git environment.

The Windows baseline preserves exact authored compiled profile service/schema
leaves; those names describe product code, never a user profile directory. Every
other `profile`/`profiles` tree remains rejected. The selected Qwen 0.22.0 and
onnxruntime-node 1.14.0 source leaves remain intact under a finite public vendor
path list, consistent with normal Electron packaging. This does not claim those
sources are unused. The ffmpeg package's explicit `types/index.test-d.ts` fixture
is excluded before ASAR creation; its native runtime, JavaScript main and declared
type entry remain unchanged.

The 28 exact CPython 3.12.8 / pip 24.3.1 package/typing markers and node-addon-api
empty translation unit are retained with zero bytes and the SHA-256 of empty
content. Unknown empty files remain rejected. A separate read-only custody
operation holds their actual files and preserves the existing native SID, ACL,
no-link, identity and hash checks. Normal byte readers, artifact files and private
JSON receipts remain nonempty. The shared descriptor contract, both closed JSON
schemas and native guest extraction use the same finite marker list. The pip
24.3.1 public certifi CA bundle is separately pinned to its exact nonzero size and
SHA-256, verified against the public upstream file; all other PEM/private-key
paths stay rejected. Recursive byte privacy scanning remains mandatory.

These are ordinary source changes, including the shared host consumer. Rebuild
the guest normally from the final reviewed source; do not widen the measured
historical archive-tooling compatibility to relabel an older executable.


A completed native App may use newer reviewed postprocessing tools without
relabeling its runtime source. The original guest commit must be an actual
ancestor of the tooling commit under raw Git history (replace objects disabled,
grafts refused). The complete rename-disabled Git diff may contain only the
explicit `postprocessingToolingPaths` list in the archive producer: its README,
the archive producer and native privacy wrapper, the release scanner, the closed
ASAR inspector and README, the public-package privacy README, and the named
Electron/Anthropic vendor provenance helper/data files. The Windows Electron
byte-reproduction additions are exactly `public-electron-windows-provenance.cjs`,
`public-electron-windows-provenance.json`, `public_electron_windows_sources.py`
and `README-windows-electron-provenance.md`, all under `scripts/deploy/`. They
provide build-only read-only provenance; they do not change the guest, execute its
EXE, or make a privacy receipt sufficient by itself. No directory wildcard or
caller-supplied list is accepted. Changed paths must remain regular Git blobs.
All runtime, renderer, native source, shared consumer, fleet, dependency, build
fingerprint and packaging configuration inputs remain identical; otherwise build
the guest normally. The existing actual build-info, UI/runtime hashes, extension,
fleet, native closure and final-tree checks still run against the original source.
The descriptor and privacy receipt retain that guest source; the artifact receipt
separately records the frozen tooling commit. Historical b89 admission is unchanged.

The privacy wrapper binds path/handle dev, inode, size, mtime, links and birth
identity while separately requiring each complete path and handle projection
(including ctime, mode and attributes) to stay stable. Windows Python projects
ctime/mode differently through those APIs; it must not compare them across APIs.
Single-link, reparse, regular-file and byte-budget checks remain enforced.

Windows Codex alias findings additionally use the fixed
`public_codex_windows_provenance.py` and
`public-codex-windows-provenance.json` helpers. The scanner binds the actual
release-source lock's wrapper, optional alias, platform package and SRI, then
compares the entire held member's size and SHA-256 against one of the seventeen
reviewed public upstream files. Only that exact proven member is public; changed
bytes, other paths and private-state filenames retain their normal rejection.
These two literal helper paths are admitted as postprocessing tooling only.
