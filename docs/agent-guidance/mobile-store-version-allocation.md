# Mobile marketing version admission

`pnpm --dir packages/mobile-app run build -- --ios` reads the existing App Store
operator configuration and published version baseline before native compilation.
It selects the greater of the source's authored/history version and the next patch
above that baseline, then saves a private, immutable allocation under
`.deploy-state/mobile-versions/<source>/ios.json`. An unfinished App Store train
still blocks a new build. Missing credentials or an unavailable baseline fails
before compilation. Android uses its own saved source version and existing fresh
provider version-code reservation; Apple availability never gates Android.

The package commands and native adapters use the exact saved source/platform
allocation. Deploy never allocates another marketing version, compiles substitute
bytes, or edits an existing upload. Artifact receipts, native IPA/AAB identities,
source custody and candidate reports must agree with that allocation. Existing
authored/history receipts remain readable under their previous exact policy.
Once an allocation is obsolete, preserve it and build newer committed source.
The authored `1.2.0` baseline moves the current train above the already published
`1.1.6`; future store baselines are handled by the build command automatically.

If a closed iOS occurrence is waiting at production solely because Apple already
published a higher marketing version, a newer affected integrated source can
start a separate ordinary cycle. The coordinator first checks live eligibility;
the held package worker repeats the exact candidate/provider read and proves
native closure using the uploaded checkpoint's timestamp and original lane.
Private immutable archives retain the old state, package receipt and uploaded
checkpoint before ordinary guarded fetch/fast-forward, build, TestFlight and
production admission. An active/uncertain command, matching retry, recovery,
unavailable store or another unfinished train keeps the original occurrence held.
No production success is inferred for the preserved IPA.
