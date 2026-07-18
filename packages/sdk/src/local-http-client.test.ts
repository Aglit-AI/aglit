import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { callLocalSdkHttp } from './local-http-client';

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
