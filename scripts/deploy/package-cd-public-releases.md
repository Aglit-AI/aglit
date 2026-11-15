# Host and Desktop continuous releases

## Native Mac Host inputs

The full customer Mac Host queue uses its own dedicated checkout, package
`packages/host-app`, platform `darwin`, and stages
`["canary", "verify-canary", "default", "verify-production"]`. Its
`nativeBuildInput` is an absolute path to an owner-held private JSON file. The Host package owns admission through `packages/host-app/scripts/cd-native-inputs.cjs`: the original schema preserves qualified factory inputs; `cd-native-inputs-v2.schema.json` selects a fresh official vendor image with local native bootstrap. Both bind the existing Keychain notary profile, actual baseline/fleet/restore resources and the correct source-specific signed resource. The optional `AGLIT_CUSTOMER_MAC_GUEST_ARCHIVE` pins the public Guest ZIP matching that baseline, so the signed Host can include it before its public URL exists.

The generic controller supplies only the descriptor path and private state directory. The package checks all real input and sibling resource hashes before dependency and build commands. Missing or changed resources fail closed; no factory receipt, existing employee VM or environment marker substitutes for native admission. The builder still independently checks signatures, privacy, copied resources, bundled ZIP contents and notarization.

Only this target uses the existing frozen Host importer projection. Its own
store uses native clone import with lifecycle hooks disabled; the pinned
Electron installer is the explicit checksum-verified runtime-resource step.
The runner needs its own exact frozen `yaml` build parser. Host input settings
are passed to the Host build, preserving the other targets' environments and
normal publication/cohort checks. Changing a running runner's source or stopping
active builds is not an installation shortcut: replace its registration only
at the existing idle/native-owner boundary.

Each native platform has its dedicated original checkout. `pnpm run build` packages once. `pnpm run deploy` sends that exact local native output through the Pipeline's inspector and direct GitHub writer. Success requires complete public asset, receipt, updater and OS-pointer readback; an upload command alone is not release proof.

```mermaid
sequenceDiagram
    participant Queue as Pipeline
    participant Package as Native package
    participant Owner as Publication owner
    participant GitHub
    participant App
    Queue->>Package: build at frozen source
    Queue->>Package: inspect same local artifact
    Package->>Owner: claim package/channel after inspection
    Owner->>GitHub: upload admitted five assets and OS pointer
    GitHub-->>Owner: exact public download/hash readback
    Owner-->>Queue: verified native closure and release
    loop Every five minutes
        App->>GitHub: check public release
        GitHub-->>App: receipt and updater assets
    end
```

The pipeline publishes releases; installed applications own fetching and applying
updates through their existing native updater. The queue publishes canary first,
then requires actual update adoption and native tool checks on every configured
Squad member for that platform before publishing the same built bytes to stable.
Production verification then checks the Demo cohort. The checks do not install
or restart applications or dispatch the retired rollout controller.

Supervised Desktop downloads live under the shared Aglit profile's
`deploy/managed-updates` directory, matching the stable supervisor's activation
boundary. A generation's separate Chromium profile is never the update root;
that profile can change across promotions.

Windows Desktop and Host package builds default to `unsigned-user-accepted`.
No Windows signing identity is assumed. Explicit native input policies remain
binding, including `signed` and `unsigned-build-only`; the latter still requires
its existing publication acceptance. Saved receipts retain the actual policy,
and the publisher inspects the selected bytes using that policy.

Public Mac Desktop and Host installers are signed and notarized. Desktop builds
notarize the app before archiving, then notarize and validate the signed DMG
before sealing the build receipt.

On a device-owned Desktop Pipeline runner, configure
`~/.aglit-ai/pipelines/operator-credentials/desktop-notarization.env` once as
an owner-only file. Set `APPLE_NOTARY_KEY_ID`, `APPLE_NOTARY_ISSUER_ID`, and
`APPLE_NOTARY_KEY_PATH` to the existing authorized Apple team API credential.
The path is absolute and identifies its original owner-only `AuthKey_<id>.p8`
under the same operator-credentials directory. Keep the key in its private
location outside the source checkout. The Pipeline reads these fields at the
build boundary and uses the same credential for app and DMG notarization.

