import http from 'node:http';
import OpenAI from 'openai';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const PORT = Number(process.env.PROVIDER_SPI_PORT ?? 8080);
const openai = process.env.OPENAI_API_KEY ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY }) : null;

async function callMcp(request) {
  if (!request.mcp) return null;
  const headers = Object.fromEntries(
    (request.mcp.headers ?? []).map(entry => [entry.name, entry.value])
  );
  const requestInit = Object.keys(headers).length ? { headers } : undefined;
  let transport;
  if (request.mcp.transport === 'stdio') {
    if (!request.mcp.command) {
      return null;
    }
    transport = new StdioClientTransport({
      command: request.mcp.command,
      args: request.mcp.args ?? [],
      env: request.mcp.env ?? {},
      cwd: request.mcp.cwd,
    });
  } else if (request.mcp.transport === 'sse') {
    if (!request.mcp.url) {
      return null;
    }
    transport = new SSEClientTransport(new URL(request.mcp.url), {
      requestInit,
      eventSourceInit: requestInit,
    });
  } else {
    if (!request.mcp.url) {
      return null;
    }
    transport = new StreamableHTTPClientTransport(new URL(request.mcp.url), { requestInit });
  }
  const client = new Client({ name: 'provider-spi-example', version: '1.0.0' }, { capabilities: {} });
  await client.connect(transport);
  try {
    return await client.callTool({
      name: 'p1_system_todo',
      arguments: { action: 'view', x_aglit_ai_tool_reason: 'SPI example: MCP call' },
    });
  } finally {
    await client.close().catch(() => {});
  }
}

async function* createChat(request) {
  yield { type: 'thought', text: 'Calling MCP tool...' };
  await callMcp(request);

  if (!openai) {
    yield { type: 'thought', text: 'OPENAI_API_KEY not set; returning stub response.' };
    return;
  }

  try {
    const response = await openai.chat.completions.create({
      model: request.modelId ?? 'gpt-4o-mini',
      messages: [{ role: 'user', content: request.prompt ?? 'Hello from SPI example.' }],
    });

    const text = response.choices?.[0]?.message?.content ?? '';
    yield { type: 'thought', text };
  } catch (err) {
    yield { type: 'thought', text: `OpenAI error: ${err?.message ?? err}` };
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/createChat') {
    res.statusCode = 404;
    res.end();
    return;
  }

  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }

  const body = JSON.parse(Buffer.concat(chunks).toString('utf-8'));

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  for await (const event of createChat(body)) {
    res.write(`event: message\n`);
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  res.end();
});

server.listen(PORT, () => {
  console.log(`[provider-spi] listening on http://localhost:${PORT}`);
});
