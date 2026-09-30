import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';

import { resolveLocalSdkConfigPath } from './ipc-client';
import {
  callLocalSdkHttp,
  createLocalHttpClient,
  LocalSdkHttpResponseError,
} from './local-http-client';

test('defaults unscoped SDK callers to the packaged supervisor config', () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousUserDataPath = process.env.AGLIT_USER_DATA_PATH;
  const previousConfigPath = process.env.AGLIT_SDK_IPC_CONFIG_PATH;
  const previousConfigDir = process.env.AGLIT_SDK_IPC_DIR;
  try {
    delete process.env.NODE_ENV;
    delete process.env.AGLIT_USER_DATA_PATH;
    delete process.env.AGLIT_SDK_IPC_CONFIG_PATH;
    delete process.env.AGLIT_SDK_IPC_DIR;

    const packagedConfigPath = resolveLocalSdkConfigPath();
    assert.equal(path.basename(packagedConfigPath), 'sdk-ipc.json');
    assert.equal(path.basename(path.dirname(packagedConfigPath)), 'ipc');
    assert.equal(path.basename(path.dirname(path.dirname(packagedConfigPath))), 'Aglit AI');

    process.env.NODE_ENV = 'development';
    const devConfigPath = resolveLocalSdkConfigPath();
    assert.equal(path.basename(devConfigPath), 'sdk-ipc.json');
    assert.equal(path.basename(path.dirname(devConfigPath)), 'ipc');
    assert.equal(path.basename(path.dirname(path.dirname(devConfigPath))), 'Aglit AI (Dev)');
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousUserDataPath === undefined) delete process.env.AGLIT_USER_DATA_PATH;
    else process.env.AGLIT_USER_DATA_PATH = previousUserDataPath;
    if (previousConfigPath === undefined) delete process.env.AGLIT_SDK_IPC_CONFIG_PATH;
    else process.env.AGLIT_SDK_IPC_CONFIG_PATH = previousConfigPath;
    if (previousConfigDir === undefined) delete process.env.AGLIT_SDK_IPC_DIR;
    else process.env.AGLIT_SDK_IPC_DIR = previousConfigDir;
  }
});

