# Tool Builder Documentation

## Overview

Use this reference whenever you create or edit tools inside the **Tools** workspace. Each tab below
captures a single lifecycle stage so you can copy/paste the appropriate cURL snippets.

### Common Concepts

- **Tool directory** – each tool lives in `<user-data>/tools/<tool-id>/` and contains a `main.sh`
  script that implements the tool logic. The `<user-data>` path is platform-dependent:
  - macOS: `~/Library/Application Support/Aglit AI/`
  - Linux: `~/.config/aglit-ai/`
  - Windows: `%APPDATA%\Aglit AI\`
- **Versioning** – the tool directory is a git repository. Every save in the UI commits a new
  version so you can inspect or roll back via the **Versions** tab. The backend uses the recorded
  commit SHA whenever tools are executed.
- **Schemas** – the **Input** and **Output** tabs capture JSON Schema definitions that are stored
  alongside the tool metadata. These schemas drive form rendering inside the Tool Test modal and
  ensure other agents know how to call the tool.
  - **inputSchema** – defines parameters the tool accepts. These appear as form fields in the Test
    modal and are passed as `arguments` during invocation.
  - **outputSchema** – defines the structure of the tool's return value. Agents use this to parse
    results and chain outputs into subsequent tool calls. The schema is validated at runtime when
    `result` is returned.
- **Security profiles** – browser profiles (`browserProfileId`) are recorded in `tool.security`.
  Terminal scripts execute through Codex inside the managed VM.
  Profile schemas are defined in `packages/types/schema/tool-schemas/system/profiles.yaml`.
- **File management** – the UI writes files through `/system/write-tool-file` and reads through
  `/system/read-tool-file`. Keep every file inside the tool directory; the backend rejects writes
  that try to escape that sandbox.
- **Execution API** – tools still execute via the MCP JSON-RPC format, but local calls happen
  through the IPC broker (`@aglit-ai/sdk` or another generated client) so there is never an
  unauthenticated HTTP endpoint exposed on loopback. Remote routes such as
  `/agents/{employeeId}/tools/execute` remain available behind the Remote Access proxies with 2FA,
  signing, and encryption.
- **Invoking other tools** – custom tools can invoke any other tool (browser, terminal, desktop
  app, etc.) via the execute API. Environment variables are automatically available in `main.sh`:
  - `AGLIT_EMPLOYEE_ID` – current agent ID
  - `AGLIT_SESSION_ID` – current session ID for log grouping
  - `AGLIT_SERVER_PORT` – Express server port
  - `AGLIT_API_URL` – full API base URL (e.g., `http://127.0.0.1:49117`)
  - `AGLIT_TOOL_ID` – the current tool's ID
  - `AGLIT_TOOL_DIR` – path to the tool directory
- **Live streams** – browser, terminal, and desktop tools automatically start live streams that
  appear in the UI. The API response includes stream metadata (`streamId`, `streamUrl`) that can
  be used to reference or display the stream.

### Available HTTP APIs

| Method & Path | Purpose |
| --- | --- |
| `GET /user/tools` | List first-party and custom tools. |
| `POST /user/tools` | Create a custom tool record. |
| `PUT /user/tools/:toolId` | Update metadata and schemas. |
| `DELETE /user/tools/:toolId?version=` | Remove a version or the entire tool directory. |
| `POST /system/write-tool-file` | Write `main.sh` or helper files. |
| `POST /system/read-tool-file` | Fetch existing implementation files. |
| `POST /agents/:employeeId/tools/execute` | Execute any tool via JSON-RPC (used by Tool Test). |

Set `SERVER_PORT` (or `PORT`) before starting the desktop app so every environment string passed to
providers, the MCP bridge, and cURL examples below points to the right Express server.

## API Reference

> **OpenAPI Spec:** `packages/types/schema/tools-api.openapi.yaml`
>
> The OpenAPI 3.1 spec is the source of truth for all tool APIs, schemas, and documentation.
> Use it to generate clients, validate requests, or browse the API interactively.

If you prefer an SDK over cURL, use `@aglit-ai/sdk` (TypeScript/JavaScript) or auto-generate a
client for many popular languages from the OpenAPI spec.

### Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/user/tools` | List all available tools |
| `POST` | `/user/tools` | Create a custom tool |
| `PUT` | `/user/tools/{toolId}` | Update tool metadata and schemas |
| `DELETE` | `/user/tools/{toolId}` | Delete tool or specific version |
| `POST` | `/agents/{employeeId}/tools/execute` | Execute tool via JSON-RPC |
| `POST` | `/system/write-tool-file` | Write implementation file |
| `POST` | `/system/read-tool-file` | Read implementation file |

### Schema Components

All schemas are defined in the OpenAPI spec under `components/schemas/`:

