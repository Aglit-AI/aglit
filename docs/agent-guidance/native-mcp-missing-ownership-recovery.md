# Native MCP records without creator ownership

Missing functions cells, tool records, PID observations, elapsed time and disposition without a predecessor link do not prove native completion. view_tool_result can synthesize orphan failures and mutate metadata; it is not native-close proof. Use functions.wait only for an actual yielded cell.

Owned generation recovery remains native_mcp_reconcile inspect/reconcile with exact original native owner, thread, snapshot and child.close evidence. Unknown or launcher ownership cannot enter terminal reconciliation.

## Audited legacy-base operator abandonment

Revision5 implements native_mcp_legacy_cancel with modes preview and request_cancel. Scope is the authenticated ORIGINAL writable session and agent derived by the runtime, never caller-supplied identities. selected_ids selects at most32 exact legacy-base items; it grants no authority. Unknown input fields, caller session/PID/owner/terminal/approval assertions and read-only fallback are refused. Existing native tool approval/access enforcement applies; request_cancel requires risk score at least70 and is not an autoexecute action.

preview is nonmutating and returns ownership unknown, selected IDs and expected_snapshot_sha256 over the original base, temporary base and bounded sorted generation inventory. It requires positive clear original-session holds/approvals and authoritative SQLite approval storage. Missing/uncommitted/JSON storage or missing migration proof refuses; no error-as-empty, hydration, pruning or store initialization is used.

request_cancel requires the unchanged expected snapshot and a nonempty reason explicitly describing operator cancellation/abandonment. It is an independently reviewed, authorized operator disposition, not a claim that an unknown invocation finished. It neither kills a process nor records successful tool completion, child.close, user_stop or Paused by user.

The action acquires BEGIN IMMEDIATE on the REAL shared storage-v2.sqlite database, reads protected durable approvals under that writer lock, and checks nonmutating local approval/session state. It preserves every byte of the pending registry and records a new immutable INSERT in native-mcp-legacy-abandonments, retaining original base bytes, generation inventory, original authenticated session/agent, snapshot, selected items, event ID, timestamp and reason. Tool outcome and creator ownership remain unknown; humanStop is false. Exact retries reuse the original event rather than overwrite evidence.

A runtime-derived immutable descriptor permits the generated stop hook to READ committed tombstones. Descriptor creation alone, failed transaction, missing receipt or a changed base snapshot never excludes any pending ID. The hook applies only the selected base IDs from exact original-session/base evidence, checks current human holds and durable approvals, and refuses exclusion if any generation tracks the same ID. Every nonselected base item and every generation is still evaluated by the normal stop guard. New pending approvals block a previously committed disposition. No live registry file, generation file, tool-use outcome, history or user pause is rewritten.

Legacy file writers are not locked by SQLite. Their actual bytes and generation inventory are rechecked before audit commit; the hook binds exclusions to exact current base bytes and refuses generation collisions. A concurrent later file change invalidates applicability rather than silently cancelling the new occurrence. Original unknown generation b808 is outside this base-only control and remains blocked; this action must not be used to manufacture ownership or clear that generation.

Root owns independent review, sole integration/public-schema generation and deployment. Root must inspect the concrete preview in Mike's exact original standup before invoking request_cancel for the explicitly authorized two legacy base items, retain the returned event/receipt and verify a real subsequent same-session finalization/follow-up. Source/component passes are not installed original-session acceptance. Other device sessions and Eglit adoption remain separate gates. Unsupported node:sqlite or JSON-only approval storage is a precise compatibility blocker, never permission to downgrade to an unaudited file rewrite.

## Approval dependencies during tool admission

An ordinary tool call blocked by an existing session approval returns the existing
`pending_approval` state promptly. It does not own that approval, wait for the
user's decision, reject another pending request or execute after its caller has
closed. The original approval owner retains its normal decision wait. This keeps
an unanswered request distinct from a local transport watchdog failure.

Admission awaits exact-ID duplicate reconciliation through the shared session
mutation fence before reading the remaining pending requests. Concurrent preparation
for the same session shares one in-flight pass; a missing record is never used as
proof that another cleanup succeeded. Reconciliation
rechecks the complete record set, original durable entry and in-memory identity;
unknown or changed evidence cannot authorize cleanup. Synchronous approval
lookups do not start duplicate reconciliation. A completed
`request_clarification` tool result proves delivery of the question; its manual
hold remains pending until the record carries an explicit approval decision.

```mermaid
sequenceDiagram
    participant Call as Dependent tool call
    participant Admission
    participant Store as Original approval evidence
    Call->>Admission: Request ordinary tool
    Admission->>Store: Await fenced exact-ID reconciliation
    Store-->>Admission: Pending requests remain
    Admission-->>Call: pending_approval and original approval ID
    Note over Store: Original decision owner and unknown outcomes remain intact
```

A retained `.native-mcp-approval-write-failure.json` still makes coverage unknown.
Coverage advancement refuses that marker pending independent adjudication; native
reconciliation and legacy abandonment cannot bypass it. There is currently no
operator tool that independently adjudicates a precoverage failed write. Preserve
the original failure evidence and report that gap rather than deleting the marker,
resetting authorization or interpreting a runtime update as adjudication.
