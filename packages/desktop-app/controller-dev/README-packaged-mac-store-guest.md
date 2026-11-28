# Packaged Mac guest verification

The Agle-only local guest compiler is retired. Both `build()` and `readState()`
in `local-packaged-customer-guest.cjs` reject before hardware probes, source
checks, input handles, allocation or native commands. Its builder configuration
uses `readState()` and cannot restart that compiler. There is no environment
bypass; do not swap its hardware identity or loosen its workspace guard.

Use the configured Desktop Pipeline on its assigned original runner. The normal
source-admitted build-only entry is `scripts/deploy/package-cd-build-only.cjs`;
retain the existing configuration, target, source, capacity, signing and
publication gates. This retired helper grants no new runner access. Reuse the
existing checkout and task branch under the current repository guidance.

Verification and preparation of already-built v1 artifacts remain supported.
`appInfo()` retains the native signature, source, content and fingerprint checks.
It reads the expected version from the exact source commit's package manifest,
without fetching objects, so a later checkout advance does not invalidate the
original artifact. Keep the original signed app, ZIP and immutable metadata
available while an authorized consumer still needs them.

Historical `.dev/local-packaged-customer-guest` payloads are not automatically
adopted or deleted. Preserve active, pending and explicitly retained recovery
inputs; use the authorized cleanup procedure for exact obsolete generated paths.
No background collector or scheduled task is installed.

The remaining procedure is for explicitly authorized Mac Store guest acceptance.
Perform native compilation on its assigned original build runner; use verified
completed artifacts on the original physical Host. Preserve employee identities,
accounts, profiles and existing VMs. This guide does not authorize a new VM,
product build on Agle, publication, Apple submission or host reassignment.

Prepare the two Host resources with a protected JSON file containing exactly
`artifactReceipt`, `developmentProfileId` (a fresh UUIDv4), and `output` (a new
private directory):

```sh
node packages/desktop-app/controller-dev/prepare-local-mac-store-guest.cjs \
  /absolute/private/local-host-guest-resources-input.json
```

Build the MAS controller, native engine and entry from one clean reviewed Host
commit through the existing `build-mac-store-runtime.cjs` and Host build workflow.
Keep all ordinary public baseline/fleet/OAuth inputs. Add
`AGLIT_MAC_STORE_DEVELOPMENT_GUEST_RESOURCES` naming the prepared directory to the
existing MAS packaging environment, with `AGLIT_MAC_STORE_MODE=development`, the
actual Apple Development provisioning profile, and an explicit development build
number. It copies only the two fixed development resources. Distribution mode
rejects this input. The production catalog and download URLs remain unchanged.

Launch the genuinely signed sandboxed Host with
`--aglit-mac-development-profile=<the exact descriptor UUID>`. A different/default
profile, a distribution signature, changed resource or missing archive refuses
the development baseline. It never downloads a substitute or claims publication.
The actual Apple Development leaf OID, team, bundle, sandbox, configured private
profile, original native owner and guest SSH identity remain required.

With these admitted development resources, the Host opens the packaged guest's
`/setup/local-employee` UI through its original private connection. The same
native SDK owner and main-frame checks still apply. A signed sandbox alone does
not prove local UI behavior if the window loads the public Console bundle.

Create a fresh VM through the actual setup UI, preserving existing VMs. Complete
new Aglit-owned provider OAuth, model selection and setup, then verify a completed
reply plus terminal/browser/desktop actions in the embedded Host, full request and
response audit details, app icons, focus and visible results. The VM console must
stay hidden. Save/quit/reopen and repeat a real model/tool action; preserve owner,
selection and account receipts. Keep interactive checks serial and stop temporary
owned services. Record exact native evidence and remaining gates before merging
or releasing; compilation, signing and healthy ports do not replace these checks.
