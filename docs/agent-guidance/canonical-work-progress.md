# Canonical work progress

Task retrieval through `p1_task get` and bounded `p1_task list` returns
`percentageComplete: number | null` and `progress`. The percentage equals
`progress.percentageComplete`. The generated shared tool client carries the same
nullable contract; web and mobile consumers must not replace null with a status
label, a mutable todo-summary ratio, or an average of child-task percentages.

Exact task get reads the same local canonical record as list, including historical
definitions that cannot execute under today's schema. Manager records remain
local even when the employee execution mirror is missing. Use get_run for the
employee's run evidence; its state never replaces manager acceptance.

Each measure includes `completed`, `total`, `basis`, `reason`, `asOf`,
`sourceAsOf`, and `scopeRevision`. Counts can be null when the canonical source
is unavailable. A known empty original scope has counts 0/0 and a null
percentage with `empty_original_scope`; it is neither 0% nor 100%.

## Task acceptance

The first todo batch in a new session is preserved in `originalAcceptance`
inside `todo-list.json`. The existing task-bound `todo_added` lifecycle mutation
captures that identity set once in the workspace/task-scoped
`canonical-work-progress` database. Reads never create or backfill a baseline.
Later review steps, new todos, retries and native-session continuations do not
replace the original denominator. A reused session cannot assign its older
baseline to a later task or a second recorded task owner.

Only original todos in `completed` state earn completion credit. Cancelled todos
remain in the denominator and earn none. Missing originals, ambiguous duplicate
states or unrecognized states return null with an explicit reason. Historical
mutable-only checklists remain `original_acceptance_scope_unavailable`.

Task acceptance-todo completion is implementation evidence. It does not establish
manager review acceptance or deployment; those measures remain unavailable until
there is separate canonical evidence.

An authenticated employee detail read can return response-only
`acceptanceEvidence` for its persisted original scope and exact latest run.
The existing signed delegation synchronization validates configured team,
canonical task and employee/manager owners, device, original session and run
before storing a manager-local snapshot. Unknown fields, oversized evidence,
substituted original scope, conflicting receipts and stale states are rejected
before evidence or delegation-receipt writes. An exact repeated receipt is
idempotent. Ordinary dispatch receipts retain their existing durability order.

Manager get/list derives progress from that validated local snapshot and never
fetches an employee while reading a page. Detail evidence is not exported by
employee lists or manager reads. Missing historical original scope remains
unknown; an old run cannot supply evidence for a different current run/session.
The snapshot contains original item identities and states, never an asserted
percentage or inferred manager acceptance/deployment. A subsequent explicit
authenticated employee detail synchronization refreshes the item states without
changing the original denominator.

## Project delivery

Project percentage uses a frozen set of in-scope canonical deliverable task IDs
and explicit manager acceptance evidence in the same workspace/project scope.
The projection validates canonical parent/workspace identity, excludes employee
mirrors and verifies the recorded accepting agent against the canonical project
owner. Terminal task or run status is never acceptance evidence. Cancelled,
duplicate, retired/wont-do and non-delivery resolutions earn no delivered credit
and cannot silently shrink the original denominator.

Existing projects have no durable original delivery scope or explicit acceptance
ledger. They therefore return `original_delivery_scope_unavailable`; this change
does **not** fabricate a ledger from their current children or completion labels.
The audited `p1_task record_project_progress` action supplies that authoring
workflow. It requires an authenticated session in the configured manager's
workspace and verifies the project owner; delegation and employee identities
cannot grant this authority. `declare_scope` freezes up to 100 verified canonical
deliverable IDs once (or an explicitly empty scope), with an audited evidence
reference, and initializes their review decisions to pending. `review` records
pending, accepted or rejected for an original deliverable. Re-review clears prior
deployment evidence. `deployment` separately records deployed/not-deployed with
its own evidence, only after acceptance; it performs no deployment.

Missing canonical items, foreign/mirror-only items, or incomplete review records
produce `canonical_delivery_evidence_unavailable`, never an assumed zero.
Scope additions cannot rewrite the denominator; an attempted replacement is
rejected. This action records evidence rather than inferring acceptance from
manager or employee completion labels. Existing historical scopes require an
explicit manager declaration before their percentage can become numeric.

## Scope and cost

Existing consolidated authorization and workspace filtering run before
projection. No caller-supplied progress, reviewer role or routing ID grants
access. Get projects and list filters reuse the existing canonical task identity
and pagination contracts; no new remote HTTP routes are introduced.

Only the returned page is enriched, with at most 100 task rows, 100 deliverable
lookups across the page, 1,000 original todo identities per task, and 256 KiB of
todo evidence per read. Reads are serial and never fan out to employee devices,
historical runs or session timelines. Over-bound evidence returns an unavailable
measure rather than inferring a value.

Schema sources are `packages/types/schema/api/components/schemas.yaml` and the
task tool schema. Regenerate with `scripts/sync/sync-api-types.js` and
`scripts/sync/sync-tool-interface.js`; OpenAPI 3.1 explicit null unions preserve
null in both shared API and tool clients.