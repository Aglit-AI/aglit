# `@aglit-ai/sdk`

MIT-licensed SDK for building against the Aglit AI desktop API and tool runtime. It bundles runtime helpers plus the OpenAPI sources used for generating clients in other languages.

- Requires the Aglit AI desktop app/API running locally (set `SERVER_PORT`/`PORT`/`AGLIT_DESKTOP_BASE_URL` as needed).
- Type-safe `fetch` wrapper for the desktop API
- JSON-RPC tool executor with a required `x_aglit_tool_reason`
- OpenAPI specs for Desktop + Tool Builder + Provider SPI APIs
- Client generation helpers for other languages

> You must have the Aglit AI desktop app/API running locally (localhost). Set `SERVER_PORT`/`PORT`/`AGLIT_DESKTOP_BASE_URL` as needed.

## Install (TypeScript/JavaScript)

```bash
pnpm add @aglit-ai/sdk
# or: npm install @aglit-ai/sdk
```

## Install generated SDKs (all languages)

From the repo root, you can install any generated client locally:

```bash
# JavaScript (tools)
npm install ./packages/sdk/javascript/generated/tools

# Python (tools)
pip install ./packages/sdk/python/generated/tools

# Java (tools) - Gradle
cd ./packages/sdk/java/generated/tools && ./gradlew publishToMavenLocal

# Go (tools)
cd ./packages/sdk/go/generated/tools && go mod tidy

# Ruby (tools)
cd ./packages/sdk/ruby/generated/tools && gem build openapi_client.gemspec && gem install ./openapi_client-1.0.0.gem

# Rust (tools) - add to Cargo.toml
# openapi = { path = "./packages/sdk/rust/generated/tools" }

# Scala (tools) - sbt
# add to build.sbt: lazy val openapi = project.in(file("packages/sdk/scala/generated/tools"))

# C++ (tools) - CMake
# cmake -S ./packages/sdk/cpp/generated/tools -B ./packages/sdk/cpp/generated/tools/build
# cmake --build ./packages/sdk/cpp/generated/tools/build

# TypeScript Provider SPI (custom provider API types)
pnpm add ./packages/sdk/provider-spi/typescript
```

Each generated client includes a README with language-specific install and usage steps.

## Quick start

```ts
import { createDesktopClient, executeTool } from '@aglit-ai/sdk';

const SERVER_PORT = process.env.SERVER_PORT ?? '49117';
const baseUrl = `http://127.0.0.1:${SERVER_PORT}`;
const agentId = 'root-agent';

const desktop = createDesktopClient({ baseUrl });

// Call REST endpoints (typed from OpenAPI)
const tasks = await desktop.GET('/tasks');
console.log(tasks.data?.tasks?.length);

// Execute tools via IPC (requires x_aglit_tool_reason)
const response = await executeTool({
  agentId,
  request: {
    jsonrpc: '2.0',
    id: 'sdk-run-terminal',
    params: {
      name: 'p1_terminal_session',
      arguments: {
        action: 'open',
        x_aglit_tool_reason: 'SDK example: open terminal via IPC',
      },
    },
    context: {
      sessionId: `sdk-terminal-${Date.now()}`,
      agentId,
    },
  },
});
console.log('tool response', response.data?.result);
```

## IPC tool execution

Local tool execution runs over the IPC broker so there is no unauthenticated HTTP surface on loopback.
If you store the IPC configuration somewhere custom, set `AGLIT_SDK_IPC_CONFIG_PATH` accordingly (default:
`<user-data>/ipc/sdk-ipc.json`, where `<user-data>` is `~/Library/Application Support/Aglit AI/` on macOS).

On macOS, the SDK routes requests through a signed helper into an XPC broker. The broker only accepts
requests from trusted apps and will prompt in the desktop app if a new app requests access. The socket
endpoint is never written to disk. For local development, set `AGLIT_SDK_XPC_ONLY=0` to keep the legacy
socket config.

```bash
# IPC config path is set automatically by the app; check your user data directory for ipc/sdk-ipc.json
node - <<'NODE'
const { executeTool } = require('@aglit-ai/sdk');

(async () => {
  const response = await executeTool({
    agentId: 'root-agent',
    request: {
      jsonrpc: '2.0',
      id: 'sdk-ipc-example',
      params: {
        name: 'p1_system_todo',
        arguments: {
          action: 'list',
          x_aglit_tool_reason: 'SDK IPC example: list todos',
        },
      },
      context: {
        agentId: 'root-agent',
        sessionId: 'sdk-ipc-session',
      },
    },
  });
  console.log(JSON.stringify(response, null, 2));
})();
NODE
```

Always include `x_aglit_tool_reason` and pass structured arguments rather than raw shell strings. The IPC broker
also enforces the same tool policies you see in the UI, including approval flows and logging.

## Prefer SDK examples for automation

The SDK ships ready-to-run examples for common automation surfaces. Always include `x_aglit_tool_reason` to explain why the tool is being called.

### Terminal commands

```ts
await executeTool({
  baseUrl,
  agentId: 'root-agent',
  request: {
    jsonrpc: '2.0',
    id: 'open-terminal',
    params: {
      name: 'p1_terminal_session',
      arguments: {
        action: 'open',
        x_aglit_tool_reason: 'SDK example: open terminal',
        x_aglit_tool_reason: 'SDK example: open terminal',
      },
    },
    context: { sessionId: 'sdk-shell', agentId: 'root-agent' },
  },
});