test('keeps approval-style headerless responses alive beyond the global fetch header timeout', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-http-approval-wait-'));
  const configPath = path.join(tempDir, 'sdk-ipc.json');
  fs.writeFileSync(configPath, JSON.stringify({ token: 'approval-wait-token' }));

  const server = http.createServer((_request, response) => {
    setTimeout(() => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"result":{"approvalStatus":"approved"}}');
    }, 100);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const previousBaseUrl = process.env.AGLIT_SDK_HTTP_BASE_URL;
  const previousDispatcher = getGlobalDispatcher();
  const shortHeaderDispatcher = new Agent({ headersTimeout: 25, bodyTimeout: 0 });
  process.env.AGLIT_SDK_HTTP_BASE_URL = `http://127.0.0.1:${address.port}`;
  setGlobalDispatcher(shortHeaderDispatcher);
  try {
    const result = await callLocalSdkHttp(
      {
        method: 'POST',
        path: '/agents/aglit-agle-agent/tools/execute',
        body: { params: { name: 'p1_terminal', arguments: { action: 'open' } } },
      },
      { configPath, timeoutMs: 1_000 }
    );

    assert.deepEqual(result, { result: { approvalStatus: 'approved' } });
  } finally {
    setGlobalDispatcher(previousDispatcher);
    await shortHeaderDispatcher.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (previousBaseUrl === undefined) delete process.env.AGLIT_SDK_HTTP_BASE_URL;
    else process.env.AGLIT_SDK_HTTP_BASE_URL = previousBaseUrl;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('tries the stable supervisor credential before the generation credential', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-http-auth-'));
  const configPath = path.join(tempDir, 'sdk-ipc.json');
  fs.writeFileSync(configPath, JSON.stringify({ token: 'generation-token' }));
  fs.writeFileSync(path.join(tempDir, 'sdk-token.json'), JSON.stringify({ token: 'stable-token' }));

  const previousBaseUrl = process.env.AGLIT_SDK_HTTP_BASE_URL;
  process.env.AGLIT_SDK_HTTP_BASE_URL = 'http://127.0.0.1:49118';
  const seenTokens: string[] = [];
  try {
    const result = await callLocalSdkHttp(
      { method: 'GET', path: '/health' },
      {
        configPath,
        fetch: async (_input, init) => {
          const headers = new Headers(init?.headers);
          const token = headers.get('x-aglit-sdk-authorization') ?? '';
          seenTokens.push(token);
          if (token !== 'stable-token') {
            return new Response('{"message":"unauthorized"}', { status: 401 });
          }
          return new Response('{"status":"ok"}', { status: 200 });
        },
      }
    );

    assert.deepEqual(result, { status: 'ok' });
    assert.deepEqual(seenTokens, ['stable-token']);
  } finally {
    if (previousBaseUrl === undefined) delete process.env.AGLIT_SDK_HTTP_BASE_URL;
    else process.env.AGLIT_SDK_HTTP_BASE_URL = previousBaseUrl;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('prefers the owning runtime endpoint republished in sdk-ipc.json over stale MCP env', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-http-owner-endpoint-'));
  const configPath = path.join(tempDir, 'sdk-ipc.json');
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      token: 'owner-token',
      httpBaseUrl: 'http://127.0.0.1:55217',
    })
  );

  const previousBaseUrl = process.env.AGLIT_SDK_HTTP_BASE_URL;
  process.env.AGLIT_SDK_HTTP_BASE_URL = 'http://127.0.0.1:49118';
  const seenUrls: string[] = [];
  try {
    const result = await callLocalSdkHttp(
      { method: 'GET', path: '/health' },
      {
        configPath,
        fetch: async input => {
          seenUrls.push(String(input));
          return new Response('{"status":"ok"}', { status: 200 });
        },
      }
    );

    assert.deepEqual(result, { status: 'ok' });
    assert.deepEqual(seenUrls, ['http://127.0.0.1:55217/health']);
  } finally {
    if (previousBaseUrl === undefined) delete process.env.AGLIT_SDK_HTTP_BASE_URL;
    else process.env.AGLIT_SDK_HTTP_BASE_URL = previousBaseUrl;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('falls back to the active generation credential after supervisor authorization fails', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-http-auth-'));
  const configPath = path.join(tempDir, 'sdk-ipc.json');
  fs.writeFileSync(configPath, JSON.stringify({ token: 'generation-token' }));
  fs.writeFileSync(path.join(tempDir, 'sdk-token.json'), JSON.stringify({ token: 'stable-token' }));

  const previousBaseUrl = process.env.AGLIT_SDK_HTTP_BASE_URL;
  process.env.AGLIT_SDK_HTTP_BASE_URL = 'http://127.0.0.1:49217';
  const seenTokens: string[] = [];
  try {
    const result = await callLocalSdkHttp(
      { method: 'GET', path: '/health' },
      {
        configPath,
        fetch: async (_input, init) => {
          const headers = new Headers(init?.headers);
          const token = headers.get('x-aglit-sdk-authorization') ?? '';
          seenTokens.push(token);
          if (token !== 'generation-token') {
            return new Response('{"message":"unauthorized"}', { status: 401 });
          }
          return new Response('{"generation":"active"}', { status: 200 });
        },
      }
    );

    assert.deepEqual(result, { generation: 'active' });
    assert.deepEqual(seenTokens, ['stable-token', 'generation-token']);
  } finally {
    if (previousBaseUrl === undefined) delete process.env.AGLIT_SDK_HTTP_BASE_URL;
    else process.env.AGLIT_SDK_HTTP_BASE_URL = previousBaseUrl;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('does not let a later stale-credential 401 hide an earlier runtime timeout', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-http-error-priority-'));
  const configPath = path.join(tempDir, 'sdk-ipc.json');
  fs.writeFileSync(configPath, JSON.stringify({ token: 'generation-token' }));
  fs.writeFileSync(path.join(tempDir, 'sdk-token.json'), JSON.stringify({ token: 'stable-token' }));

  const previousBaseUrl = process.env.AGLIT_SDK_HTTP_BASE_URL;
  process.env.AGLIT_SDK_HTTP_BASE_URL = 'http://127.0.0.1:49217';
  const seenTokens: string[] = [];
  try {
    await assert.rejects(
      callLocalSdkHttp(
        { method: 'GET', path: '/user/tools' },
        {
          configPath,
          timeoutMs: 5,
          fetch: async (_input, init) => {
            const token = new Headers(init?.headers).get('x-aglit-sdk-authorization') ?? '';
            seenTokens.push(token);
            if (token === 'stable-token') {
              return await new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => {
                  reject(new DOMException('This operation was aborted', 'AbortError'));
                });
              });
            }
            return new Response('{"message":"unauthorized"}', { status: 401 });
          },
        }
      ),
      error => error instanceof Error && error.name === 'AbortError'
    );
    assert.deepEqual(seenTokens.slice(0, 2), ['stable-token', 'generation-token']);
  } finally {
    if (previousBaseUrl === undefined) delete process.env.AGLIT_SDK_HTTP_BASE_URL;
    else process.env.AGLIT_SDK_HTTP_BASE_URL = previousBaseUrl;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('reloads the stable supervisor credential after token rotation', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-http-rotation-'));
  const configPath = path.join(tempDir, 'sdk-ipc.json');
  const stableTokenPath = path.join(tempDir, 'sdk-token.json');
  fs.writeFileSync(configPath, JSON.stringify({ token: 'generation-token' }));
  fs.writeFileSync(stableTokenPath, JSON.stringify({ token: 'stable-token-before' }));

  const previousBaseUrl = process.env.AGLIT_SDK_HTTP_BASE_URL;
  process.env.AGLIT_SDK_HTTP_BASE_URL = 'http://127.0.0.1:49118';
  const seenTokens: string[] = [];
  const fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
    const token = new Headers(init?.headers).get('x-aglit-sdk-authorization') ?? '';
    seenTokens.push(token);
    return new Response('{"status":"ok"}', { status: 200 });
  };

  try {
    await callLocalSdkHttp({ method: 'GET', path: '/user/tools' }, { configPath, fetch });
    fs.writeFileSync(stableTokenPath, JSON.stringify({ token: 'stable-token-after' }));
    await callLocalSdkHttp({ method: 'GET', path: '/system/settings' }, { configPath, fetch });

    assert.deepEqual(seenTokens, ['stable-token-before', 'stable-token-after']);
  } finally {
    if (previousBaseUrl === undefined) delete process.env.AGLIT_SDK_HTTP_BASE_URL;
    else process.env.AGLIT_SDK_HTTP_BASE_URL = previousBaseUrl;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('does not replay a timed-out mutating request against fallback ports', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-http-timeout-'));
  const configPath = path.join(tempDir, 'sdk-ipc.json');
  fs.writeFileSync(configPath, JSON.stringify({ token: 'generation-token' }));

  const previousBaseUrl = process.env.AGLIT_SDK_HTTP_BASE_URL;
  process.env.AGLIT_SDK_HTTP_BASE_URL = 'http://127.0.0.1:49218';
  let callCount = 0;
  try {
    await assert.rejects(
      callLocalSdkHttp(
        {
          method: 'POST',
          path: '/agents/root-agent/tools/execute',
          body: { message: 'send once' },
        },
        {
          configPath,
          timeoutMs: 5,
          fetch: async (_input, init) => {
            callCount += 1;
            return await new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                reject(new DOMException('This operation was aborted', 'AbortError'));
              });
            });
          },
        }
      ),
      error => error instanceof Error && error.name === 'AbortError'
    );
    assert.equal(callCount, 1);
  } finally {
    if (previousBaseUrl === undefined) delete process.env.AGLIT_SDK_HTTP_BASE_URL;
    else process.env.AGLIT_SDK_HTTP_BASE_URL = previousBaseUrl;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('retries a mutating tool request after a BaseRouter route miss', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-http-route-miss-'));
  const configPath = path.join(tempDir, 'sdk-ipc.json');
  fs.writeFileSync(configPath, JSON.stringify({ token: 'stable-token' }));

  const previousBaseUrl = process.env.AGLIT_SDK_HTTP_BASE_URL;
  const previousServerPort = process.env.SERVER_PORT;
  // Recovery must use an explicit same-owner endpoint, never an implicit packaged port.
  process.env.SERVER_PORT = '49118';
  process.env.AGLIT_SDK_HTTP_BASE_URL = 'http://127.0.0.1:49218/';
  const seenUrls: string[] = [];
  try {
    const result = await callLocalSdkHttp(
      {
        method: 'POST',
        path: '/agents/aglit-agle-agent/tools/execute',
        body: { params: { name: 'p1_task', arguments: { action: 'get' } } },
      },
      {
        configPath,
        fetch: async input => {
          const url = input.toString();
          seenUrls.push(url);
          if (url.startsWith('http://127.0.0.1:49218/')) {
            return new Response(
              JSON.stringify({
                error: 'not_found',
                message: 'Route not found: POST /aglit-agle-agent/tools/execute',
                prefix: 'agents',
              }),
              { status: 404 }
            );
          }
          return new Response(JSON.stringify({ success: true, task: { id: 'task-id' } }), {
            status: 200,
          });
        },
      }
    );

    assert.deepEqual(result, { success: true, task: { id: 'task-id' } });
    assert.deepEqual(seenUrls.slice(0, 2), [
      'http://127.0.0.1:49218/agents/aglit-agle-agent/tools/execute',
      'http://127.0.0.1:49118/agents/aglit-agle-agent/tools/execute',
    ]);
  } finally {
    if (previousBaseUrl === undefined) delete process.env.AGLIT_SDK_HTTP_BASE_URL;
    else process.env.AGLIT_SDK_HTTP_BASE_URL = previousBaseUrl;
    if (previousServerPort === undefined) delete process.env.SERVER_PORT;
    else process.env.SERVER_PORT = previousServerPort;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('retries a tool request when a deploy generation cannot resolve its agent', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-http-agent-handoff-'));
  const configPath = path.join(tempDir, 'sdk-ipc.json');
  fs.writeFileSync(configPath, JSON.stringify({ token: 'handoff-test-token' }));

  const previousBaseUrl = process.env.AGLIT_SDK_HTTP_BASE_URL;
  const previousServerPort = process.env.SERVER_PORT;
  // Recovery must use an explicit same-owner endpoint, never an implicit packaged port.
  process.env.SERVER_PORT = '49118';
  process.env.AGLIT_SDK_HTTP_BASE_URL = 'http://127.0.0.1:49218/';
  const seenUrls: string[] = [];
  try {
    const result = await callLocalSdkHttp(
      {
        method: 'POST',
        path: '/agents/aglit-agle-agent/tools/execute',
        body: { params: { name: 'p1_browser', arguments: { action: 'view' } } },
      },
      {
        configPath,
        fetch: async input => {
          const url = input.toString();
          seenUrls.push(url);
          if (url.startsWith('http://127.0.0.1:49218/')) {
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id: '1',
                error: { code: -32001, message: 'Agent not found' },
              }),
              { status: 404 }
            );
          }
          return new Response(
            JSON.stringify({ result: { content: [{ type: 'text', text: 'same tab recovered' }] } }),
            { status: 200 }
          );
        },
      }
    );

    assert.deepEqual(result, {
      result: { content: [{ type: 'text', text: 'same tab recovered' }] },
    });
    assert.deepEqual(seenUrls.slice(0, 2), [
      'http://127.0.0.1:49218/agents/aglit-agle-agent/tools/execute',
      'http://127.0.0.1:49118/agents/aglit-agle-agent/tools/execute',
    ]);
  } finally {
    if (previousBaseUrl === undefined) delete process.env.AGLIT_SDK_HTTP_BASE_URL;
    else process.env.AGLIT_SDK_HTTP_BASE_URL = previousBaseUrl;
    if (previousServerPort === undefined) delete process.env.SERVER_PORT;
    else process.env.SERVER_PORT = previousServerPort;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('does not replay handler-level tool 404 responses', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-http-handler-404-'));
  const configPath = path.join(tempDir, 'sdk-ipc.json');
  fs.writeFileSync(configPath, JSON.stringify({ token: 'handler-404-test-token' }));

  const previousBaseUrl = process.env.AGLIT_SDK_HTTP_BASE_URL;
  process.env.AGLIT_SDK_HTTP_BASE_URL = 'http://127.0.0.1:49218/';
  let callCount = 0;
  try {
    await assert.rejects(
      callLocalSdkHttp(
        {
          method: 'POST',
          path: '/agents/aglit-agle-agent/tools/execute',
          body: { params: { name: 'p1_browser', arguments: { action: 'view' } } },
        },
        {
          configPath,
          fetch: async () => {
            callCount += 1;
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id: '1',
                error: { code: -32000, message: 'Browser tab not found' },
              }),
              { status: 404 }
            );
          },
        }
      ),
      /Browser tab not found/
    );
    assert.equal(callCount, 1);
  } finally {
    if (previousBaseUrl === undefined) delete process.env.AGLIT_SDK_HTTP_BASE_URL;
    else process.env.AGLIT_SDK_HTTP_BASE_URL = previousBaseUrl;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('retries a read-only browser tool after the previous generation returns 504', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-http-browser-handoff-'));
  const configPath = path.join(tempDir, 'sdk-ipc.json');
  fs.writeFileSync(configPath, JSON.stringify({ token: 'browser-handoff-test-token' }));

  const previousBaseUrl = process.env.AGLIT_SDK_HTTP_BASE_URL;
  const previousServerPort = process.env.SERVER_PORT;
  // Recovery must use an explicit same-owner endpoint, never an implicit packaged port.
  process.env.SERVER_PORT = '49118';
  process.env.AGLIT_SDK_HTTP_BASE_URL = 'http://127.0.0.1:49218/';
  const seenUrls: string[] = [];
  try {
    const result = await callLocalSdkHttp(
      {
        method: 'POST',
        path: '/agents/aglit-agle-agent/tools/execute',
        body: { params: { name: 'p1_browser', arguments: { action: 'view' } } },
      },
      {
        configPath,
        fetch: async input => {
          const url = input.toString();
          seenUrls.push(url);
          if (url.startsWith('http://127.0.0.1:49218/')) {
            return new Response(JSON.stringify({ message: 'read ECONNRESET' }), { status: 504 });
          }
          return new Response(
            JSON.stringify({
              result: { content: [{ type: 'text', text: 'tab survived deploy' }] },
            }),
            { status: 200 }
          );
        },
      }
    );

    assert.deepEqual(result, {
      result: { content: [{ type: 'text', text: 'tab survived deploy' }] },
    });
    assert.deepEqual(seenUrls.slice(0, 2), [
      'http://127.0.0.1:49218/agents/aglit-agle-agent/tools/execute',
      'http://127.0.0.1:49118/agents/aglit-agle-agent/tools/execute',
    ]);
  } finally {
    if (previousBaseUrl === undefined) delete process.env.AGLIT_SDK_HTTP_BASE_URL;
    else process.env.AGLIT_SDK_HTTP_BASE_URL = previousBaseUrl;
    if (previousServerPort === undefined) delete process.env.SERVER_PORT;
    else process.env.SERVER_PORT = previousServerPort;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('pinned canary config never retries old active URLs when the candidate rejects discovery', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-pinned-canary-test-'));
  const configPath = path.join(dir, 'sdk-ipc.json');
  const previous = process.env.AGLIT_SDK_HTTP_BASE_URL;
  process.env.AGLIT_SDK_HTTP_BASE_URL = 'http://127.0.0.1:49118';
  try {
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        token: 'test-token',
        httpBaseUrl: 'http://127.0.0.1:49217',
        httpFallbackDisabled: true,
      })
    );
    const urls: string[] = [];
    await assert.rejects(
      callLocalSdkHttp(
        { method: 'GET', path: '/user/tools' },
        {
          configPath,
          fetch: async input => {
            urls.push(String(input));
            return new Response(
              JSON.stringify({ error: 'not_found', message: 'Route not found: /user/tools' }),
              { status: 404, headers: { 'content-type': 'application/json' } }
            );
          },
        }
      )
    );
    assert.ok(urls.length > 0);
    assert.ok(urls.every(url => url === 'http://127.0.0.1:49217/user/tools'));
    const failedUrls: string[] = [];
    await assert.rejects(
      callLocalSdkHttp(
        { method: 'GET', path: '/user/tools' },
        {
          configPath,
          fetch: async input => {
            failedUrls.push(String(input));
            throw new Error('candidate unavailable');
          },
        }
      )
    );
    assert.ok(failedUrls.length > 0);
    assert.ok(failedUrls.every(url => url === 'http://127.0.0.1:49217/user/tools'));
  } finally {
    if (previous === undefined) delete process.env.AGLIT_SDK_HTTP_BASE_URL;
    else process.env.AGLIT_SDK_HTTP_BASE_URL = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('propagates caller abort and never retries an abandoned read against another runtime', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-http-caller-abort-'));
  const configPath = path.join(tempDir, 'sdk-ipc.json');
  fs.writeFileSync(configPath, JSON.stringify({ token: 'test-token', port: 55199 }));
  const controller = new AbortController();
  let attempts = 0;
  const client = createLocalHttpClient({
    configPath,
    fetch: async (_url, init) => {
      attempts++;
      assert.ok(init?.signal);
      return new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
        controller.abort();
      });
    },
  });
  try {
    await assert.rejects(client.GET('/user/tools', { signal: controller.signal }), {
      name: 'AbortError',
    });
    assert.equal(attempts, 1);
    await assert.rejects(client.GET('/user/tools', { signal: controller.signal }), {
      name: 'AbortError',
    });
    assert.equal(attempts, 1, 'already-aborted caller must not open a connection');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('preserves a non-JSON gateway status without replaying a mutating request', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-http-gateway-'));
  const configPath = path.join(directory, 'sdk-ipc.json');
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      token: 'test-token',
      httpBaseUrl: 'http://127.0.0.1:55217',
      httpFallbackDisabled: true,
    })
  );
  let calls = 0;
  try {
    await assert.rejects(
      callLocalSdkHttp(
        {
          method: 'POST',
          path: '/agents/root/tools/execute',
          body: { params: { name: 'p1_task', arguments: { action: 'continue' } } },
        },
        {
          configPath,
          fetch: async () => {
            calls += 1;
            return new Response('<html>Gateway timeout</html>', { status: 504 });
          },
        }
      ),
      error =>
        error instanceof LocalSdkHttpResponseError &&
        error.httpStatus === 504 &&
        error.message.includes('Gateway timeout')
    );
    assert.equal(calls, 1);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
