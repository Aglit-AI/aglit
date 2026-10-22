# Maintenance task ownership and continuation

The code-owned daily default is one retained maintenance task and chat per registered
device, titled `<Canonical Agent Name> Device Cleanup`, scheduled at 03:00 in that
device's timezone with next-availability recovery. Resolve its actual owner from the
unique enrolled laptop assignment and scoped canonical agent profile, never the requester.
Use its stable `daily-device-maintenance:<deviceId>` key. The scheduler requires the
original task-bound canonical chat for every occurrence, including an interrupted first
turn. A missing/shared/foreign chat or changed owner defers admission instead of creating
a replacement. Keep distinct daily run IDs and timestamped evidence in that conversation.
Do not create a task or chat per day, add cron, or assign the hourly standup-only report
policy to a daily task. Preserve customized schedules, existing chats and user pauses.
Verify the actual installed task, persisted chat and occurrence before claiming adoption;
a merged default definition does not establish that a deployed device has seeded it.

A running canonical cleanup may be absent from the private Pipeline receipt journal.
Iris retained its original October 18 run while only three older failed runs had
receipts; treating that task as merely busy stranded cleanup. Resolve a single
open run through the authenticated original task's list/get APIs, require its
existing canonical chat and fresh running durable state, no wait/blocker or live
provider, and recheck the unchanged active task immediately before continuation.
Persist a private continuation intent before dispatch. Preserve ambiguous owners,
pauses and interrupted intents; never create a substitute task or grant access.

A failed Pipeline response can follow an accepted continuation. Inspect the exact
original tool audit before retrying; Iris recorded the matching task, durable run,
canonical chat and `followUpQueued:true` while its local journal still said
`continuing`. Keep the task continuation output schema aligned with its backend
receipt, including the durable run and execution binding. A queued follow-up or
healthy model signer is not proof that cleanup tools ran or disk space returned.

For repeated native-provider failures, inspect the exact cleanup chat's bounded
`provider-routing-debug.jsonl` and `codex-cli.log` before retrying. Iris's cleanup
failed on a persisted Windows file ID outside JavaScript's safe integer range.
Native submission boundaries must preserve IDs as decimal strings from bigint
stats. Keep old ambiguous receipts and pending messages; never round an ID,
delete a receipt or waive the integrity check to make cleanup proceed.

A successful-hourly timestamp kept only in listener memory does not bound failed
maintenance. Agle's long failed routine pass could become eligible again
immediately under a thirty-second start-based retry, and a restart reset cadence.
Keep the canonical shared attempt record across listeners/reboots; reserve it only
inside actual machine-heavy admission before collector work, and have the parent
read it before competing for the slot. Acquired failed/interrupted attempts retain
cooldown; a busy lease creates no attempt. Preserve explicit manual capacity
recovery and all native guards. This prevents retry storms, not arbitrary FIFO
queue ordering; source integration and live adoption remain separate evidence.
