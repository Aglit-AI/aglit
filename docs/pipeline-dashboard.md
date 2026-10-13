# Pipeline dashboard

`packages/public-api/src/worker/pipeline-shell.ts` serves the authenticated release operations UI. The overview covers all managed devices and reports queued/running/uncertain jobs, fresh healthy app observations, devices below the 50 GB free-disk minimum, and the latest cleanup outcome per device. Unknown or stale capacity is displayed separately and never counts as ready. Team cards surface disk readiness before their device details are expanded.

Snapshot reads and GitHub commit reads start together. Automatic refreshes reuse the commit list for up to two minutes; the Refresh button always rechecks it. A failed GitHub read disables builds until a subsequent successful read. Requests time out after 15 seconds, and snapshot failures retain the last displayed view with an error status.

Refreshes run serially. Calls made during an in-flight refresh produce one follow-up read so that a completed command cannot be hidden by an older response. Automatic polling runs 30 seconds after the preceding poll finishes, pauses in hidden tabs and while a transition dialog is open, and refreshes when the tab becomes visible. Unchanged data preserves the DOM and control state; sample freshness boundaries, time gates, policy updates and navigation invalidate that cache. Rebuilt views retain expanded panels and selected controls.

This is presentation and read scheduling only. Existing command, policy revision, CSRF, workflow approval and promotion checks remain authoritative. A cleanup request receipt does not establish successful cleanup; the device's completion result is required.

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
