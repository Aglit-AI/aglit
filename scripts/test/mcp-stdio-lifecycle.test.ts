import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const repoRoot = path.resolve(__dirname, '..', '..');
const serverPath = path.join(
  repoRoot,
  'packages',
  'desktop-app',
  'api',
  'src',
  'standalone',
  'mcp-stdio-server.ts'
);

const waitFor = async (predicate: () => boolean, timeoutMs = 10_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Condition did not pass within ${timeoutMs}ms`);
};

const withTimeout = async <T>(promise: Promise<T>, label: string, timeoutMs = 10_000): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

type TestIpcServer = {
  close: () => Promise<void>;
};

const startTestIpcServer = async (
  endpoint: string,
  token: string,
  generation: string,
  onToolRequest?: (socket: net.Socket) => boolean
): Promise<TestIpcServer> => {
  fs.rmSync(endpoint, { force: true });
  const sockets = new Set<net.Socket>();
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const payload = JSON.parse(line);
        if (payload.type === 'handshake') {
          socket.write(`${JSON.stringify({ type: 'handshake', ok: payload.token === token })}\n`);
          continue;
        }
        if (onToolRequest?.(socket)) {
          continue;
        }
        const toolName = payload.request?.body?.params?.name;
        assert.equal(toolName, 'p1_task');
        assert.equal(payload.request?.body?.params?.arguments?.action, 'list');
        socket.write(
          `${JSON.stringify({
            id: payload.id,
            ok: true,
            result: {
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({ tasks: [], generation }),
                  },
                ],
                _meta: { result: { tasks: [], generation } },
              },
            },
          })}\n`
        );
      }
    });
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, resolve);
  });
  return {
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
      fs.rmSync(endpoint, { force: true });
    },
  };
};

test('preserves an already-open MCP client across a generation handoff signal', async t => {
  if (process.platform === 'win32') {
    t.skip('POSIX handoff signals are not available on Windows');
    return;
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-mcp-lifecycle-'));
  const healthServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"status":"ok"}');
  });
  await new Promise<void>((resolve, reject) => {
    healthServer.once('error', reject);
    healthServer.listen(0, '127.0.0.1', resolve);
  });
  const address = healthServer.address();
  assert(address && typeof address !== 'string', 'Health server port missing');

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      '--import',
      'tsx',
      serverPath,
      '--agent-id',
      'root-agent',
      '--session-id',
      'mcp-lifecycle-test',
    ],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      SERVER_HOST: '127.0.0.1',
      SERVER_PORT: String(address.port),
      AGLIT_USER_DATA_PATH: tempDir,
      AGLIT_AGENT_CONFIG: JSON.stringify({ displayName: 'Lifecycle Test', toolIds: [] }),
      AGLIT_SDK_TRANSPORT: 'ipc',
      AGLIT_ENABLE_MCP_FILE_LOG: '0',
    },
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', chunk => {
    stderr += String(chunk);
  });
  const client = new Client({ name: 'mcp-lifecycle-test', version: '1.0.0' });

  try {
    await client.connect(transport);
    assert.deepEqual(await client.listResources(), { resources: [] });

    const pid = transport.pid;
    assert(pid, 'MCP stdio child pid missing');
    process.kill(pid, 'SIGTERM');

    await waitFor(() => stderr.includes('Runtime transport rehydrated after SIGTERM'));
    assert.equal(transport.pid, pid);
    assert.deepEqual(await client.listResources(), { resources: [] });
  } finally {
    await client.close().catch(() => undefined);
    await new Promise<void>(resolve => healthServer.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('completes a real p1_task list call over IPC during generation promotion', async t => {
  if (process.platform === 'win32') {
    t.skip('Unix socket promotion acceptance runs on POSIX hosts');
    return;
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-mcp-ipc-promotion-'));
  const ipcDir = path.join(tempDir, 'ipc');
  fs.mkdirSync(ipcDir, { recursive: true });
  const configPath = path.join(ipcDir, 'sdk-ipc.json');
  const firstEndpoint = path.join(ipcDir, 'first.sock');
  const secondEndpoint = path.join(ipcDir, 'second.sock');
  const publishConfig = (endpoint: string, token: string) => {
    const nextPath = `${configPath}.next`;
    fs.writeFileSync(nextPath, JSON.stringify({ version: 1, transport: 'unix', endpoint, token }));
    fs.renameSync(nextPath, configPath);
  };

  const healthServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"status":"ok","tools":[]}');
  });
  await new Promise<void>((resolve, reject) => {
    healthServer.once('error', reject);
    healthServer.listen(0, '127.0.0.1', resolve);
  });
  const address = healthServer.address();
  assert(address && typeof address !== 'string', 'Health server port missing');

  let mcpPid: number | null = null;
  let promoted = false;
  const second = await startTestIpcServer(secondEndpoint, 'token-second', 'second');
  const first = await startTestIpcServer(firstEndpoint, 'token-first', 'first', socket => {
    if (promoted) return false;
    promoted = true;
    publishConfig(secondEndpoint, 'token-second');
    assert(mcpPid, 'MCP stdio child pid missing during promotion');
    process.kill(mcpPid, 'SIGTERM');
    // Keep the previous generation's socket open without responding. This reproduces the
    // production failure where transport remains connected but the accepted tool call hangs.
    void socket;
    return true;
  });
  publishConfig(firstEndpoint, 'token-first');

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      '--import',
      'tsx',
      serverPath,
      '--agent-id',
      'root-agent',
      '--session-id',
      'mcp-ipc-promotion-test',
    ],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      SERVER_HOST: '127.0.0.1',
      SERVER_PORT: String(address.port),
      AGLIT_USER_DATA_PATH: tempDir,
      AGLIT_SDK_IPC_CONFIG_PATH: configPath,
      AGLIT_AGENT_CONFIG: JSON.stringify({
        displayName: 'IPC Promotion Test',
        toolIds: ['p1_task'],
      }),
      AGLIT_SDK_TRANSPORT: 'ipc',
      AGLIT_SDK_BYPASS_XPC: '1',
      AGLIT_MCP_SDK_HANDOFF_GRACE_MS: '50',
      AGLIT_ENABLE_MCP_FILE_LOG: '0',
    },
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', chunk => {
    stderr += String(chunk);
  });
  const client = new Client({ name: 'mcp-ipc-promotion-test', version: '1.0.0' });

  try {
    // Loading the production MCP bridge can take close to a minute on a resource-constrained
    // managed dev box before the promotion scenario begins. Keep startup independently bounded
    // without consuming the stricter timeout used for the cross-generation tool call below.
    await withTimeout(client.connect(transport), 'MCP connect', 90_000);
    mcpPid = transport.pid ?? null;
    const result = await withTimeout(
      client.callTool({
        name: 'p1_task',
        arguments: {
          action: 'list',
          x_aglit_ai_tool_reason: 'MCP IPC generation promotion acceptance',
        },
      }),
      'p1_task list promotion call',
      15_000
    );

    assert.equal(result.isError, undefined, stderr);
    assert.match(String(result.content[0]?.text), /"generation":"second"/);
    assert.equal(transport.pid, mcpPid);
    assert.equal(promoted, true);
    assert.match(stderr, /Runtime transport rehydrated after SIGTERM/);
    assert.match(stderr, /recycling IPC before retry 2/);
  } finally {
    await client.close().catch(() => undefined);
    await Promise.all([first.close(), second.close()]);
    await new Promise<void>(resolve => healthServer.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('continues a tool call after the supervisor advertises a new generation', async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-mcp-generation-continue-'));
  const ipcDir = path.join(tempDir, 'ipc');
  fs.mkdirSync(ipcDir, { recursive: true });
  const configPath = path.join(ipcDir, 'sdk-ipc.json');
  const token = 'generation-continue-token';
  fs.writeFileSync(configPath, JSON.stringify({ token }));

  let activeGenerationId = 'generation-a';
  const json = (res: http.ServerResponse, body: unknown) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const stub = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/health') {
      json(res, { status: 'ok', activeGenerationId });
      return;
    }
    if (url.pathname === '/user/tools') {
      json(res, { tools: [] });
      return;
    }
    if (url.pathname === '/system/settings') {
      json(res, { settings: { toolApprovalMode: 'none' } });
      return;
    }
    if (req.method === 'POST' && url.pathname.endsWith('/tools/execute')) {
      const auth = req.headers['x-aglit-sdk-authorization'];
      if (auth !== token) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      json(res, {
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ tasks: [], generation: activeGenerationId }),
            },
          ],
          isError: false,
          _meta: { result: { tasks: [], generation: activeGenerationId } },
        },
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve, reject) => {
    stub.once('error', reject);
    stub.listen(0, '127.0.0.1', resolve);
  });
  const address = stub.address();
  assert(address && typeof address !== 'string', 'Stub supervisor port missing');
  const stubOrigin = `http://127.0.0.1:${address.port}`;

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      '--import',
      'tsx',
      serverPath,
      '--agent-id',
      'root-agent',
      '--session-id',
      'mcp-generation-continue-test',
    ],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      SERVER_HOST: '127.0.0.1',
      SERVER_PORT: String(address.port),
      AGLIT_RUNTIME_SUPERVISOR_PORT: String(address.port),
      AGLIT_SDK_HTTP_BASE_URL: stubOrigin,
      AGLIT_USER_DATA_PATH: tempDir,
      AGLIT_SDK_IPC_CONFIG_PATH: configPath,
      AGLIT_AGENT_CONFIG: JSON.stringify({
        displayName: 'Generation Continue Test',
        toolIds: ['p1_task'],
      }),
      AGLIT_SDK_TRANSPORT: 'http',
      AGLIT_ENABLE_MCP_FILE_LOG: '0',
    },
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', chunk => {
    stderr += String(chunk);
  });
  const client = new Client({ name: 'mcp-generation-continue-test', version: '1.0.0' });

  try {
    await withTimeout(client.connect(transport), 'MCP connect', 30_000);
    activeGenerationId = 'generation-b';
    const result = await withTimeout(
      client.callTool({
        name: 'p1_task',
        arguments: {
          action: 'list',
          x_aglit_ai_tool_reason: 'MCP generation-change continue',
        },
      }),
      'p1_task list after generation change',
      15_000
    );

    assert.notEqual(result.isError, true, stderr);
    assert.doesNotMatch(String(result.content?.[0]?.text ?? ''), /managed runtime changed/i);
    assert.match(String(result.content[0]?.text), /"generation":"generation-b"/);
    assert.match(stderr, /Runtime generation changed generation-a -> generation-b/);
    assert.match(stderr, /continuing against the promoted supervisor target/);
  } finally {
    await client.close().catch(() => undefined);
    await new Promise<void>(resolve => stub.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
