import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { GLM_FALLBACK_MODEL, GROK_FALLBACK_MODEL } from '../src/glm-fallback.js';
import { createModelProxyServer } from '../src/server.js';

const listen = async (server: http.Server): Promise<number> => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return address.port;
};

const close = (server: http.Server) =>
  new Promise<void>(resolve => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

const writeCodexAuth = (home: string, token: string) => {
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, 'auth.json'),
    JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { access_token: token, refresh_token: `${token}-refresh` },
    }),
    'utf8'
  );
};

test('Codex quota rotates onto Grok using xAI credentials, then GLM', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aglit-provider-fallback-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const codexHome = join(root, 'codex');
  writeCodexAuth(codexHome, 'codex-exhausted');
  const spendPath = join(root, 'glm-spend.json');

  const seen: Array<{ target: string; model?: string; authorization?: string }> = [];
  const codexBackend = http.createServer((_req, res) => {
    seen.push({ target: 'codex' });
    res.writeHead(429, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 'insufficient_quota', message: 'quota' } }));
  });
  const grokBackend = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as { model?: string };
      seen.push({
        target: 'grok',
        model: body.model,
        authorization: req.headers.authorization,
      });
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Too Many Requests' } }));
    });
  });
  const glmBackend = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as { model?: string };
      seen.push({
        target: 'glm',
        model: body.model,
        authorization: req.headers.authorization,
      });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        'data: {"type":"response.completed","response":{"usage":{"input_tokens":1000,"output_tokens":10}}}\n\n'
      );
    });
  });

  const grokPort = await listen(grokBackend);
  const glmPort = await listen(glmBackend);
  const codexPort = await listen(codexBackend);
  const gateway = createModelProxyServer({
    host: '127.0.0.1',
    port: 0,
    backend: 'codex',
    upstreamBaseUrl: null,
    upstreamAuthorization: null,
    allowUnsignedRequests: true,
    codexHome,
    codexHomes: [codexHome],
    grokHome: join(root, 'missing-grok'),
    grokApiKey: 'xai-test-key',
    grokApiBaseUrl: `http://127.0.0.1:${grokPort}/v1`,
    glmFallbackBaseUrl: `http://127.0.0.1:${glmPort}/v1`,
    glmFallbackApiKey: 'glm-test-key',
    glmFallbackSpendPath: spendPath,
    glmFallbackSpendLimitUsd: 1000,
    codexBackendBaseUrl: `http://127.0.0.1:${codexPort}/backend-api/codex`,
    codexRetryAfterQuotaRotation: false,
  });
  t.after(async () => {
    await close(gateway);
    await close(codexBackend);
    await close(grokBackend);
    await close(glmBackend);
  });

  const port = await listen(gateway);
  const response = await fetch(`http://127.0.0.1:${port}/v1/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'gpt-5.6-sol',
      previous_response_id: 'resp_codex',
      input: [{ type: 'message', role: 'user', content: 'hello' }],
    }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-aglit-model-route'), GLM_FALLBACK_MODEL);
  assert.deepEqual(
    seen.map(entry => entry.target),
    ['codex', 'grok', 'glm']
  );
  assert.equal(seen[1]?.model, GROK_FALLBACK_MODEL);
  assert.equal(seen[1]?.authorization, 'Bearer xai-test-key');
  assert.equal(seen[2]?.model, GLM_FALLBACK_MODEL);
  assert.equal(seen[2]?.authorization, 'Bearer glm-test-key');
});

test('Codex quota succeeds on Grok without reaching GLM', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aglit-provider-fallback-grok-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const codexHome = join(root, 'codex');
  writeCodexAuth(codexHome, 'codex-exhausted');

  let grokRequests = 0;
  let glmRequests = 0;
  const codexBackend = http.createServer((_req, res) => {
    res.writeHead(429, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'usage limit' } }));
  });
  const grokBackend = http.createServer((_req, res) => {
    grokRequests += 1;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: {"type":"response.completed","response":{"id":"grok_ok"}}\n\n');
  });
  const glmBackend = http.createServer((_req, res) => {
    glmRequests += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  const grokPort = await listen(grokBackend);
  const glmPort = await listen(glmBackend);
  const codexPort = await listen(codexBackend);
  const gateway = createModelProxyServer({
    host: '127.0.0.1',
    port: 0,
    backend: 'codex',
    upstreamBaseUrl: null,
    upstreamAuthorization: null,
    allowUnsignedRequests: true,
    codexHome,
    grokApiKey: 'xai-test-key',
    grokApiBaseUrl: `http://127.0.0.1:${grokPort}/v1`,
    glmFallbackBaseUrl: `http://127.0.0.1:${glmPort}/v1`,
    glmFallbackApiKey: 'glm-test-key',
    glmFallbackSpendPath: join(root, 'spend.json'),
    codexBackendBaseUrl: `http://127.0.0.1:${codexPort}/backend-api/codex`,
    grokHome: join(root, 'missing-grok'),
  });
  t.after(async () => {
    await close(gateway);
    await close(codexBackend);
    await close(grokBackend);
    await close(glmBackend);
  });
  const port = await listen(gateway);
  const response = await fetch(`http://127.0.0.1:${port}/v1/responses`, {
    method: 'POST',
    body: JSON.stringify({ model: 'gpt-5.6-sol', input: 'hello' }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-aglit-model-route'), GROK_FALLBACK_MODEL);
  assert.equal(grokRequests, 1);
  assert.equal(glmRequests, 0);
});
