import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Exercise the actual bundled bridge and embedded SDK against a stalled localhost backend.
test('bundled MCP releases a stalled mutation, stays usable, and preserves approval waits', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-mcp-transport-'));
  const configPath = path.join(directory, 'sdk-ipc.json');
  let mutationCount = 0;
  let gatewayMutationCount = 0;
  let resetMutationCount = 0;
  let markMutationStarted!: () => void;
  const mutationStarted = new Promise<void>(resolve => {
    markMutationStarted = resolve;
  });
  let disconnected = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const json = (response: http.ServerResponse, value: unknown) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(value));
  };
  const server = http.createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://localhost');
    if (url.pathname === '/health')
      return json(response, {
        status: 'ok',
        server: 'deploy-supervisor',
        activeGenerationId: 'test-generation',
      });
    if (url.pathname === '/system/settings')
      return json(response, { settings: { toolApprovalMode: 'none' } });
    if (url.pathname === '/user/tools') return json(response, { tools: [] });
    if (url.pathname.endsWith('/tools/execute')) {
      let body = '';
      request.on('data', chunk => {
        body += chunk;
      });
      request.on('end', () => {
        const call = JSON.parse(body);
        const args = call.params.arguments;
        if (args.action === 'continue') {
          mutationCount += 1;
          markMutationStarted();
          response.once('close', () => {
            disconnected = true;
          });
          return; // The exact reported failure: request accepted by the socket, no headers.
        }
        if (args.action === 'update') {
          gatewayMutationCount += 1;
          response.writeHead(504, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ message: 'simulated gateway response loss' }));
          return;
        }
        if (args.action === 'resume') {
          resetMutationCount += 1;
          response.destroy();
          return;
        }
        const result = {
          result: { content: [{ type: 'text', text: 'runtime remains usable' }], isError: false },
        };
        if (args.x_aglit_ai_risk_score > 75) {
          const timer = setTimeout(() => {
            timers.delete(timer);
            json(response, result);
          }, 1150);
          timers.add(timer);
          return;
        }
        return json(response, result);
      });
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  fs.writeFileSync(
    configPath,
    JSON.stringify({ httpBaseUrl: origin, token: 'test-token', httpFallbackDisabled: true })
  );
  const bundle = path.resolve(
    __dirname,
    '../../packages/desktop-app/dist-electron/desktop-app/standalone/mcp-stdio-server.js'
  );
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bundle, '--agent-id', 'root-agent', '--session-id', 'transport-deadline-test'],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      SERVER_HOST: '127.0.0.1',
      SERVER_PORT: String(address.port),
      AGLIT_RUNTIME_SUPERVISOR_PORT: String(address.port),
      AGLIT_SDK_HTTP_BASE_URL: origin,
      AGLIT_USER_DATA_PATH: directory,
      AGLIT_SDK_IPC_CONFIG_PATH: configPath,
      AGLIT_SDK_TRANSPORT: 'http',
      AGLIT_MCP_SDK_TRANSPORT_WATCHDOG_MS: '1000',
      AGLIT_ENABLE_MCP_FILE_LOG: '0',
      AGLIT_AGENT_CONFIG: JSON.stringify({
        displayName: 'Transport Test',
        toolIds: ['p1_task', 'p1_system'],
      }),
    },
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', chunk => {
    stderr += String(chunk);
  });
  const client = new Client({ name: 'transport-deadline-test', version: '1.0.0' });
  try {
    await client.connect(transport, { timeout: 15_000 });
    const started = Date.now();
    let stalledSettled = false;
    const stalled = client
      .callTool({
        name: 'p1_task',
        arguments: {
          action: 'continue',
          task_id: 'original-task',
          objective: 'Test deadline',
          x_aglit_ai_tool_reason: 'Verify transport cancellation',
          x_aglit_ai_risk_score: 0,
        },
      })
      .then(result => {
        stalledSettled = true;
        return result;
      });
    await mutationStarted;
    const parallelStarted = Date.now();
    const concurrent = await Promise.all(
      Array.from({ length: 8 }, () =>
        client.callTool({
          name: 'p1_system',
          arguments: {
            action: 'computer_metrics',
            x_aglit_ai_tool_reason: 'Verify progress during a stalled request',
            x_aglit_ai_risk_score: 0,
          },
        })
      )
    );
    assert.ok(
      concurrent.every(result => result.isError !== true),
      stderr
    );
    assert.equal(stalledSettled, false, 'A stalled call must not block independent tool results');
    console.log(
      JSON.stringify({
        concurrentTools: concurrent.length,
        elapsedMs: Date.now() - parallelStarted,
      })
    );
    const failed = await stalled;
    assert.equal(failed.isError, true, stderr);
    assert.match(
      String((failed.content as Array<{ text?: string }>)[0]?.text),
      /Outcome unknown.*toolExecutionId=/
    );
    assert.ok(Date.now() - started < 5000);
    assert.equal(mutationCount, 1);
    for (const action of ['update', 'resume']) {
      const failedTransport = await client.callTool({
        name: 'p1_task',
        arguments: {
          action,
          taskId: 'original-task',
          task_id: 'original-task',
          x_aglit_ai_tool_reason: 'Verify unknown outcome receipt after transport failure',
          x_aglit_ai_risk_score: 0,
        },
      });
      assert.equal(failedTransport.isError, true, stderr);
      assert.match(
        String((failedTransport.content as Array<{ text?: string }>)[0]?.text),
        /Outcome unknown.*toolExecutionId=.*before retrying/
      );
    }
    assert.equal(gatewayMutationCount, 1);
    assert.equal(resetMutationCount, 1);

    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(disconnected, true);
    const healthy = await client.callTool({
      name: 'p1_system',
      arguments: {
        action: 'computer_metrics',
        x_aglit_ai_tool_reason: 'Verify bridge still works',
        x_aglit_ai_risk_score: 0,
      },
    });
    assert.notEqual(healthy.isError, true, stderr);
    const approval = await client.callTool({
      name: 'p1_task',
      arguments: {
        action: 'run',
        taskId: 'approval-task',
        x_aglit_ai_tool_reason: 'Verify approval wait',
        x_aglit_ai_risk_score: 95,
      },
    });
    assert.notEqual(approval.isError, true, stderr);
  } catch (error) {
    console.error(stderr.slice(-6000));
    throw error;
  } finally {
    await client.close().catch(() => undefined);
    for (const timer of timers) clearTimeout(timer);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
