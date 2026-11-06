# Shell Tools

## Overview

Shell tools execute `main.sh` (or another script) inside the agent's sandbox. Use them for
deterministic CLI automation, orchestration, or glue code between other tools.

> **OpenAPI Reference:** `packages/types/schema/tools-api.openapi.yaml`
>
> See `components/schemas/ToolBody` for implementation fields and `x-output-schema-patterns/shellToolOutput`
> for output schema examples (file processing, API calls, data transformation).

Key configuration fields:

| Field | Description |
| --- | --- |
| `type` | Must be `"script"` for shell tools |
| `body.kind` | Must be `"code"` |
| `body.filePath` | Entry point script (default: `main.sh`) |
| `body.language` | Script language: `bash`, `python`, `node`, `sh`, `zsh` |
| `inputSchema` | Parameters (see `ToolInputSchema` in OpenAPI spec) |
| `outputSchema` | Return value structure (see `shellToolOutput` examples in OpenAPI spec) |

Scripts run directly through Codex in the managed VM; terminal profile selection is retired.
Use `set -euo pipefail` at the top of every script.

## Create

1. Use the **Shell Script** toggle so `main.sh` is the entry point (`<user-data>/tools/<tool-id>`).
2. Describe dependencies in the Details tab (brew packages, AWS CLI, etc.).
3. Define an Input schema to drive prompts.

### Input Schema Example

```json
{
  "type": "object",
  "properties": {
    "bucket": { "type": "string", "description": "S3 bucket name" },
    "days": { "type": "integer", "minimum": 1, "description": "Retention window" }
  },
  "required": ["bucket"]
}
```

### Create via cURL

```bash
SERVER_PORT=${SERVER_PORT:-49117}
API="http://127.0.0.1:${SERVER_PORT}"
CREATE_RESPONSE=$(curl -sS -X POST "${API}/user/tools" \
  -H "Content-Type: application/json" \
  -d '{
    "tool": {
      "name": "Shell Docs Demo",
      "description": "Archives logs to S3.",
      "categories": ["Shell"],
      "type": "script",
      "providerId": "custom",
      "body": {
        "kind": "code",
        "filePath": "main.sh",
        "language": "bash",
        "documentation": "Uploads recent logs to S3."
      },
      "security": {}
    },
    "testCases": []
  }')
TOOL_ID=$(echo "${CREATE_RESPONSE}" | jq -r '.id')
```

5. Use `/system/write-tool-file` to upload the script and set `makeExecutable: true` so the file can
   run inside the sandbox.

## Update

- Edit `main.sh` via the UI or external editor. Keep logic idempotent and guard for missing inputs.
- Use helper scripts (e.g., `scripts/cleanup.sh`) by changing the Implementation File Path field.
- Update schemas whenever arguments or outputs change.
- Save to record a new git commit for the tool or run:

### Update via cURL

```bash
curl -sS -X PUT "${API}/user/tools/${TOOL_ID}" \
  -H "Content-Type: application/json" \
  -d '{
    "tool": {
      "id": "'"${TOOL_ID}"'",
      "name": "Shell Docs Demo",
      "description": "Archives and compresses logs.",
      "categories": ["Shell"],
      "type": "script",
      "providerId": "custom",
      "inputSchema": {
        "type": "object",
        "properties": {
          "bucket": { "type": "string" },
          "days": { "type": "integer", "minimum": 1 }
        },
        "required": ["bucket"]
      },
      "body": {
        "kind": "code",
        "filePath": "main.sh",
        "language": "bash",
        "documentation": "Updated workflow"
      },
      "security": {}
    },
    "testCases": []
  }'
```

## Invoke

Scripts can call other tools via the same JSON-RPC endpoint used in the Tool Test modal:

### Invoke Tool

```bash
SERVER_PORT=${SERVER_PORT:-49117}
API="http://127.0.0.1:${SERVER_PORT}"
curl -sS -X POST "${API}/agents/root-agent/tools/execute" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": "shell-docs-run",
    "params": {
      "name": "'"${TOOL_ID}"'",
      "arguments": {
        "bucket": "example",
        "days": 7,
        "x_aglit_ai_tool_reason": "Docs demo shell run"
      }
    },
    "context": {
      "sessionId": "shell-docs-session",
      "employeeId": "root-agent"
    },
    "_meta": {
      "sessionId": "shell-docs-session",
      "conversationSessionId": "shell-docs-session",
      "stream": false
    }
  }'
```

