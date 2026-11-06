# Task API Reference

These endpoints power the Tasks builder cards across desktop, web, and mobile. All examples assume
the desktop app is running locally and exposes its Express server on
`http://127.0.0.1:${SERVER_PORT:-49117}`.

```bash
SERVER_PORT=${SERVER_PORT:-49117}
API="http://127.0.0.1:${SERVER_PORT}"
```

## Using the SDK (TypeScript)

Install the SDK in your project:

```bash
pnpm add @aglit-ai/sdk
# or: npm install @aglit-ai/sdk
```

Then create a typed client (generated from the same OpenAPI spec as these docs):

```ts
import { createDesktopClient } from '@aglit-ai/sdk';

const SERVER_PORT = process.env.SERVER_PORT ?? '49117';
const API = `http://127.0.0.1:${SERVER_PORT}`;

const client = createDesktopClient({ baseUrl: API });

const tasks = await client.GET('/tasks');
console.log(tasks.data?.tasks?.length);
```

## List Tasks

`GET /tasks` returns every task (draft, active, and paused) with trigger metadata and workflow
snapshots.

```bash
curl -sS "${API}/tasks" | jq '.tasks[] | {id, name, status, nextRunAt}'
```

## Create a Task

`POST /tasks` accepts a `CreateTaskRequest`. `trigger` is a list, so include one or more trigger
objects (time-based, webhook-based, or both).

> Schema reference: `packages/types/schema/task-config.schema.json`

```bash
curl -sS -X POST "${API}/tasks" \
  -H 'Content-Type: application/json' \
  -d '{
    "name": "Nightly Linear summary",
    "description": "Summarise open tickets at 10pm PT",
    "categories": ["Reporting"],
    "status": "draft",
    "trigger": [
      {
        "type": "time",
        "frequency": "daily",
        "startDate": "2024-06-15",
        "timeOfDay": "22:00",
        "timezone": "America/Los_Angeles"
      }
    ],
    "sequence": {
      "tool": {
        "id": "call-tool-1",
        "type": "call-tool",
        "label": "Draft nightly update",
        "config": {
          "toolId": "p1_system_chat",
          "arguments": {
            "employeeId": "root-agent",
            "message": "Summarise my open Linear tickets with owners and blockers."
          }
        }
      }
    }
  }'
```

## Update or Stop a Task

## Visual Task Context

The generated `p1_task` create contract accepts up to four images. Agent callers should pass an
existing `/session-assets/<employeeId>/<sessionId>/...` URI from their current authenticated session.
The Tasks UI may send a base64 PNG, JPEG, WebP, or GIF; the backend verifies the bytes, limits each
image to 5 MiB, and materializes it into a dedicated agent/session asset directory before the task
record is written.

The persisted `imageAttachments` array retains `employeeId`, `sessionId`, MIME type, byte size, and
the original scoped URI. The first image becomes the task thumbnail and task-created notification
media, while every image is forwarded to the launched task chat as visual context.

```mermaid
sequenceDiagram
  participant Caller as Agent or Tasks UI
  participant Tool as Task tool
  participant Assets as Session asset storage
  participant Record as Task record
  participant UI as Tasks UI and notifications
  Caller->>Tool: create(images)
  Tool->>Tool: authorize scope and verify image bytes/size
  Tool->>Assets: preserve scoped URI or materialize UI upload
  Tool->>Record: persist imageAttachments and chat arguments
  Record-->>UI: render thumbnail and rich notification
  Record-->>Caller: task run receives scoped images
```

Use images only when they materially clarify a bug, visual acceptance criteria, or a design
proposal. Decorative or unrelated task media should not be attached.

`PUT /tasks/:taskId` accepts any subset of fields from `UpdateTaskRequest`. To pause/stop a task,
set `status` to `"paused"`; set it to `"active"` when you are ready to resume.

```bash
TASK_ID="..."
curl -sS -X PUT "${API}/tasks/${TASK_ID}" \
  -H 'Content-Type: application/json' \
  -d '{
    "status": "paused",
    "description": "Disabled during maintenance"
  }'
```

## Delete a Task

`DELETE /tasks/:taskId` permanently removes the record and its run history.

```bash
curl -sS -X DELETE "${API}/tasks/${TASK_ID}"
```

## Cancel a Running Task

`POST /tasks/:taskId/cancel` requests cancellation of the currently running task execution (if any).

```bash
TASK_ID="..."
curl -sS -X POST "${API}/tasks/${TASK_ID}/cancel" -H 'Content-Type: application/json' -d '{}'
```

## Record a Manual Run

`POST /tasks/:taskId/runs` lets you capture the result of a dry run or test session so the UI can
display it inside the Runs tab.

```bash
now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
curl -sS -X POST "${API}/tasks/${TASK_ID}/runs" \
  -H 'Content-Type: application/json' \
  -d '{
    "status": "succeeded",
    "startedAt": "'$now'",
    "finishedAt": "'$now'",
    "summary": "Manual verification from API docs",
    "triggerSnapshot": {
      "type": "time",
      "frequency": "daily",
      "nextRunAt": null
    },
    "actionSnapshot": {
      "tool": {
        "toolId": "p1_system_chat",
        "arguments": {
          "employeeId": "root-agent",
          "message": "Summarise my open Linear tickets."
        }
      }
    }
  }'
```

## Time-Based Trigger Fields

Time-based triggers use the following fields:

- `type`: must be `time`.
- `frequency`: `once`, `daily`, `weekly`, `monthly`, or `custom`.
- `startDate`: ISO `YYYY-MM-DD` date.
- `timeOfDay`: `HH:mm` in 24-hour format (omit if using custom cron).
- `timezone`: IANA timezone identifier (for example `America/Los_Angeles`).
- `daysOfWeek`: optional array of weekday indexes (`0` = Sunday) used when `frequency === 'weekly'`.
- `cronExpression`: optional when `frequency === 'custom'`.

Webhook triggers use:

- `type`: must be `webhook`.
- `eventType`: string key that incoming webhook payloads will match.

## Send a Webhook Event

Webhook triggers use a separate third-party integration endpoint. Payloads sent by
providers are visible to the provider and HTTPS termination; they do not use the
remote device end-to-end encrypted channel.

```
POST /integrations/webhooks/{eventType}
```

Send the API key as `X-API-Key` (or `Authorization: Bearer`). Tasks are matched by event type.
Previously configured `/remote-access/webhooks/{eventType}` URLs return `410`; update
provider webhook settings to the URL shown in the app.

## Tools in the App

- **Home → Build → Tools → Tasks (calendar icon)** launches the builder chat that scaffolds new
  task definitions.
- **Sidebar → Tasks** opens the dedicated management page where you can edit scheduling, manually
  record runs, or delete tasks.

Both surfaces call the same REST endpoints shown above, so you can mix UI-driven workflows with your
own scripts safely.
