# MCP Tools

## Overview

MCP integrations let third-party providers expose their own tool catalogs. The desktop app launches
each provider CLI from the bundled `node_modules` tree (resolved at runtime via
`PathManager.resolveProviderCliPath()`) and streams JSON-RPC over stdio.

> **OpenAPI Reference:** `packages/types/schema/tools-api.openapi.yaml`
>
> See `x-output-schema-patterns/mcpToolOutput` for MCP-specific output examples including
> generic content blocks and database query patterns (Notion, Airtable, etc.).

**Bundled Provider CLIs:** Keep every provider dependency in `package.json` so Electron Builder
ships the full CLI (`dist-electron/desktop-app/node_modules/@provider/...`). There is no installer or
separate provider-modules staging step anymore—if a CLI is missing, reinstall dependencies in
the workspace or rebuild the bundle.

**STDIO Expectations:** Providers must emit pure JSON-RPC on stdout. Route logging to stderr or
`~/Library/Logs/@aglit-ai/desktop-app/mcp-stdio.log`. Set `AGLIT_ENABLE_MCP_FILE_LOG=1` if you need
file logging during debugging. Codex and Grok preserve that explicit opt-in; their default is off.
Optional capture stops before a write would exceed 10 MiB and never creates timestamped predecessors.
Concurrent writers skip a busy capture lock and always forward the full original stderr.
Existing older diagnostic files are preserved.

**Server Port:** Pass `SERVER_PORT` (or `PORT`) into each adapter so the MCP server can reach back to
the Express API:

```ts
const serverPort = process.env.SERVER_PORT || process.env.PORT || '49117';
env.SERVER_PORT = serverPort;
```

## Create

- Use the **Integrate** button in the MCP tab to register a provider. Supply OAuth details or an MCP
  HTTP endpoint as required.
- The same flow can run via the root agent:

```bash
SERVER_PORT=${SERVER_PORT:-49117}
API="http://127.0.0.1:${SERVER_PORT}"
INTEGRATE_RESPONSE=$(curl -sS -X POST "${API}/agents/root-agent/tools/execute" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": "mcp-docs-create",
    "params": {
      "name": "p1_system_integrate_with_mcp",
      "arguments": {
        "name": "Docs Demo MCP",
        "url": "https://mcp.example.com",
        "description": "Demo MCP server",
        "x_aglit_ai_tool_reason": "Docs demo MCP integration"
      }
    },
    "context": {
      "sessionId": "mcp-docs-session",
      "employeeId": "root-agent"
    },
    "_meta": {
      "sessionId": "mcp-docs-session",
      "conversationSessionId": "mcp-docs-session",
      "stream": false
    }
  }')
PROVIDER_ID=$(echo "${INTEGRATE_RESPONSE}" | jq -r '.result.content[0].text' | jq -r '.providerId')
```

- Once connected, the provider list (left column) shows core/custom providers and tool counts.

## Update

- Updating an MCP provider typically means re-running OAuth, refreshing credentials, or editing the
  provider entry stored via `FileStorageManager` (`<user-data>/mcp-providers.json`).
- Keep tool descriptions and schemas accurate, since they propagate directly into the Tool Test
  modal.
- You can also refresh the provider via HTTP:

```bash
curl -sS -X POST "${API}/tool-providers/${PROVIDER_ID}/reconnect" \
  -H "Content-Type: application/json"
```

## Invoke

- Selecting a provider shows every exposed tool. Click **Invoke** to open the Tool Test modal with
  the MCP schema preloaded.
- You can also curl the provider-specific endpoint once it is registered with our Express server.

## Delete

- Remove a provider from the MCP dialog or delete it via HTTP:

```bash
curl -sS -X DELETE "${API}/tool-providers/${PROVIDER_ID}" >/dev/null
```

- Removing the provider clears its tools from the explorer; agents will no longer see those MCP
  tools in their capability set.
