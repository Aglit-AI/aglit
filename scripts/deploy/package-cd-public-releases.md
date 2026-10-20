# Host and Desktop continuous releases

## Native Mac Host inputs

The full customer Mac Host queue uses its own dedicated checkout, package
`packages/host-app`, platform `darwin`, and stages
`["canary", "verify-canary", "default", "verify-production"]`. Its
`nativeBuildInput` is an absolute path to an owner-held private JSON file matching
`packages/pipeline-app/scripts/package-cd-host-mac.schema.json`. It contains only
the existing Keychain notary profile name and actual path/SHA-256 pins for the
guest baseline, fleet public keys, qualified factory bundle and signed restore
helper manifests. The optional fifth input, `AGLIT_CUSTOMER_MAC_GUEST_ARCHIVE`,
pins the actual public guest ZIP matching the baseline. This lets the ordinary
signed Host include that ZIP without requiring its public URL to exist yet.

The runner waits before fetching source or installing dependencies when this
file or its genuine qualified resources are unavailable. It never creates a
factory catalog, replaces qualification receipts, selects the managed existing-VM
flavor, or substitutes environment markers for native custody. Resource names
are closed; arbitrary environment settings are rejected. Real input and sibling
resource hashes are checked again before each Host dependency/build command.
The ordinary builder still independently admits native signatures, qualification,
privacy, bundled ZIP contents, copied resources and notarization.

Only this target uses the existing frozen Host importer projection. Its own
store uses native clone import with lifecycle hooks disabled; the pinned
Electron installer is the explicit checksum-verified runtime-resource step.
The runner needs its own exact frozen `yaml` build parser. Host input settings
are passed to the Host build, preserving the other targets' environments and
normal publication/cohort checks. Changing a running runner's source or stopping
active builds is not an installation shortcut: replace its registration only
at the existing idle/native-owner boundary.

Each native platform has a dedicated checkout in the serial package queue.
`pnpm run build` packages once. `pnpm run deploy` uploads only that build to the
package's public GitHub release repository and waits for the existing independent
publication workflow. Deploy succeeds only after the workflow succeeds and GitHub
reports the exact inspected asset sizes and SHA-256 digests, including the receipt
and updater metadata. Dispatching a workflow alone is not a successful deployment.

```mermaid
sequenceDiagram
    participant Queue
    participant Package
    participant GitHub
    participant App
    Queue->>Package: build at frozen source
    Queue->>Package: deploy same artifact
    Package->>GitHub: inspect, stage private source-repo candidate, dispatch verifier
    GitHub-->>Package: successful public release with exact asset digests
    Package-->>Queue: deployed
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

Mac Host installers remain signed and notarized. The Desktop application runs
inside the VM and requires its Aglit Developer ID signature, without a notary
ticket. The public Desktop producer, independent publisher and native activation
gate use that same policy. Receipt hashes and the exact serving build identity
remain required. A supervised Desktop update promotes a ready generation through
the original running supervisor; it does not use the Host installer or restart
the VM. A whole native baseline update and a compatible code delta are separate
delivery operations.

Supervised Mac Desktop ZIP downloads reuse verified cached bytes through the
existing differential downloader. See [ZIP delta behavior and acceptance](README-public-desktop-deltas.md)
for cache, full-download fallback and platform limits. Native promotion still
requires the complete reconstructed archive and its original signature gates.

Continuous builds use `major.minor.(basePatch + ancestorCommitCount)` from their
frozen Git source. Both platforms derive the same version without editing tracked
marketing versions or allocating a clock-based build number. Native builds require full Git history. The publisher verifies the same count
through GitHub’s commit history API without changing the existing workflow; all three version components must fit 0–65535 for Windows. Manual builds
retain the committed package version. Existing releases are immutable: an exact
same-platform publication can be reused, while different bytes at the same version
are refused. A second platform may add its disjoint assets to the same version.

`release:github --mode stage` remains a manual candidate operation. Package deploy
uses `--mode deploy`, which waits up to 75 minutes for its unique candidate's
workflow, including queue time. Failure, missing digest, timeout or mismatched
publication fails the deploy command and preserves the candidate for inspection.

Public Desktop builds explicitly enable the existing minified API/runtime
preset, production UI minification and source-map suppression. These settings
also apply to ordinary package CD, independently of an operator's shell flags.
Host controller bundles already use minification without source maps. Neither
minification nor an additional obfuscator is a substitute for the independent
package privacy gate; no additional obfuscation layer is introduced here.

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

Candidates are verified private prereleases in `Aglit-AI/monorepo`, staged with the native builder's existing source-repository authority. The builder uploads a private draft, verifies its exact inventory/digests, then finalizes it as a private prerelease with `--latest=false`; this makes it readable by the workflow's existing contents-read token without exposing any bytes publicly. The unchanged publication workflow uses its existing `GITHUB_TOKEN` for source-repository reads and private candidate downloads; public release writes use its existing `RELEASE_REPO_TOKEN`. No credentials are copied or new grants required. An explicit private candidate HTTP 404 may select an older manually staged public candidate; permission errors and unknown outcomes fail closed.

The workflow independently inspects the downloaded bytes before any public write. The first platform creates a new public version draft, uploads the exact inspected inventory, verifies all asset sizes/digests including receipt and updater metadata, then publishes it. The second platform appends only its disjoint assets, with its receipt last. Exact already-published bytes can be reused; changed bytes or existing incomplete drafts are held. Private candidates, unfinished private drafts and uncertain public drafts remain for inspection on failure and are never overwritten or deleted automatically.

After independent inspection, the publisher checks the authenticated current
master again before its first public mutation. The frozen package's workspace
dependency graph and native producer inputs select relevant paths. A newer
relevant tree change holds the old candidate; repository guidance and changes
outside that package's inputs do not. Comparing the two trees also permits a
revert with no net input change. Unknown source ancestry, a changing head or a
capped GitHub comparison fails closed. GitHub's comparison supplies at most
300 changed files, so a 300-file result cannot prove freshness.

The existing package-wide workflow serialization stays in place across both
platforms and channels. Once this check admits the first write, the publisher
finishes that platform's exact asset group and receipt without interrupting it
for later source changes. An exact platform already published at that version
still uses the original immutable-byte reconciliation path; it performs no new
public mutation and does not need another freshness admission.

## Canary before stable

Each package has a separate public canary repository:
`Aglit-AI/desktop-app-release-canary` and `Aglit-AI/host-app-release-canary`.
The existing stable repositories remain unchanged. Run one `pnpm run build`,
then `pnpm run deploy:canary`, `pnpm run deploy:verify-canary`, `pnpm run deploy`,
and `pnpm run deploy:verify-production` from the same checkout. A serial queue uses
stages `["canary", "verify-canary", "default", "verify-production"]`; all four stages use the same saved build,
verifying its source/version/platform and payload hashes without rebuilding. Direct
`release:github` calls accept `--channel canary|stable`, defaulting to stable.

Canary candidates have a closed `canary-candidate-<package>-<platform>-<uuid>`
tag in the existing private candidate repository. The unchanged workflow infers
the canary destination from that prefix; an explicit conflicting channel is
rejected. The existing closed stable candidate prefix retains the stable destination;
unknown candidate tags are rejected. No workflow
input, authorization or concurrency lane is added. Public canary releases are ordinary published releases, not prereleases, so
`latest/download` works in that separate repository. Public receipt, updater and
payload bytes have identical content in both repositories; only their URLs differ.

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
