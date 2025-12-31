async function runMcpExample() {
  const url = process.env.AGLIT_MCP_URL;
  if (!url) {
    return { skipped: true, reason: 'AGLIT_MCP_URL not set' };
  }

  let Client;
  let StreamableHTTPClientTransport;
  let SSEClientTransport;
  try {
    ({ Client } = await import('@modelcontextprotocol/sdk/client/index.js'));
    ({ StreamableHTTPClientTransport } =
      await import('@modelcontextprotocol/sdk/client/streamableHttp.js'));
    ({ SSEClientTransport } = await import('@modelcontextprotocol/sdk/client/sse.js'));
  } catch (err) {
    return { skipped: true, reason: `MCP SDK not available: ${err?.message ?? err}` };
  }

  const transportType = process.env.AGLIT_MCP_TRANSPORT ?? 'streamable_http';
  const headersRaw = process.env.AGLIT_MCP_HEADERS;
  let headers = undefined;
  if (headersRaw) {
    try {
      const parsed = JSON.parse(headersRaw);
      if (Array.isArray(parsed)) {
        headers = parsed.reduce((acc, entry) => {
          if (entry?.name && entry?.value) {
            acc[entry.name] = entry.value;
          }
          return acc;
        }, {});
      } else if (parsed && typeof parsed === 'object') {
        headers = parsed;
      }
    } catch (err) {
      return { skipped: true, reason: `Invalid AGLIT_MCP_HEADERS JSON: ${err?.message ?? err}` };
    }
  }

  const requestInit = headers ? { headers } : undefined;
  const transport =
    transportType === 'sse'
      ? new SSEClientTransport(new URL(url), { requestInit, eventSourceInit: requestInit })
      : new StreamableHTTPClientTransport(new URL(url), { requestInit });

  const client = new Client(
    { name: 'aglit-sdk-mcp-example', version: '1.0.0' },
    { capabilities: {} }
  );
  await client.connect(transport);

  try {
    const list = await client.listTools();
    const tools = list?.tools ?? [];
    const todoTool = tools.find(tool => tool.name === 'p1_system_todo');
    if (!todoTool) {
      return { skipped: true, reason: 'p1_system_todo not available via MCP' };
    }

    const result = await client.callTool({
      name: todoTool.name,
      arguments: {
        action: 'view',
        x_aglit_tool_reason: 'SDK example: MCP tool call',
      },
    });

    return { tools: tools.length, result };
  } finally {
    await client.close().catch(() => {});
  }
}

module.exports = { runMcpExample };
