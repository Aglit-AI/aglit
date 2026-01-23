import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import type { CreateChatRequest, McpConnection, ToolDefinition } from './types';

const toHeaderRecord = (
  headers: Array<{ name: string; value: string }> | undefined
): Record<string, string> => {
  return Object.fromEntries((headers ?? []).map(entry => [entry.name, entry.value]));
};

export type McpClientHandle = {
  client: Client;
  close: () => Promise<void>;
  listTools: () => Promise<ToolDefinition[]>;
};

export const connectMcp = async (request: CreateChatRequest): Promise<McpClientHandle | null> => {
  const connection = request.mcp;
  if (!connection) return null;

  const transport = buildTransport(connection);
  if (!transport) return null;

  const client = new Client({ name: 'web-model-provider', version: '0.1.0' }, { capabilities: {} });
  await client.connect(transport);

  return {
    client,
    close: async () => {
      await client.close().catch(() => undefined);
    },
    listTools: async () => {
      const response = await client.listTools();
      return response.tools.map(tool => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as Record<string, unknown> | undefined,
      }));
    },
  };
};

const buildTransport = (connection: McpConnection) => {
  const headers = toHeaderRecord(connection.headers);
  const requestInit = Object.keys(headers).length > 0 ? { headers } : undefined;

  if (connection.transport === 'stdio') {
    if (!connection.command) {
      return null;
    }
    return new StdioClientTransport({
      command: connection.command,
      args: connection.args ?? [],
      env: connection.env ?? {},
      cwd: connection.cwd,
    });
  }

  if (!connection.url) {
    return null;
  }

  if (connection.transport === 'sse') {
    return new SSEClientTransport(new URL(connection.url), {
      requestInit,
      eventSourceInit: requestInit as any,
    });
  }

  return new StreamableHTTPClientTransport(new URL(connection.url), { requestInit });
};
