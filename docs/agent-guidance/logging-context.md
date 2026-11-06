# Filtering diagnostic logs

Desktop API tool execution carries `sessionId`, `taskId`, `employeeId`, and `userId`
through AsyncLocalStorage. Console capture, the shared logger, and the MCP-safe
logger emit a single `[Context: {...}]` JSON prefix. Datadog receives the same
fields as searchable attributes. The task ID comes from the session's canonical
binding; the user ID comes from the authenticated request principal when present.
Missing IDs stay absent; requester email, claimed roles, and tool arguments are
not substitutes for the authenticated user. These fields never grant access.

Use `p1_system` with `action: "view_app_logs"` and any combination of `task_id`,
`employee_id`, `user_id`, and `session_id`. For example:

```json
{
  "action": "view_app_logs",
  "source": "desktop",
  "task_id": "<canonical task ID>",
  "employee_id": "<agent ID>",
  "level": "error",
  "since": "30m",
  "lines": 100
}
```

IDs match exactly and combined filters use AND. Filters apply before the returned
line limit. Unscoped legacy logs remain visible without context filters and are
excluded when an ID is requested. Old `[Session: ...]` MCP prefixes still support
session filtering. Context filters affect reads only; errors from other tasks
continue to be recorded. Datadog queries use attributes such as `@taskId:<id>`,
`@employeeId:<id>`, and `@userId:<id>`.

For new internal async boundaries, use `runWithLoggingContext(context, callback)`.
Nested scopes inherit existing fields; empty strings explicitly clear fields.
Do not set context from raw request arguments or treat it as an auth principal.
Console wrappers are installed by `console-log-filter`; subprocess output,
Electron main, browser console, and worker logs need their own context boundaries.
