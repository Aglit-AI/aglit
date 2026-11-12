# Native iOS compiler reuse

The direct iOS release CLI formerly put DerivedData inside each exclusively
reserved release output directory and cleaned before ordinary builds. A new
release UUID therefore selected another compiler pool. Signed archives and IPA
outputs still need exclusive immutable directories; compiler intermediates do not.

Local archive, unsigned device compilation and staging snapshots use one original-user
`~/.aglit-ai/pipelines/cache/ios-native-compiler/<toolchain>` pool. A new source
snapshot or release UUID selects the same pool for the same toolchain. The fingerprint
retains the unsigned compiler's original Xcode version, iPhoneOS SDK build and
host architecture inputs, so source revisions do not create additional cache identities. Ordinary direct builds preserve intermediates. `--clean` explicitly cleans
that selected path under its compiler lock; `--skip-clean` remains accepted.
Archive destinations and signing/publication checks remain unchanged.

The two producers acquire the same exclusive shared compiler lock before
their compiler work. New toolchains cannot create a third pool beside two
retained toolchains across all source roots; unknown entries are protected, never deleted or adopted. Every cache parent is checked for original ownership and symlink substitution.
The retained toolchains share a 12 GiB allocated disk-space budget. Before and
after compiler work, the original lock owner measures the full toolchain trees.
When they exceed the budget, it removes only known regenerable Xcode directories
after checking ownership and proving the toolchain is idle. The selected Xcode
compilation cache is the last candidate. If open files or unclassified data
prevent trimming, the build logs the deferred cleanup. Existing Pipeline disk
guards still cover space needed during compilation.

Successful completion closes only the original lock and owner inode/bytes. After
a compiler failure, the lock owner waits up to 30 seconds for processes and open
files to clear. The compiler and its build services run as the build account, so
the check runs as that account and requires an owner-only cache without ACLs.
It verifies that the open-file inventory can see a directory descriptor opened
by the lock owner. Missing inventory, a changed owner, or a remaining process or
open file preserves the lock and cache. A retry archives a closed owner's lock
only after rechecking its original bytes and proving the cache is idle.

Existing source-local `ios/build/local-compiler` pools are not automatically moved or deleted. Frozen build snapshots keep their original helper until their normal source update; updating the operator alone does not rewrite those inputs. A retained legacy source-local compiler lock blocks new shared-cache admission; the migration never evades or clears that owner. Retire old pools only after native closure and current release-input checks.

Legacy release directories and their unknown `reserved` markers are not adopted
or purged here. Live adoption and actual same-source reuse remain separate
acceptance gates. Read-only native path qualification is not proof of a compiler
hit, signed release or recovered disk bytes.

## Required native components

Before reserving compiler storage, both producers read the selected Xcode and
device SDK. When asset compilation is needed, they also read CoreSimulator's
runtime inventory. At least one available iOS
runtime must have an existing canonical bundle and runtime root. Its version,
build and paths, plus a matching image UUID when available, are recorded in a private
`required-components.json` beside unsigned output or in signed-build logs. These
observations stay outside the compiler fingerprint, so adding a runtime does not
discard warm compiler storage. There is no SDK/runtime version-equality rule,
automatic installation, latest-version selection or runtime cleanup. A bundled
runtime need not have a separately registered disk image to qualify.

A compiled-resource receipt is revalidated against the exact source checkout and
cache before reservation. That device build records the receipt instead of a
runtime inventory, because it copies the already compiled image and launch
resources. An absent receipt retains runtime admission; a changed receipt fails
before creating compiler storage. This does not skip final archived-resource
verification.

The runtime check is necessary for asset compilation, not proof it succeeded.
An actual device-product build failed in `actool` when CoreSimulator reported no
available runtimes. Physical-phone QA and an idle Simulator app do not make its
required runtime disposable: preserve runtimes needed by current or pending
native builds until their original owners qualify retirement. This helper grants
no deletion authority.

## Compiled resources and device-product archives

The normal `pnpm --filter @aglit-ai/mobile-app deploy:ios` command automatically
uses the existing compiled-resource manifest when it is present. The same helper
checks the frozen asset input closure, producer provenance and every cached
resource hash. A missing cache keeps ordinary compilation behavior; an invalid
or mismatching cache fails before compilation instead of silently using old
resources.

Xcode archive actions require a scheme, whose destination discovery requires an
installed iOS platform runtime even with the device SDK present. The cached path
instead builds the Pods and app targets directly against that SDK, using the same
locked compiler lane. Both native producers share device-product archive assembly,
which validates the actual app metadata and Mach-O device platform before copying
the products and symbols. The ordinary release then applies its existing exact
App Store profiles and source entitlements, verifies signatures, and exports the IPA.

The compiler lock covers preparation, the device-project archive and restoration.
Only the three resource-generated native project/plist files are temporarily
changed. After the archive, its actual image and launch resources must match the
admitted hashes, and `compiled-resources.json` records that receipt beside the
archive. The original native inputs are restored only when their prepared bytes
are unchanged; unexpected edits remain preserved. An interrupted or partial
preparation stays available for inspection. Native application code, archive
signing, artifact scanning, unused build checks, TestFlight and App Review still
use the ordinary release commands. This path installs or boots no runtime.

```mermaid
flowchart LR
  Command[Normal mobile release command] --> Cache[Validate existing compiled image and launch resources]
  Cache --> Lock[Existing compiler lock]
  Lock --> Build[Build and sign device archive]
  Build --> Check[Verify archived resource hashes and restore generated inputs]
  Check --> Store[Existing scan, upload and review commands]
```

## Unsigned recipe identity

The unsigned compiler applies the recipe marketing version and native build to the app Info.plist and Xcode build settings after source admission. Literal native metadata can lag app.json; it must not silently produce another build number. The compiler records original/prepared Info.plist hashes in provenance and restores only its own unchanged temporary metadata. Unknown edits remain protected. Source-local compiler reservations and failed native owners are unchanged by identity preparation.

## Batch JavaScript file maps

CI archives use Metro's Node crawler so regenerated shared workspace interfaces do not depend on a resident Watchman file map. Interactive development preserves Expo's default. AGLIT_METRO_USE_WATCHMAN=1 explicitly selects Watchman; the existing value 0 selects Node. This changes no running Watchman service and clears no compiler, package or history cache.
