import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { executeTool } from './tools-execute';
import { callLocalSdk, createLocalFetch } from './local-client';

test('SDK cancellation closes a stalled HTTP request without replaying a mutation', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-cancellation-'));
  const previous = process.env.AGLIT_SDK_IPC_CONFIG_PATH;
  const transport = process.env.AGLIT_SDK_TRANSPORT;
  const server = http.createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const configPath = path.join(directory, 'sdk-ipc.json');
  fs.writeFileSync(
    configPath,
    JSON.stringify({ httpBaseUrl: baseUrl, token: 'test-token', httpFallbackDisabled: true })
  );
  process.env.AGLIT_SDK_IPC_CONFIG_PATH = configPath;
  process.env.AGLIT_SDK_TRANSPORT = 'http';
  try {
    for (const mode of ['tool', 'client', 'fetch'] as const) {
      let requests = 0;
      let observed!: () => void;
      let closed!: () => void;
      const received = new Promise<void>(resolve => {
        observed = resolve;
      });
      const disconnected = new Promise<void>(resolve => {
        closed = resolve;
      });
      const onRequest = (request: http.IncomingMessage, response: http.ServerResponse) => {
        requests += 1;
        request.resume();
        response.once('close', closed);
        observed(); // Deliberately keep headers pending, as in the reported runtime stall.
      };
      server.on('request', onRequest);
      const controller = new AbortController();
      const reason = new Error('cancel exact stalled request');
      const pending =
        mode === 'tool'
          ? executeTool({
              agentId: 'test-agent',
              signal: controller.signal,
              request: {
                method: 'tools/call',
                _meta: { requestedToolExecutionId: 'original-execution' },
                params: {
                  name: 'p1_task',
                  arguments: { action: 'continue', x_aglit_ai_tool_reason: 'Test cancellation' },
                },
              },
            })
          : mode === 'client'
            ? callLocalSdk({
                method: 'POST',
                path: '/agents/test/tools/execute',
                body: {},
                signal: controller.signal,
              })
            : createLocalFetch()(`${baseUrl}/agents/test/tools/execute`, {
                method: 'POST',
                body: '{}',
                signal: controller.signal,
              });
      const rejection = assert.rejects(pending, error => error === reason);
      await received;
      controller.abort(reason);
      await rejection;
      await Promise.race([
        disconnected,
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => reject(new Error('Cancelled socket stayed open')), 1000);
          disconnected.finally(() => clearTimeout(timer));
        }),
      ]);
      assert.equal(requests, 1, `${mode} must not replay an accepted mutation`);
      server.off('request', onRequest);
    }
    const controller = new AbortController();
    controller.abort(new Error('cancelled before dispatch'));
    await assert.rejects(
      executeTool({
        agentId: 'test-agent',
        signal: controller.signal,
        request: {
          method: 'tools/call',
          params: {
            name: 'p1_task',
            arguments: { action: 'run', x_aglit_ai_tool_reason: 'Test pre-dispatch cancellation' },
          },
        },
      }),
      /cancelled before dispatch/
    );
  } finally {
    if (previous === undefined) delete process.env.AGLIT_SDK_IPC_CONFIG_PATH;
    else process.env.AGLIT_SDK_IPC_CONFIG_PATH = previous;
    if (transport === undefined) delete process.env.AGLIT_SDK_TRANSPORT;
    else process.env.AGLIT_SDK_TRANSPORT = transport;
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