The legacy Package CD Mac Desktop target may set `macNotaryProfile` to an existing Keychain profile
name. This closed, Mac-only setting overrides `APPLE_NOTARY_PROFILE` for that
target's package children and participates in the frozen command signature. It
does not import credentials, change the code signer, alter sibling targets or
restart the launcher. Install a controller supporting the setting before adding
it to the private target configuration, and preserve existing failed-command
receipts when moving a new source to the current account's profile. Changing the
profile never resumes a retained command under a different signature.
Internal Desktop installs on registry-resolved managed VMs use the signed-VM
admission by default, without requiring a notary ticket or Gatekeeper assessment.
That exception retains the Aglit Developer ID team, hardened runtime, exact
archive/source and native helper checks; it never changes macOS security settings.
The public shared-archive validator remains strict by default. Receipt hashes and the exact serving build identity
remain required. A supervised Desktop update promotes a ready generation through
the original running supervisor; it does not use the Host installer or restart
the VM. A whole native baseline update and a compatible code delta are separate
delivery operations.

Guest Desktop updates use the shared CLI npm downloader for one verified ZIP
acquisition path. Native qualification, npm package integrity, runtime part hashes
and complete archive hashes are required before supervisor activation. There is
no GitHub delta, cached-ZIP fallback or separate platform download algorithm.

Continuous builds use `major.minor.(basePatch + ancestorCommitCount)` from their
frozen Git source. Both platforms derive the same version without editing tracked
marketing versions or allocating a clock-based build number. Native builds require full Git history. The publisher verifies the same count
through GitHub’s commit history API; all three version components must fit 0–65535 for Windows. Manual builds
retain the committed package version. Existing releases are immutable: an exact
same-platform publication can be reused, while different bytes at the same version
are refused. A second platform may add its disjoint assets to the same version.

`release:github --mode deploy` requires the existing native output directory, source and version. It performs no build and dispatches no workflow. Failure, timeout, missing digest or mismatched readback fails publication and preserves its native output and central ownership for inspection. `--mode verify` inspects an explicit local output without publishing.

Public Desktop builds explicitly enable the existing minified API/runtime
preset, production UI minification and source-map suppression. These settings
also apply to ordinary package CD, independently of an operator's shell flags.
Host controller bundles already use minification without source maps. npm CLI
publication minifies and obfuscates its first-party CommonJS after independently
scanning the original package, then scans the exact final tarball. It emits
no source maps and preserves the updater's public npm publisher check.

Retained Desktop builds also materialize the shared Host viewer policy source
and Windows guest credential schema imported by Host Electron code. These two
fixed committed files are required before source preparation; missing files hold
the new build without modifying the retained failed checkout.

Mac Host dependency preparation also works with a source-only selected
controller. After genuine native build-input admission, its existing owned queue
first prepares the official `@pnpm/exe.darwin-arm64@12.6.0` resource into that
target's private tools directory. Committed archive size, SHA-256 and registry
SHA-512 integrity, exact native executable bytes/hash, source package-manager pin
and `--version` must all agree. Downloads, bounded fixed-member extraction and
version execution stay inside the normal native capacity/child-custody wrapper.
Partial or unknown resources remain preserved and fail closed. The target
prepends only its admitted private binary directory to its own environment and
rechecks the resource before later package commands. Global Corepack defaults,
other target environments and shared dependency roots are unchanged.

The queue then provisions only
the committed `yaml@2.8.4` parser project in private
`state/host-mac-tools/<source-path-hash>/yaml-<input-hash>` state. Its frozen lock
pins the registry integrity and package-manager version. The original source
package/lock bytes must match Git, and their YAML pin and integrity must match
that parser. A changed parser pin needs a reviewed bootstrap-resource update.
An unknown or changed private project is preserved and rejected.

```mermaid
sequenceDiagram
    participant Queue
    participant State as Private parser project
    participant Planner as Existing Host planner
    Queue->>State: Frozen parser-only install through normal capacity/heavy queue
    State-->>Queue: Exact parser and unchanged source/input readback
    Queue->>Planner: Derive Host graph with this admitted parser
    Planner-->>Queue: Frozen Host-only install project
```

Parser installation uses the native pinned pnpm, isolated config/cache/store,
clone imports and disabled package hooks. It receives no customer/signing or
registry credentials. The same queued capacity watcher and native heavy wrapper
own this command and the later Host install. No operator-selected dependency
path, another checkout's `node_modules`, factory qualification, signing, artifact
privacy check or publication gate is substituted by this parser bootstrap.

The original `199fa26d` Host failure stopped before packaging because Corepack's
global version differed from the frozen package-manager pin. A separate
historical pre-package proof can admit a newer ordinary source only on the
original Mac, under the actual native package lane and exact naturally closed
workflow. It binds the frozen preparer recipe, original state/selector hashes,
worker absence and bounded native build-output/operation absence. The old state,
including its false command-closure flag, stays byte-identical in the archive;
the new admission has its own `aglit-closed-host-prepackage-successor-v1` kind.
It never retries or publishes that older source. Ordinary predecessor lookup
uses bounded keyset pages down to the exact failure time, retaining every
intervening closed metadata-only predicate and holding on uncertain native work.

