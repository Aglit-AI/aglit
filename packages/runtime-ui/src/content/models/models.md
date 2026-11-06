# Model Providers (SPI)

This guide describes the Provider SPI used by custom model providers, plus example implementations.

This documentation is generated from the OpenAPI source of truth:
- `@aglit-ai/types/schema/provider-spi.openapi.yaml`

The TypeScript SPI package is generated under the SDK:
- `packages/sdk/provider-spi/typescript`

## OpenAPI (Provider SPI)

The Provider SPI exposes a single endpoint:

```
POST /v1/createChat
```

Response format:
- HTTP transport: `text/event-stream` (SSE). Each `data:` line is JSON.
- STDIO transport: write one JSON object per line to stdout.

The JSON payload for streaming uses `ChatStreamEvent` and currently only requires:

```json
{ "type": "thought", "text": "..." }
```

The request payload is `CreateChatRequest` and includes:
- `employeeId`, `sessionId`, `providerId`, `modelId`, `prompt`
- Optional `imageAttachment` (path/url/base64 + mimeType)
- Optional `mcp` connection details (URL, transport, headers)

MCP integration:
- The provider is responsible for invoking MCP tools.
- Aglit passes MCP connection details via the `mcp` field.

## Example: HTTP (SSE) Provider (TypeScript)

```ts
import http from 'node:http';
import type { ProviderSpi, CreateChatRequest, ChatStreamEvent } from '@aglit-ai/provider-spi-typescript';

class ExampleProvider implements ProviderSpi {
  async *createChat(request: CreateChatRequest): AsyncIterable<ChatStreamEvent> {
    yield { type: 'thought', text: `Prompt: ${request.prompt}` };
  }
}

const provider = new ExampleProvider();

const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/createChat') {
    res.statusCode = 404;
    res.end();
    return;
  }

  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as CreateChatRequest;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  for await (const event of provider.createChat(body)) {
    res.write(`event: message\n`);
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  res.end();
});

server.listen(8080);
```

## Example: STDIO Provider (TypeScript)

```ts
import readline from 'node:readline';
import type { ProviderSpi, CreateChatRequest, ChatStreamEvent } from '@aglit-ai/provider-spi-typescript';

class ExampleProvider implements ProviderSpi {
  async *createChat(request: CreateChatRequest): AsyncIterable<ChatStreamEvent> {
    yield { type: 'thought', text: `Prompt: ${request.prompt}` };
  }
}

const provider = new ExampleProvider();
const rl = readline.createInterface({ input: process.stdin });

rl.on('line', async line => {
  const request = JSON.parse(line) as CreateChatRequest;
  for await (const event of provider.createChat(request)) {
    process.stdout.write(`${JSON.stringify(event)}\n`);
  }
});
```

## Example: MCP Tool Call (TypeScript)

```ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CreateChatRequest } from '@aglit-ai/provider-spi-typescript';

async function callMcpTool(request: CreateChatRequest) {
  if (!request.mcp) return;
  const transport = new StreamableHTTPClientTransport(new URL(request.mcp.url), {
    requestInit: {
      headers: Object.fromEntries(
        (request.mcp.headers ?? []).map(entry => [entry.name, entry.value])
      ),
    },
  });
  const client = new Client({ name: 'provider-mcp', version: '1.0.0' }, { capabilities: {} });
  await client.connect(transport);
  try {
    await client.callTool({
      name: 'p1_todo',
      arguments: { action: 'view', x_aglit_ai_tool_reason: 'SPI: MCP tool call' },
    });
  } finally {
    await client.close();
  }
}
```

## Example: OpenAI Provider + MCP (TypeScript)

```ts
import http from 'node:http';
import OpenAI from 'openai';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type {
  CreateChatRequest,
  ChatStreamEvent,
  ProviderSpi,
} from '@aglit-ai/provider-spi-typescript';

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

async function callMcp(request: CreateChatRequest) {
  if (!request.mcp) return null;
  const transport = new StreamableHTTPClientTransport(new URL(request.mcp.url), {
    requestInit: {
      headers: Object.fromEntries(
        (request.mcp.headers ?? []).map(entry => [entry.name, entry.value])
      ),
    },
  });
  const client = new Client({ name: 'provider-mcp', version: '1.0.0' }, { capabilities: {} });
  await client.connect(transport);
  try {
    return await client.callTool({
      name: 'p1_todo',
      arguments: { action: 'view', x_aglit_ai_tool_reason: 'SPI: MCP tool call' },
    });
  } finally {
    await client.close();
  }
}

class OpenAIProvider implements ProviderSpi {
  async *createChat(request: CreateChatRequest): AsyncIterable<ChatStreamEvent> {
    yield { type: 'thought', text: 'Calling MCP...' };
    await callMcp(request);

    const response = await openai.chat.completions.create({
      model: request.modelId,
      messages: [{ role: 'user', content: request.prompt }],
    });

    const text = response.choices?.[0]?.message?.content ?? '';
    yield { type: 'thought', text };
  }
}

const provider = new OpenAIProvider();

const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/createChat') {
    res.statusCode = 404;
    res.end();
    return;
  }

  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as CreateChatRequest;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  for await (const event of provider.createChat(body)) {
    res.write(`event: message\n`);
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  res.end();
});

server.listen(8080);
```
