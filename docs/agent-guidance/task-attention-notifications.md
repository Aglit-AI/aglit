# Task attention and notification controls
> Readable guide: [Tasks](../../.aglit/wiki/product/tasks.md). This file remains the working note.


The Tasks board’s **Needs attention · Whole team** column counts one card per task under the current board filters: explicit pauses and waits, unfinished dependencies, tasks with recorded attention evidence or pending requests, and tasks ready for review. The bell’s **For You** count is the number of undismissed actions available to the signed-in viewer: pending requests, stopped chats with unfinished work, reviewable tasks from authorized computers, and team invitations. Chat items respect each chat’s notification audience. Use the Tasks board link in **For You** to reach team tasks without adding them to your personal queue or changing anyone’s approval rights.


`p1_task attention` is a paginated read of tasks owned by the authenticated caller or its assigned direct reports in the installed device team. Delegated callers see only their exact employee task. Unknown inputs fail before reads or mutations. IDs, role claims and cursor contents never grant access.

The action returns `tasks`, `scannedCount`, `hasMore`, optional `nextCursor`, and `unavailableTaskIds`. Continue through empty pages when `hasMore` is true. Cursors bind to caller, installed team and delegation scope. Empty or ambiguous employee assignment is denied. One overall 20-second read budget bounds a page; unavailable rows are explicit and unscanned candidates stay behind the continuation cursor. Pending exact get_run reads reuse their original execution receipt. Entries retain task/ticket, actual owner, canonical chat target/link and authorized unresolved dependencies. Reasons include input, explicit blockers, latest failed runs and native approvals. Historical tool errors and PENDING_EXECUTION do not imply a failed run. Unavailable live state is explicit rather than inferred healthy.

## Shared Tasks settings contract

Authenticated user-global GET/PUT `/users/me/push/preferences` uses `PublicApiPushNotificationPreferences`, `PublicApiPushNotificationPreferencesUpdateRequest` and `PublicApiPushNotificationPreferencesResponse` generated from `packages/types/schema/public-api.openapi.yaml`. Response is `{success, preferences}`. PUT accepts `{preferences: partialFields}`, rejects unknown keys/non-booleans and preserves omitted stored values. No client-supplied agent/device/workspace changes the user scope.

Both IC and manager sources are enabled by default. The default categories are completed todos, approvals, clarifications, completed tasks and review requests. Individual speak updates are opt-in through task updates or chat replies. Saved preferences override defaults. An event must satisfy source-role, communication/creation and category controls to generate a push. Roles derive only from consolidated verified device identity and the code-owned workspace roster. Preference changes do not remove durable in-app attention or resolve native approvals.

Tool actions `get_notification_preferences` and `set_notification_preferences` map snake-case inputs to the same user-global API. Employee task principals cannot read or mutate global user preferences. Remote contexts cannot inherit local account tokens.

## Assigned-manager liaison

Assigned IC clarification and blocked/error task updates send only a strict signed `employee/attention` report to the persisted assigned manager on the existing remote tool route. Ordinary optional IC notifications continue to use their independent preferences. The report retains original IC identity, task/run/session and proof reference. The public proxy verifies the installed team key, sealed envelope route/destination and replay nonce without opening the private report. Desktop verifies its destination key, installed team and canonical employee assignment, persisted manager delegation receipt and existing origin session, then reads the exact authenticated employee run. Retired session workspace fields and claimed roles grant no authority. Only an observed matching blocker or failed idle run is accepted. Pending native approval or provider work cannot be reported as an error.

The IC input interaction and task lifecycle are persisted before dispatch, so reverse `get_run` admission observes the input-needed state on the first report. The IC persists an immutable report request identity bound to the original clarification execution (or exact durable run/report event). Retries reuse that identity. After admission, a replay claim is persisted before the report is queued to the manager's existing chat with IC authorship and `focus:false`. The destination retains the original delivery result. A consumed request recovers that response or a bounded read of the original manager message; uncertain delivery remains a concrete blocker and cannot redispatch. It wakes the assigned liaison without granting task-control or approval permission. Native approval authority, the IC-authored prompt and source proof card remain on the original IC execution. Direct user push, Slack/email relay and spoken relay are suppressed for assigned IC actionable requests, including manager delivery failure. A transport/relationship failure is recorded on the authorized IC session timeline with exact task/run/manager destination and retained summary/proof for recovery; the clarification result explicitly reports delivery failure. There is no user identity fallback or automatic approval. Nondelegated requests retain their direct notification behavior.

```mermaid
sequenceDiagram
  participant IC as Assigned IC
  participant Proxy as Signed public boundary
  participant Manager as Manager desktop
  participant Chat as Existing manager origin
  IC->>IC: Persist interaction and task input-needed state
  IC->>Proxy: Signed attention report (task/run/session)
  Proxy->>Manager: Verified team key, sealed route and nonce
  Manager->>IC: Authenticated exact get_run
  IC-->>Manager: Durable run and live blocker
  Manager->>Manager: Validate binding and retain original request/result
  Manager->>Chat: Queue IC-authored summary and proof
```

Source validation uses canonical schema generation, focused compilation and independent review. Live acceptance still requires the loaded runtime, authenticated preference persistence, and one observed original liaison report with audited receipt recovery.
