## @aglit-ai/provider-spi-typescript

TypeScript SPI package for implementing custom model providers that Aglit can call.

### Spec source

The OpenAPI source lives at `@aglit-ai/types/schema/provider-spi.openapi.yaml`.

### Contract

- Providers implement `POST /v1/createChat` and return a `text/event-stream`.
- Each SSE `data:` line is a JSON `ChatStreamEvent` (currently only `type: "thought"` is required).
- If registered with `transport.type = "stdio"`, Aglit starts the process and:
  - Sends a single JSON `CreateChatRequest` on stdin.
  - Expects one JSON `ChatStreamEvent` per stdout line.
- Providers are responsible for invoking MCP tools using the `mcp` connection details included in the request.

### Install

```bash
npm install @aglit-ai/provider-spi-typescript
# or: pnpm add @aglit-ai/provider-spi-typescript
```

### Example (SSE server)

```ts
import type { ProviderSpi, CreateChatRequest, ChatStreamEvent } from '@aglit-ai/provider-spi-typescript';

class MyProvider implements ProviderSpi {
  async *createChat(request: CreateChatRequest): AsyncIterable<ChatStreamEvent> {
    yield { type: 'thought', text: `Processing prompt: ${request.prompt}` };
  }
}
```

### Example (STDIO output)

```text
{"type":"thought","text":"Starting reasoning..."}
{"type":"thought","text":"Calling MCP tools as needed..."}
```

### Local example server

There is a runnable example server in:

- `packages/sdk/provider-spi/typescript/examples/server.mjs`

Run:

```bash
OPENAI_API_KEY=your_key node packages/sdk/provider-spi/typescript/examples/server.mjs
```
