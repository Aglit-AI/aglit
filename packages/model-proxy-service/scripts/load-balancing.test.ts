import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createModelProxyServer } from '../src/server';

const listen = (server: http.Server): Promise<number> =>
  new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP address.');
      resolve(address.port);
    });
  });

const close = (server: http.Server): Promise<void> =>
  new Promise((resolve, reject) =>
    server.close(error => {
      if (error) reject(error);
      else resolve();
    })
  );

test('balances unrelated requests and keeps prompt-cache sessions on one Codex home', async () => {
  const homes = ['a', 'b', 'c'].map(name => mkdtempSync(join(tmpdir(), `model-proxy-${name}-`)));
  const tokens = ['token-a', 'token-b', 'token-c'];
  homes.forEach((home, index) => {
    writeFileSync(
      join(home, 'auth.json'),
      JSON.stringify({ tokens: { access_token: tokens[index], refresh_token: `refresh-${index}` } })
    );
  });

  const authorizations: string[] = [];
  const forwardedModels: string[] = [];
  const backend = http.createServer((req, res) => {
    authorizations.push(String(req.headers.authorization || ''));
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: unknown };
      forwardedModels.push(String(payload.model || ''));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: {"type":"response.completed","response":{"id":"resp_test","output":[]}}\n\n');
    });
  });
  const backendPort = await listen(backend);
  const proxy = createModelProxyServer({
    host: '127.0.0.1',
    port: 0,
    upstreamBaseUrl: null,
    upstreamAuthorization: null,
    backend: 'codex',
    codexHome: homes[0],
    codexHomes: homes,
    codexBackendBaseUrl: `http://127.0.0.1:${backendPort}/backend-api/codex`,
    allowUnsignedRequests: true,
  });
  const proxyPort = await listen(proxy);

  try {
    for (let index = 0; index < 6; index += 1) {
      const response = await fetch(`http://127.0.0.1:${proxyPort}/v1/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'gpt-5.6-sol', input: `request-${index}`, stream: true }),
      });
      assert.equal(response.status, 200);
      await response.text();
    }

    assert.deepEqual(authorizations, [
      'Bearer token-a',
      'Bearer token-b',
      'Bearer token-c',
      'Bearer token-a',
      'Bearer token-b',
      'Bearer token-c',
    ]);
    assert.deepEqual(forwardedModels, Array(6).fill('gpt-5.6-terra'));
    for (let index = 0; index < 3; index += 1) {
      const response = await fetch(`http://127.0.0.1:${proxyPort}/v1/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'gpt-5.6-sol',
          input: `sticky-request-${index}`,
          prompt_cache_key: 'same-codex-session',
          stream: true,
        }),
      });
      assert.equal(response.status, 200);
      await response.text();
    }
    assert.equal(new Set(authorizations.slice(6)).size, 1);
    assert.deepEqual(forwardedModels.slice(6), Array(3).fill('gpt-5.6-terra'));
    const health = (await fetch(`http://127.0.0.1:${proxyPort}/health`).then(response =>
      response.json()
    )) as { codexHomeSelectionStrategy?: string };
    assert.equal(health.codexHomeSelectionStrategy, 'session_affinity');
  } finally {
    await close(proxy);
    await close(backend);
    homes.forEach(home => rmSync(home, { recursive: true, force: true }));
  }
});
