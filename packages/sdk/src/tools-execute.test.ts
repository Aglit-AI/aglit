import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { executeTool } from './tools-execute';

test('SDK tool calls inherit the chat session while explicit session scope wins', async () => {
  const requests: Array<Record<string, any>> = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"result":{"ok":true}}');
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-session-'));
  const previous = {
    baseUrl: process.env.AGLIT_SDK_HTTP_BASE_URL,
    configPath: process.env.AGLIT_SDK_IPC_CONFIG_PATH,
    sessionId: process.env.AGLIT_SESSION_ID,
  };
  fs.writeFileSync(
    path.join(tempDir, 'sdk-ipc.json'),
    JSON.stringify({ httpBaseUrl: `http://127.0.0.1:${address.port}`, token: 'test-token' })
  );
  process.env.AGLIT_SDK_HTTP_BASE_URL = `http://127.0.0.1:${address.port}`;
  process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(tempDir, 'sdk-ipc.json');
  process.env.AGLIT_SESSION_ID = 'chat-session';

  try {
    for (const explicitSessionId of [undefined, 'explicit-session']) {
      await executeTool({
        agentId: 'test-agent',
        request: {
          method: 'tools/call',
          params: {
            name: 'p1_todo',
            arguments: { action: 'list', x_aglit_ai_tool_reason: 'Check session propagation' },
          },
          ...(explicitSessionId ? { _meta: { sessionId: explicitSessionId } } : {}),
        },
      });
    }
    assert.deepEqual(
      requests.map(request => request._meta),
      [
        { sessionId: 'chat-session', conversationSessionId: 'chat-session' },
        { sessionId: 'explicit-session', conversationSessionId: 'explicit-session' },
      ]
    );
  } finally {
    for (const [key, value] of [
      ['AGLIT_SDK_HTTP_BASE_URL', previous.baseUrl],
      ['AGLIT_SDK_IPC_CONFIG_PATH', previous.configPath],
      ['AGLIT_SESSION_ID', previous.sessionId],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