The native Pipeline builds and inspects the local release bytes, then uploads them directly to the selected public GitHub repository. GitHub is artifact storage; this path has no Actions workflow or private-candidate upload/download round trip. The native runner uses its existing GitHub credential and independently requires push permission on the public destination. No credential is copied from Actions.

Inspection runs before acquiring the central publication owner, so native builds and inspection stay parallel. The existing authenticated Pipeline endpoint atomically excludes public writes for the same package and channel across both platforms. Its private nonce binds the native operation and inspected receipt; expired or uncertain owners stay held and are never reassigned just because time elapsed. An async native owner keeps heartbeats running while the fixed writer uploads. It authorizes immediately before the first mutation and settles only after positive writer/descendant closure and verified public readback.

The Windows owner admits its selected original runner configuration through native protected-file custody: the file is private even when its existing parent has broader access. It rechecks the same file bytes and identity before and after each central request. Credentials, publication authority, inputs and artifact records retain their private-parent admission; this distinction changes no ACL, path, token or publication permission.

Windows child records use the same CIM creation-time observation as publication ancestry checks. Native `Process.StartTime` has finer precision and can differ for the same process. Record the child's CIM birth only after checking its exact parent PID and Node executable; keep exact birth comparison, SID, ancestry and native job closure checks. Existing authority and child records are never rewritten to normalize a failed attempt.

The first platform creates a public version draft, uploads the exact five-asset inventory, verifies it, then publishes it. The second appends only its disjoint platform assets, with its receipt last. Both paths update only that OS's monotonic update pointer and download/hash every public platform asset and pointer. Exact immutable bytes can be reconciled; changed bytes, incomplete drafts and uncertain writes remain held rather than being overwritten or replayed.

Before reserving a publication stage, a new platform publication must pass the
same latest relevant source check. This prevents an already superseded build
from consuming a pending-stage slot. An existing exact version/platform receipt
skips only this early check, preserving immutable reconciliation; its presence
does not replace the native writer's fresh lookup and complete receipt, asset
and publication checks. Read-only verification remains unchanged.

After native inspection, the publisher checks authenticated master again before its first public mutation. The frozen package dependency graph and native inputs select relevant paths. A newer relevant tree change holds the old output; repository guidance, unrelated changes and a revert with no net input change do not. Unknown ancestry, a changing head or a capped comparison fails closed. The writer rechecks before uploading the selecting platform receipt, exposing a draft, and advancing its OS pointer. A newer relevant change during upload leaves the partial publication held for inspection and never advances its pointer; exact existing monotonic pointers can be reconciled. Required native cohort verification still separates canary from stable.

## Canary before stable

Each package has a separate public canary repository:
`Aglit-AI/desktop-app-release-canary` and `Aglit-AI/host-app-release-canary`.
The existing stable repositories remain unchanged. Run one `pnpm run build`,
then `pnpm run deploy:canary`, `pnpm run deploy:verify-canary`, `pnpm run deploy`,
and `pnpm run deploy:verify-production` from the same checkout. A serial queue uses
stages `["canary", "verify-canary", "default", "verify-production"]`; all four stages use the same saved build,
verifying its source/version/platform and payload hashes without rebuilding. Direct
`release:github` calls accept `--channel canary|stable`, defaulting to stable.

Canary and stable use the same inspected asset bytes in separate public repositories. Public canary releases are ordinary published releases, so `latest/download` works there. Their updater metadata and platform receipts are identical; only the repository URLs differ. The normal Pipeline canary, cohort verification, stable and production verification stages remain in order.

Agle squad client processes select their package's exact canary repository with
`AGLIT_PUBLIC_RELEASE_URL=https://github.com/Aglit-AI/<package>-release-canary`.
Only that exact URL or the package's stable URL is accepted, and an absent value
selects stable. Invalid values fail the update check rather than fall back to
another channel. Clients keep their existing five-minute checks and update
application safeguards. This source change does not configure clients, activate the native queue or publish
any release. Once channels and required stages are configured, the queue advances
automatically after their checks pass, unless progression is explicitly disabled.

## Required native cohort verification

The verification aliases validate the same saved source/version/platform/policy
and payload hashes before invoking the real package cohort collector with that
absolute build receipt. They do not build or publish. Canary verification must
succeed before stable publication; production verification confirms the same
release reached demo devices and their actual tools run successfully. A failed
required command stops the remaining stages. After inspection, a retry resumes
that failed stage on the same artifact without rebuilding or replaying completed
publications.

