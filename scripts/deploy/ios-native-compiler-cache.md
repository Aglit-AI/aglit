# Native iOS compiler reuse

The direct iOS release CLI formerly put DerivedData inside each exclusively
reserved release output directory and cleaned before ordinary builds. A new
release UUID therefore selected another compiler pool. Signed archives and IPA
outputs still need exclusive immutable directories; compiler intermediates do not.

Both local archive and unsigned device compilation now use the existing
`packages/mobile-app/ios/build/local-compiler/<toolchain>` lane. The fingerprint
retains the unsigned compiler's original Xcode version, iPhoneOS SDK build and
host architecture inputs, so adopting this helper preserves its current cache
path. Ordinary direct builds preserve intermediates. `--clean` explicitly cleans
that selected path under its compiler lock; `--skip-clean` remains accepted.
Archive destinations and signing/publication checks remain unchanged.

The two producers acquire the same exclusive source-local compiler lock before
their compiler work. New toolchains cannot create a third pool beside two
retained toolchains; unknown entries are protected, never deleted or adopted.
This is a count admission bound, not a filesystem byte quota. Existing Pipeline
lane custody, cache capacity policy and guest/original-host disk guards still
apply. It does not authorize building or signing from an active foreign source.

Successful completion closes only the original lock and owner inode/bytes. A
compiler failure requires fresh, complete native process and privileged open-file
checks before releasing that same reservation. A signal, unavailable native
inventory or remaining child preserves the lock and original cache. There is no
PID-age inference, lock stealing, fallback directory or cache deletion. Inspect
that exact original occurrence before recovery; never create a replacement pool
to evade a retained lock.

Legacy release directories and their unknown `reserved` markers are not adopted
or purged here. Live adoption and actual same-source reuse remain separate
acceptance gates. Read-only native path qualification is not proof of a compiler
hit, signed release or recovered disk bytes.

## Ordinary package releases without a Simulator runtime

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
  Command[Normal mobile release command] --> Lock[Existing compiler lock]
  Lock --> Cache[Validate existing compiled image and launch resources]
  Cache --> Build[Build and sign device archive]
  Build --> Check[Verify archived resource hashes and restore generated inputs]
  Check --> Store[Existing scan, upload and review commands]
```