| Component | Description |
| --- | --- |
| `ToolInputSchema` | Parameters the tool accepts (form fields in Test modal) |
| `ToolOutputSchema` | Return value structure (agents parse this to chain outputs) |
| `ToolBody` | Implementation details (filePath, language, documentation) |
| `ToolSecurity` | Browser/terminal profile IDs for sandboxing |
| `ToolExecutionRequest` | JSON-RPC 2.0 request format |
| `ToolExecutionResponse` | JSON-RPC 2.0 response with `result` or `error` |

### Output Schema Patterns

The spec includes `x-output-schema-patterns` with examples for each tool type:

| Pattern | Section | Use Case |
| --- | --- | --- |
| Shell tools | `shellToolOutput` | File processing, API calls, data transformation |
| Browser tools | `browserToolOutput` | Navigation, JS execution, tab listing |
| Desktop apps | `desktopAppToolOutput` | View application, click/type actions |
| MCP tools | `mcpToolOutput` | Content blocks, database queries |

### JSON-RPC Response Format

Tool execution wraps your output in a JSON-RPC 2.0 response:

```json
{
  "jsonrpc": "2.0",
  "id": "request-id",
  "result": { /* fields matching your outputSchema */ }
}
```

See `ToolExecutionResponse` in the OpenAPI spec for full details and examples.

## Create Tool

```bash
SERVER_PORT=${SERVER_PORT:-49117}
API="http://127.0.0.1:${SERVER_PORT}"

CREATE_RESPONSE=$(curl -sS -X POST "${API}/user/tools" \
  -H "Content-Type: application/json" \
  -d '{
    "tool": {
      "name": "Docs Demo Tool",
      "description": "Echoes the provided text.",
      "categories": ["Shell"],
      "type": "script",
      "providerId": "custom",
      "inputSchema": {
        "type": "object",
        "properties": {
          "message": {
            "type": "string",
            "description": "Text to echo"
          }
        },
        "required": ["message"]
      },
      "outputSchema": {
        "type": "object",
        "properties": {
          "output": {
            "type": "string",
            "description": "The echoed message"
          },
          "length": {
            "type": "integer",
            "description": "Character count"
          }
        },
        "required": ["output"]
      },
      "body": {
        "kind": "code",
        "filePath": "main.sh",
        "language": "bash",
        "documentation": "Simple echo script"
      }
    },
    "testCases": []
  }')
TOOL_ID=$(echo "${CREATE_RESPONSE}" | jq -r '.id')
```

> After creating the metadata record, use `/system/write-tool-file` to upload `main.sh` or helpers
> into `<user-data>/tools/${TOOL_ID}/`.

## Update Tool

```bash
curl -sS -X PUT "${API}/user/tools/${TOOL_ID}" \
  -H "Content-Type: application/json" \
  -d '{
    "tool": {
      "id": "'"${TOOL_ID}"'",
      "name": "Docs Demo Tool",
      "description": "Echo and uppercase text.",
      "categories": ["Shell"],
      "type": "script",
      "providerId": "custom",
      "body": {
        "kind": "code",
        "filePath": "main.sh",
        "language": "bash",
        "documentation": "Simple echo script"
      }
    },
    "testCases": []
  }'
```

This PUT call commits a new tool version. Pair it with git-friendly file updates when the
implementation changes.

## Invoke Tool

Use the JSON-RPC endpoint that powers the Tool Test modal. The `context` object is optional, but
providing a `sessionId` keeps logs grouped.

```bash
# IPC config path is set automatically by the app; check your user data directory for ipc/sdk-ipc.json
node - <<'NODE'
const { executeTool } = require('@aglit-ai/sdk');

(async () => {
  const request = {
    jsonrpc: '2.0',
    id: 'docs-demo-run',
    params: {
      name: process.env.TOOL_ID || 'p1_system_todo',
      arguments: {
        message: 'Hello docs!',
        x_aglit_ai_tool_reason: 'Docs demo invocation',
      },
    },
    context: {
      sessionId: 'docs-demo-session',
      employeeId: 'root-agent',
    },
    _meta: {
      sessionId: 'docs-demo-session',
      conversationSessionId: 'docs-demo-session',
      stream: false,
    },
  };

  const response = await executeTool({
    employeeId: 'root-agent',
    request,
  });
  console.log(JSON.stringify(response, null, 2));
})().catch(error => {
  console.error(error);
  process.exit(1);
});
NODE
```

## Delete Tool

```bash
curl -sS -X DELETE "${API}/user/tools/${TOOL_ID}" >/dev/null
```

Append `?version=<n>` if you only want to remove a historical revision. Omitting `version` deletes
the entire tool directory and its git history.

> These snippets assume `jq` is installed for JSON parsing; replace those lines with manual parsing
> if you prefer another tool.

## Quick Navigation

- [Shell Tools](#shell-tools)
- [MCP Tools](#mcp-tools)

<!-- include:shell-tools.md -->

<!-- include:mcp-tools.md -->
