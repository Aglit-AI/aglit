# Replacing an older pending iOS submission

An unfinished App Store version no longer blocks the read-only marketing-version
allocation or the local build and TestFlight stages. Existing native output,
version allocation, artifact receipt and release-authority checks still apply.

For an admitted package release, the production submitter waits for the exact
uploaded replacement build to finish processing before touching the old review.
The closed `ios-release-supersession.schema.json` plan permits one older,
unapproved iOS version for Aglit's existing App Store app. A newer version,
approved/published state, mixed submission, changed build, unknown state or
unresolved cancellation holds replacement. Stage authorization is rechecked at
mutation boundaries; disabling progression still stops subsequent stages.

```mermaid
flowchart LR
  Build[Build exact source] --> TestFlight[TestFlight upload]
  TestFlight --> Processed[Exact replacement processed]
  Processed --> Plan[Verify older pending version and authority]
  Plan --> Cancel[Cancel its exact review submission]
  Cancel --> Editable[Confirm original slot is editable]
  Editable --> Attach[Advance version and attach replacement build]
  Attach --> Review[Verify build and submit for review]
```

The submitter preserves uploaded builds and version metadata by advancing Apple's
existing editable slot instead of deleting it. A canceled submission becomes
Developer Rejected; it is therefore an editable predecessor, not a permanent
build blocker. Supersession compares marketing versions: a distinct processed
build in a strictly newer version can reuse the prior native build number
(for example, 1.3.14930 (402) to 1.3.15066 (402)). Native build numbers are not a
global ordering across version trains. Interrupted slot updates can resume only with a matching or newer
native build, and attachment is verified against the processed build ID. Actual
version, submission and replacement build IDs are recorded in command output.

Apple's review-items request must explicitly include `appStoreVersion` to return
the relationship used to verify that cancellation contains exactly the original
iOS version. A sparse field selection alone omits that relationship. Package
production revalidates the same internal TestFlight groups used by the TestFlight
stage through its package-bound TestFlight target. The standalone
`--testflight-internal-only` CLI flag still prohibits App Store submission; it is
not passed to package production. External beta-review selection remains separate. Failed store targets
retain their original error in command output while preserving upload receipts.

The old explicit manual cleanup command is separate from this package-release
path. This policy does not enable gates, change publication mode, withdraw an
approved release, or mutate Google Play submissions.
