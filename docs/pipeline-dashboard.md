# Pipeline dashboard

`packages/public-api/src/worker/pipeline-shell.ts` serves the authenticated release operations UI. The overview covers all managed devices and reports queued/running/uncertain jobs, fresh healthy app observations, devices below the 50 GB free-disk minimum, and the latest cleanup outcome per device. Unknown or stale capacity is displayed separately and never counts as ready. Team cards surface disk readiness before their device details are expanded.

The home page reports each flow's Staging and Production state, the latest build outcome, and each managed device's observed revision against its environment's latest requested deployment. A newer master commit or build is not treated as a deployment request. Disabled transitions, disconnected release adapters and local-only resources remain explicit, even when another part of a flow is healthy. Device and workflow links open the existing team, cleanup and sanity controls; the summary itself dispatches no commands.

Pipeline's hostname is dispatched after consolidated operator authentication and
before the Console root-page handlers. Its `/` and package pages use the Pipeline
shell; unknown paths remain closed. The existing authenticated session-sync POST
retains its separate handler. Pipeline does not create or borrow a Console remote
context to render its dashboard.

A device is shown as verified only when its matching successful deployment is recorded, current inventory and app health are fresh, disk meets the 50 GB minimum, the controller reports idle, and its recorded cleanup and sanity workflows succeeded. Missing, stale, bypassed, failed or pending evidence stays visible. Squad verification also requires post-deploy sanity and no subsequent permission reset. Devices excluded from the latest request are labeled not targeted when they do not serve its revision. Another active owning command, untracked runtimes or a more recent unresolved cleanup prevent verification. Backend blocking reasons are displayed using device names where available. Fresh fallback main and remote health stays visible independently from missing controller inventory capability; an unavailable inventory endpoint is not presented as an app outage.

These summaries reflect the snapshot's evidence. They do not certify that a candidate has admitted signed installer archives: admission availability is absent from this contract and remains checked by deployment preflight. Build receipts alone are not an archive-readiness signal. A historical failed listener log is never substituted for the current snapshot.

Snapshot reads and GitHub commit reads start together. Automatic refreshes reuse the commit list for up to two minutes; the Refresh button always rechecks it. A failed GitHub read disables builds until a subsequent successful read. Requests time out after 15 seconds, and snapshot failures retain the last displayed view with an error status.

Refreshes run serially. Calls made during an in-flight refresh produce one follow-up read so that a completed command cannot be hidden by an older response. Automatic polling runs 30 seconds after the preceding poll finishes, pauses in hidden tabs and while a transition dialog is open, and refreshes when the tab becomes visible. Unchanged data preserves the DOM and control state; sample freshness boundaries, time gates, policy updates and navigation invalidate that cache. Rebuilt views retain expanded panels and selected controls.

This is presentation and read scheduling only. Existing command, policy revision, CSRF, workflow approval and promotion checks remain authoritative. A cleanup request receipt does not establish successful cleanup; the device's completion result is required.

The authenticated GitHub change report reconciles previously unsupported packages
against the current release-adapter mapping. A newly supported package leaves the
unsupported list and marks its resources for delivery at the observed source, even
when master has not advanced. Unknown packages and source areas remain blocked;
existing release outcomes and publication evidence are preserved. Repeating that
report does not dispatch another release or restart a native rollout. Adapter
coverage alone does not establish verified continuous deployment.

## Validation and inventory cadence

Inspect the authenticated dashboard at desktop and narrow widths, including capacity
warnings, stale observations, expanded devices, and the transition dialog. Use targeted
TypeScript compilation for the shell and Node syntax checks for the runner. Keep
synthetic preview data clearly separate from live deployment evidence.

The inventory listener now schedules each registered device independently, with one
probe at a time per device shared by inventory and cleanup completion. An offline
device or a slow cleanup batch cannot postpone the next healthy-device observation.
A separate cleanup loop remains bounded by the same device slots. Each loop waits
30 seconds after completion; the existing singleton inventory lock and runner shutdown
remain in force. Restart the inventory listener after adding a device to its catalog.

Deployment workflow preparation waits when all required child jobs would exceed the
20-job queue limit. Other eligible queued jobs remain claimable so they can free
capacity. Cleanup completion polling rotates through persisted waiters in batches of
at most 20, using creation time and job ID as a stable cursor. Unreachable old cleanup
runs therefore do not prevent newer receipts from being checked. Polling a receipt
does not complete it; the existing device-bound completion validation still applies.

## Retained web preparation

Stopped Worker releases may retain their private resource lifecycle alongside
source provenance and failed bundles. Reconciliation validates the original
closed native occurrence before and after checking every retained artifact.
It ends only the failed attempt; it preserves the bundles and never claims
publication or installer success. Unknown files, live children, changed source,
unacknowledged completion or a changed lifecycle keep the release protected.