// Create a chat (root agent) with the REST client
const chat = await desktop.POST('/chats', {
  body: {
    agentId: 'root-agent',
    initialText: 'Say hello from the SDK',
  },
});
console.log('chat id', chat.data?.chat?.id);

await executeTool({
  baseUrl,
  agentId: 'root-agent',
  request: {
    jsonrpc: '2.0',
    id: 'type-ls',
    params: {
      name: 'p1_terminal_session',
      arguments: {
        action: 'type',
        windowId: '<window-id-from-open>',
        text: 'ls -la /tmp',
        submit_command: true,
        x_aglit_tool_reason: 'SDK example: list temp files',
        x_aglit_tool_reason: 'SDK example: list temp files',
      },
    },
    context: { sessionId: 'sdk-shell', agentId: 'root-agent' },
  },
});
```

### Browser automation

```ts
// Navigate first
const nav = await executeTool({
  baseUrl,
  agentId: 'root-agent',
  request: {
    jsonrpc: '2.0',
    id: 'browser-nav',
    params: {
      name: 'p1_browser_session',
      arguments: {
        operation: 'navigate',
        url: 'https://example.com',
        x_aglit_tool_reason: 'SDK example: warm up page',
      },
    },
    context: { sessionId: 'sdk-browser', agentId: 'root-agent' },
  },
});

const windowId = (nav.data?.result as any)?.windowId as string;

// Inject JavaScript in that session
await executeTool({
  baseUrl,
  agentId: 'root-agent',
  request: {
    jsonrpc: '2.0',
    id: 'browser-js',
    params: {
      name: 'p1_browser_action',
      arguments: {
        operation: 'execute_javascript',
        windowId,
        code: 'document.title',
        x_aglit_tool_reason: 'SDK example: read page title',
      },
    },
    context: { sessionId: 'sdk-browser', agentId: 'root-agent' },
  },
});
```

### Office app automations (macOS)

```ts
await executeTool({
  baseUrl,
  agentId: 'root-agent',
  request: {
    jsonrpc: '2.0',
    id: 'app-01',
    params: {
      name: 'p1_office',
      arguments: {
        tool: 'app',
        app: 'calendar',
        action: 'list',
        x_aglit_tool_reason: 'SDK example: list calendar events',
      },
    },
    context: { sessionId: 'sdk-app', agentId: 'root-agent' },
  },
});
```

### Create chat sessions via tool execution

```ts
import { createChat } from '@aglit-ai/sdk';

const { data } = await createChat({
  baseUrl,
  executorAgentId: 'root-agent',
  targetAgentId: 'root-agent',
  initialText: 'Summarize yesterday’s errors',
  x_aglit_tool_reason: 'SDK example: create a chat programmatically',
});
```

## Run the bundled examples

Make sure the desktop app/API is running locally, then:

```bash
pnpm --filter @aglit-ai/sdk run build        # if you haven’t built yet
pnpm --filter @aglit-ai/sdk run test:examples
```

Configure via environment:
- `AGLIT_DESKTOP_BASE_URL` (overrides host/port)
- `SERVER_PORT` or `PORT` (default 49117 prod; 49217 for local dev)
- `AGLIT_AGENT_ID` (default `root-agent`)
- `OPENAI_API_KEY` (optional; enables the OpenAI SDK example)
- `OPENAI_MODEL` (optional; defaults to `gpt-4o-mini`)
- `AGLIT_MCP_URL` (optional; enables the MCP example)
- `AGLIT_MCP_TRANSPORT` (optional; `streamable_http` or `sse`, defaults to `streamable_http`)
- `AGLIT_MCP_HEADERS` (optional; JSON object or array of `{name,value}` for MCP auth headers)

## OpenAPI specs

The SDK resolves the current OpenAPI source files from `@aglit-ai/types`:

- Desktop API: `@aglit-ai/types/schema/api.openapi.yaml`
- Tool Builder API: `@aglit-ai/types/schema/tools-api.openapi.yaml`
- Provider SPI API: `@aglit-ai/types/schema/provider-spi.openapi.yaml`

Use them to generate clients for Python/Java/Rust/etc.

## Generate clients for other languages

The recommended approach is `openapi-generator` (supports many languages).

This package includes a small helper that prints (and optionally runs) the right command:

```bash
pnpm --filter @aglit-ai/sdk run generate:clients -- --spec desktop --lang typescript-fetch --out ./generated/desktop-ts
pnpm --filter @aglit-ai/sdk run generate:clients -- --spec tools --lang python --out ./generated/tools-py
pnpm --filter @aglit-ai/sdk run generate:clients -- --spec provider-spi --lang typescript-fetch --out ./generated/provider-spi-ts
```

To generate a curated set of popular languages for all specs (TypeScript, Python, Java, Rust, C++ scaffolds under `packages/sdk/*`):

```bash
# Prints commands (safe)
pnpm --filter @aglit-ai/sdk run generate:languages

# Actually runs generators (requires Docker by default)
pnpm --filter @aglit-ai/sdk run generate:languages -- --run
```

Common generators you may want:

- TypeScript: `typescript-fetch`, `typescript-axios`
- JavaScript: `javascript`, `javascript-axios`
- Python: `python`
- Java: `java`
- Rust: `rust`
- Go: `go`
- C#: `csharp`