Desktop and Host opt into automatic retry only for `deploy:verify-canary` and
`deploy:verify-production`. A positively closed failed command may retry after
at least one minute, doubling to a one-hour cap and respecting the runner interval.
The controller retains the same source, saved artifact and completed stages, and
rechecks the current gate and native closure before the retry. This can recover a
transient offline failure before a native verification intent was created, or
re-observe a completed proof. An interrupted tool/provider intent remains held;
retry never resets it or repeats an uncertain mutation. Build and publication
commands are not opted in. These manifest entries apply to both Mac and Windows
verification; they neither enable gates nor authorize a Mac release. Existing
source-successor policy remains separate from retrying the original artifact.

Every device matching the built OS is required: canary Mac is Agle, Mike and Miki;
canary Windows is Eglit; production Mac is Milly and Brian; production Windows is
Iris. Unknown/offline members, missing native provenance, incomplete update
identity or missing genuine tool execution proof fail the stage. Public receipt
metadata, healthy HTTP or a successful source check alone cannot satisfy it.
Mac acceptance requires native browser fill/click with changed-page proof and
an original screenshot, a real downloaded file with verified bytes, file
write/edit/readback with a backend inspection receipt, terminal output/exit proof
and confirmed owned-resource cleanup. Its versioned suite rejects earlier
inventory/terminal-only receipts while preserving unresolved attempts. Windows
retains its separately qualified native computer/terminal contract. The
collector's private per-channel result lives outside the immutable build
receipt in `.deploy-state/<package>-<channel>-verification.json`.

This first command contract covers native Desktop/Host packages. Unsupported
current-native Windows transport or Host runtime provenance explicitly fails,
rather than claiming green verification. Service rollout identity must remain
separate from native client identity when service packages gain their own
verification commands; a backend source is not a client's source. No service
framework, old deployment dispatch or always-successful placeholder is introduced.

The Windows publication job retains its existing output limit and natural
closure proof. After a failed child closes, it forwards only one bounded
`native-publication-*` or `package-publication-*` diagnostic category, or exact
`release-source-superseded`. Duplicate, unknown, invalid UTF-8 or oversized
diagnostics remain unclassified; raw child output is discarded. This reports
the observed failure without granting publication or closure authority, and
cannot recover diagnostics discarded by an earlier wrapper.


Mac and Windows packages may explicitly commit
`.aglit/mac-publication-source-policy.json` or
`.aglit/windows-publication-source-policy.json`, respectively,
with the closed version1 contract `{ "version": 1, "policy": "finish-admitted" }`. Only a new native build admitted at the then-current integrated
source receives an immutable source admission. Its selected native build receipt,
original run and attempt, committed policy, stage input and publication owner
must continue to agree. New relevant descendants queue behind that run; an
explicitly disabled progression remains paused. After the run closes, ordinary
source observation selects the newest successor. No earlier build is qualified
retroactively. Without the opt-in and its complete native proof, the existing
latest-relevant publication rule still applies.

The source policy changes only relevant-descendant supersession. All publication
freshness checkpoints still verify ancestry, complete bounded source inventory,
a stable integrated head and unchanged native custody. Signing, inspection,
stage gates, central publication ownership and monotonic updater pointers retain
their existing guards. Desktop and Host opt in separately on each native platform.
The shared YAML is unchanged; old consumers ignore the platform policy file.
Windows creates admissions under a protected native directory and binds the
actual Windows build capsule, run, attempt and selected receipt. Its existing
serial runner and publication owner remain authoritative. Old Windows builds
without that admission retain the latest-relevant rule. Verify the compatible
native consumer and backend report parser before enabling a new qualified build
or emitting its optional queued-source report.

### Recover a completed admitted Mac build with reviewed publication tooling

After a publication-only tooling failure, the native Mac package does not need
to be rebuilt. Run the reviewed publisher with --build-source-root pointing at
the original immutable build checkout, plus its unchanged --source, --version
and --release-dir. The publisher requires that build's committed
finish-admitted policy, selected receipt, original operation and successful
native build attempt. Native inspection, signatures, source provenance,
publication authority and channel verification still apply. This option does
not qualify legacy, incomplete, edited or newly relabeled packages.

Publication timing logs use the current staging directory under Pipelines.
Their exact capsule, source tooling root, live owner PID and directory identity
must match before telemetry can be appended; a closed or foreign stage is refused.
