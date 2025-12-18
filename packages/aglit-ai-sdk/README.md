# `aglit-ai-sdk`

This package is the starting point for **OpenAPI-driven SDK generation** for Aglit AI:

- TypeScript/JavaScript helpers for calling the desktop API and executing tools
- A single place to source the OpenAPI specs used to generate clients for other languages

## TypeScript / JavaScript (runtime helpers)

```ts
import { createDesktopClient, executeTool } from 'aglit-ai-sdk';

const SERVER_PORT = process.env.SERVER_PORT ?? '49117';
const baseUrl = `http://127.0.0.1:${SERVER_PORT}`;

const desktop = createDesktopClient({ baseUrl });

// Example: list tasks (typed from OpenAPI)
const tasks = await desktop.GET('/tasks');
console.log(tasks.data?.tasks?.length);

// Example: execute a tool (JSON-RPC)
await executeTool({
  baseUrl,
  agentId: 'root-agent',
  request: {
    jsonrpc: '2.0',
    id: 'ci-step',
    params: {
      name: 'p1_terminal_run_command',
      arguments: {
        command: 'echo hello',
        x_aglit_ai_tool_reason: 'CI: sanity check',
      },
    },
    context: { sessionId: 'ci-session', agentId: 'root-agent' },
  },
});
```

## OpenAPI specs

The SDK resolves the current OpenAPI source files from `@aglit-ai/types`:

- Desktop API: `@aglit-ai/types/schema/api.openapi.yaml`
- Tool Builder API: `@aglit-ai/types/schema/tools-api.openapi.yaml`

Use them to generate clients for Python/Java/Rust/etc.

## Generate clients for other languages

The recommended approach is `openapi-generator` (supports many languages).

This package includes a small helper that prints (and optionally runs) the right command:

```bash
pnpm --filter aglit-ai-sdk run generate:clients -- --spec desktop --lang typescript-fetch --out ./generated/desktop-ts
pnpm --filter aglit-ai-sdk run generate:clients -- --spec tools --lang python --out ./generated/tools-py
```

To generate a curated set of popular languages for both specs:

```bash
# Prints commands (safe)
pnpm --filter aglit-ai-sdk run generate:all

# Actually runs generators (requires Docker by default)
pnpm --filter aglit-ai-sdk run generate:all -- --run
```

Common generators you may want:

- TypeScript: `typescript-fetch`, `typescript-axios`
- JavaScript: `javascript`, `javascript-axios`
- Python: `python`
- Java: `java`
- Rust: `rust`
- Go: `go`
- C#: `csharp`
