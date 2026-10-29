# Mobile frozen dependency scope

The mobile package owns four importers: mobile-app, public-api-client, crypto and
types. Its registered Darwin PackageCD build now uses their original frozen workspace policies and
lockfile with pnpm's isolated linker. The root manifest also describes Desktop's
runtime; installing it to obtain shared generator tools materializes unrelated
Desktop dependencies. Shared schema generators therefore resolve their declared
tools from types. The types importer explicitly pins the existing yaml 2.9.1.
Mobile explicitly owns the existing adm-zip 0.6.1 used by its required IPA/AAB
credential scan; it no longer obtains that release tool from Desktop's root.

`mobile-dependency-scope.cjs` is called inside the normal heavy build wrapper.
Before a package-manager invocation, the native observer joins the actual mobile
build ancestry to its original heavy occurrence, frozen source bytes/HEAD and
configured PackageCD target or reusable target/ABI receipt. Complete native
process/open/mapped/cwd observations must admit the original module roots.
Unknown ownership, metadata, isolated-install protocols or readers preserve the
existing graph. No force, graph deletion or manual pnpm metadata edits exist.

The first known hoisted installation retains its three whole original pnpm
manifests in a private metadata-only predecessor namespace. Only supported pnpm
performs the layout transition. A successful isolated installation receives the
new `aglit-mobile-frozen-importers-v1` protocol and full manifest fingerprints;
old generic hoisted reuse receipts do not admit it. The actual store path must
remain unchanged. This does not migrate stores or create another source or
dependency graph. Interrupted or unqualified transitions require original-owner
diagnosis, rather than an automatic replacement graph.

Native admission failures expose only a closed diagnostic schema of fixed
source-owned phase and refusal-code enums. The Node caller accepts only that
allowlist; unknown stderr remains a generic refusal. Exception text, argv,
environment, input payloads and file contents are never diagnostic fields.
Diagnostics do not bypass or weaken any admission predicate.

The heavy wrapper's owner.json is ordinary owned control data, written with its
supported 0644 mode; it is not private custody evidence. A dedicated read-only
reader admits only exact 0600 or 0644 regular, singly linked, unflagged original
UID controls in the canonical heavy namespace. Held source-root and parent
descriptors bind native device/volume, original directory birth/invariants and
access metadata across reads. Each atomic file observation binds its complete
native stamp/birth/metadata and bytes. Only heartbeat changes are omitted from
the final owner comparison; native process occurrence remains exact. Private
0600 evidence readers and the native core's global context stay unchanged.

pnpm 12.6 writes `pendingBuilds` for dependency scripts deliberately deferred by
the normal `--ignore-scripts` producer, including after a successful install.
Those entries are admitted only as bounded, unique dependency subjects in the
held installed lockfile: exact snapshots or registry versions in `packages`
without the peer suffix, matching pnpm's retained-debt lookup. Unknown subjects
and workspace lifecycle entries remain protected. The original manifest remains preserved; this does not
run deferred scripts or qualify any native dependency as built.
The upstream behavior is defined in [pnpm 12.6 lifecycle handling](https://github.com/pnpm/pnpm/blob/v12.6.0/pnpm/crates/package-manager/src/install/modules_state/merge_metadata.rs#L203-L214).

Hoisted location metadata omits empty scope containers and some direct workspace
links. An additional scope must be an actually empty, owned, real directory.
An additional workspace link must resolve by its exact relative link to a
declared original source package with a matching manifest name. All workspace
manifests join the native observer's original HEAD verification. Entry native
identities, link text and directory membership are checked again before pnpm.
Unknown nonempty scopes and scoped hidden payloads still block the transition.
In particular, pnpm's `.ignored_*` backups can contain previous or foreign
payloads; a whole-scope purge would remove them. They require their own original
data-preserving custody resolution before this installer may proceed.

Ordinary development and other platform installers retain their existing entry
until their own native ownership is qualified; an environment value alone does
not admit this PackageCD transition.

Source syntax and frozen importer checks do not establish native acceptance.
The original installed normal pipeline must still prove isolated dependency
resolution, shared interface generation, Metro/CocoaPods and an actual native
build. Preserve native review evidence and store submission gates. Package
counts and allocated graph sizes do not establish exclusive APFS growth or
reclaimed bytes. The wider native CAS idle-prune and signed archive retention
work remain separate.

Reader bootstrap profile 20 binds 228 exact original files and the same four
absent historical helper paths. It preserves all 19 prior profiles and other
reader families. This is source admission only; it does not hot-adopt retained
native outputs, migrate a legacy graph or establish native acceptance.