The same request can be issued inside `main.sh` to chain other tools mid-script.

## Invoking Other Tools from main.sh

Custom tools can invoke **any** other tool (browser, terminal, desktop app, etc.) via the execute API.
Environment variables are automatically available inside `main.sh`:

| Variable | Description |
| --- | --- |
| `AGLIT_EMPLOYEE_ID` | The agent executing the tool (e.g., `root-agent`) |
| `AGLIT_SESSION_ID` | Current session identifier for grouping logs |
| `AGLIT_SERVER_PORT` | Express server port (e.g., `49117`) |
| `AGLIT_API_URL` | Full API base URL (e.g., `http://127.0.0.1:49117`) |
| `AGLIT_TOOL_ID` | The current tool's ID |
| `AGLIT_TOOL_DIR` | Path to the tool directory (`<user-data>/tools/<tool-id>/`) |

### Invoke a Browser Tool

```bash
#!/bin/bash
set -euo pipefail

# Navigate to a URL using the browser session tool
RESPONSE=$(curl -sS -X POST "${AGLIT_API_URL}/agents/${AGLIT_EMPLOYEE_ID}/tools/execute" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": "nav-1",
    "params": {
      "name": "p1_browser",
      "arguments": {
        "action": "navigate",
        "url": "https://example.com",
        "x_aglit_ai_tool_reason": "Opening example page"
      }
    },
    "context": {
      "sessionId": "'"${AGLIT_SESSION_ID}"'",
      "employeeId": "'"${AGLIT_EMPLOYEE_ID}"'"
    },
    "_meta": {
      "sessionId": "'"${AGLIT_SESSION_ID}"'"
    }
  }')

# Parse the response
BROWSER_ID=$(echo "$RESPONSE" | jq -r '.result.windowId // empty')
echo "Browser session started: $BROWSER_ID"
```

### API Response Format

Tool execution returns a JSON-RPC response with the tool's result:

```json
{
  "jsonrpc": "2.0",
  "id": "nav-1",
  "result": {
    "browserId": "default",
    "url": "https://example.com",
    "title": "Example Domain",
    "capturePath": "/path/to/captures/...",
    "screenshotPath": "/path/to/screenshot.png"
  }
}
```

The `result` object contains tool-specific fields. Common fields include:
- **Browser tools**: `browserId`, `url`, `title`, `capturePath`, `screenshotPath`, `traceZipPath`
- **Terminal tools**: `terminalId`, `output`, `exitCode`
- **Desktop tools**: `windowId`, `bundleId`, `screenshotPath`

### Live Streams

Many tools automatically start **live streams** that appear in the UI:
- **Browser tools** (`p1_browser` action=navigate, `p1_desktop` action=click, etc.) start a browser live stream
- **Terminal tools** (`p1_terminal`) start a terminal live stream
- **Desktop tools** (`p1_desktop` action=view, `p1_desktop` action=click) start a desktop live stream

The response may include stream metadata:
```json
{
  "result": {
    "browserId": "default",
    "streamId": "browser-stream-abc123",
    "streamUrl": "ws://127.0.0.1:49117/streams/browser-stream-abc123"
  }
}
```

Use `streamId` to reference the stream in subsequent calls or to display it in custom UIs.

## Delete

- Delete versions from the **Versions** tab or issue `DELETE /user/tools/:toolId`.

### Delete via cURL

```bash
curl -sS -X DELETE "${API}/user/tools/${TOOL_ID}" >/dev/null
```

- Provide `?version=<n>` to remove a specific revision while retaining the rest of the history.

## Checklist

- Validate inputs (`if [[ -z "${VAR}" ]]; then ... fi`).
- Keep secrets outside the repo and prefer environment variables.
- Log to stderr; reserve stdout for machine-readable responses.
- Document prerequisites in the Details tab (brew installs, AWS creds, etc.).
