# Managed task preview and Staging readiness

`.aglit/tasks.yaml` is a proposal, not a grant of permission. Version 1 accepts
only the reviewed `staging-signup-readiness` key, a Staging draft requiring
owner opt-in, and one standard hourly UTC trigger (currently at :05). It does
not install, update, enable or run a task. No watcher or timer is included.

From the synced project root with Node 24 and the project dependencies:

```sh
node scripts/managed-tasks/manifest.mts
```

This prints a preview only. `previewManagedTasks(source)` returns the key,
environment, opt-in requirement and draft fields from the existing task
contract. The preview deliberately lacks the executable `sequence` required by
`CreateTaskRequest`. Unknown fields, including commands, tool approvals and
notification recipients, are rejected. Never load code from the project to
discover tasks; trusted application code must read the YAML as data.

To manually check the public Staging surface once, independently of the draft:

```sh
node scripts/managed-tasks/staging-signup-readiness.mts
```

This reads `https://staging.aglit.ai/health` (including session-store readiness),
then `/auth/providers` on the same origin. It requires a healthy Staging response
and native Apple and email entries. It sends no credentials, follows no redirects
and makes no retries. Each request has an eight-second timeout. The JSON result
contains status codes, readiness flags and a failure stage, not response bodies.
Exit 0 means ready; exit 1 means a prerequisite failed. A pass cannot detect a
rejection after Apple verification, validate an invitation, prove account creation
or confirm a signed-in session. No email is sent.

## Scheduler owner acceptance (not activated here)

1. Preview with no writes. Bind the reviewed key to a trusted built-in check,
   never a project command. Require separate, explicit owner consent for the
   project and reviewed definition; changes must not silently inherit approval.
2. After authorization, reconcile the same project and key twice through the
   existing task service. Show one stable task ID with the original permissions,
   no duplicate, and no automatic reactivation of a paused task.
3. Only after separate activation, show one scheduled run at :05 UTC with its
   readiness result and the next due time exactly an hour later. Preserve a
   failed result as a failure. Manual output is not a scheduler receipt.
