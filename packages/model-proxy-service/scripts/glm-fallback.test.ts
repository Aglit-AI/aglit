import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  estimateGlmFallbackCostUsd,
  forwardGlmFallback,
  GLM_FALLBACK_MODEL,
  GLM_FALLBACK_EXPIRES_AT,
  GLM_FALLBACK_SPEND_LIMIT_USD,
  isGlmFallbackSpendAvailable,
  rewriteInferenceBodyForFallback,
} from '../src/glm-fallback.js';
import { createModelProxyServer, loadConfigFromEnv } from '../src/server.js';

const body = Buffer.from(JSON.stringify({ model: GLM_FALLBACK_MODEL, input: 'hello' }));
const signal = () => new AbortController().signal;

test('gateway reads an owner-only sidecar key and fails closed on an invalid configured file', t => {
  const dir = mkdtempSync(join(tmpdir(), 'glm-key-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'key');
  const env = {
    MODEL_PROXY_BACKEND: 'codex',
    MODEL_PROXY_GLM_FALLBACK_API_KEY_FILE: file,
    MODEL_PROXY_GLM_FALLBACK_API_KEY: 'must-not-fall-back',
  };
  assert.throws(() => loadConfigFromEnv(env), /credential file/);
  writeFileSync(file, 'test-sidecar-key', { mode: 0o600 });
  assert.equal(loadConfigFromEnv(env).glmFallbackApiKey, 'test-sidecar-key');
  if (process.platform !== 'win32') {
    chmodSync(file, 0o644);
    assert.throws(() => loadConfigFromEnv(env), /credential file/);
    chmodSync(file, 0o600);
  }
  writeFileSync(file, '');
  assert.throws(() => loadConfigFromEnv(env), /credential file/);
});

test('desktop and gateway agree on the fixed model, expiry, and spend cap', () => {
  const source = readFileSync(
    new URL('../../desktop-app/api/src/services/provider/glm-fallback.ts', import.meta.url),
    'utf8'
  );
  assert.ok(source.includes(`'${GLM_FALLBACK_MODEL}'`));
  assert.ok(source.includes(`'${GLM_FALLBACK_EXPIRES_AT}'`));
  assert.ok(source.includes(`GLM_FALLBACK_SPEND_LIMIT_USD = ${GLM_FALLBACK_SPEND_LIMIT_USD}`));
});

test('GLM spend cap uses listed Flash prices and blocks at $1000', () => {
  assert.equal(GLM_FALLBACK_SPEND_LIMIT_USD, 1000);
  assert.equal(
    estimateGlmFallbackCostUsd({
      inputTokens: 1_000_000,
      cachedInputTokens: 0,
      outputTokens: 1_000_000,
    }).toFixed(2),
    '0.65'
  );
  assert.equal(isGlmFallbackSpendAvailable(999.99), true);
  assert.equal(isGlmFallbackSpendAvailable(1000), false);
});

test('rewrites Codex continuation bodies onto the fallback model', () => {
  const rewritten = rewriteInferenceBodyForFallback(
    Buffer.from(
      JSON.stringify({
        model: 'gpt-5.6-sol',
        previous_response_id: 'resp_secret',
        service_tier: 'priority',
        input: [
          { type: 'message', role: 'user', content: 'hello' },
          { type: 'reasoning', encrypted_content: 'opaque' },
          { type: 'item_reference', id: 'item_other' },
        ],
      })
    ),
    GLM_FALLBACK_MODEL
  );
  assert.equal(rewritten.applied, true);
  const payload = JSON.parse(rewritten.body.toString()) as {
    model: string;
    previous_response_id?: string;
    service_tier?: string;
    input: unknown[];
    store: boolean;
  };
  assert.equal(payload.model, GLM_FALLBACK_MODEL);
  assert.equal(payload.previous_response_id, undefined);
  assert.equal(payload.service_tier, undefined);
  assert.equal(payload.store, false);
  assert.equal(payload.input.length, 1);
});

test('spend limit is enforced before configuration or network access', async () => {
  const response = await forwardGlmFallback(body, {}, 'scope', signal(), 0, {
    spentUsd: GLM_FALLBACK_SPEND_LIMIT_USD,
    spendLimitUsd: GLM_FALLBACK_SPEND_LIMIT_USD,
  });
  assert.equal(response.status, 429);
  const payload = (await response.json()) as { error?: { code?: string } };
  assert.equal(payload.error?.code, 'glm_fallback_spend_limit');
});

test('expiry is enforced before configuration or network access', async () => {
  for (const offset of [0, 1, 40 * 86400000]) {
    const response = await forwardGlmFallback(
      body,
      {},
      'scope',
      signal(),
      Date.parse(GLM_FALLBACK_EXPIRES_AT) + offset
    );
    assert.equal(response.status, 410);
  }
  const response = await forwardGlmFallback(
    body,
    {},
    'scope',
    signal(),
    Date.parse(GLM_FALLBACK_EXPIRES_AT) - 1
  );
  assert.equal(response.status, 503);
});

test('rejects non-loopback credential destinations and opaque continuations', async () => {
  const config = { glmFallbackBaseUrl: 'https://example.com/v1', glmFallbackApiKey: 'test-only' };
  assert.equal((await forwardGlmFallback(body, config, 'scope', signal(), 0)).status, 503);
  config.glmFallbackBaseUrl = 'http://127.0.0.1:1/v1';
  for (const state of [
    { previous_response_id: 'resp_other_account' },
    { input: [{ type: 'reasoning', encrypted_content: 'opaque' }] },
    { input: [{ type: 'item_reference', id: 'item_other_account' }] },
  ]) {
    const request = Buffer.from(JSON.stringify({ model: GLM_FALLBACK_MODEL, ...state }));
    assert.equal((await forwardGlmFallback(request, config, 'scope', signal(), 0)).status, 409);
  }
});

const listen = async (server: http.Server): Promise<string> => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return `http://127.0.0.1:${address.port}`;
};
const close = (server: http.Server) =>
  new Promise<void>(resolve => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

test('gateway denies unauthenticated GLM dispatch before the compatibility service', async () => {
  let requests = 0;
  const upstream = http.createServer((_req, res) => {
    requests++;
    res.end('{}');
  });
  const base = await listen(upstream);
  const gateway = createModelProxyServer({
    host: '127.0.0.1',
    port: 0,
    backend: 'codex',
    upstreamBaseUrl: null,
    upstreamAuthorization: null,
    glmFallbackBaseUrl: `${base}/v1`,
    glmFallbackApiKey: 'test-only',
  });
  try {
    const url = await listen(gateway);
    for (const endpoint of ['responses', 'chat/completions']) {
      const response = await fetch(`${url}/v1/${endpoint}`, { method: 'POST', body });
      assert.ok([401, 403].includes(response.status));
      await response.text();
      assert.equal(requests, 0);
    }
  } finally {
    await close(gateway);
    await close(upstream);
  }
});

test('private bridge preserves image input, tools, stream and usage without forwarding user credentials', async () => {
  let received: any;
  const upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      received = {
        path: req.url,
        headers: req.headers,
        body: JSON.parse(Buffer.concat(chunks).toString()),
      };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        'data: {"type":"response.completed","response":{"usage":{"input_tokens":20,"input_tokens_details":{"cached_tokens":12}}}}\n\n'
      );
    });
  });
  try {
    const base = await listen(upstream);
    const request = {
      model: GLM_FALLBACK_MODEL,
      stream: true,
      input: [
        {
          role: 'user',
          content: [{ type: 'input_image', image_url: 'data:image/png;base64,fixture' }],
        },
      ],
      tools: [{ type: 'function', name: 'p1_terminal', parameters: { type: 'object' } }],
    };
    const response = await forwardGlmFallback(
      Buffer.from(JSON.stringify(request)),
      { glmFallbackBaseUrl: `${base}/v1`, glmFallbackApiKey: 'private-key' },
      'user/device/session',
      signal(),
      0
    );
    assert.match(await response.text(), /cached_tokens":12/);
    assert.equal(received.path, '/v1/responses');
    assert.deepEqual(received.body, request);
    assert.equal(received.headers.authorization, 'Bearer private-key');
    assert.equal(received.headers['x-aglit-authenticated-user-email'], undefined);
    assert.match(received.headers['x-session-affinity'], /^[a-f0-9]{64}$/);
  } finally {
    await close(upstream);
  }
});

test('native GLM chat route preserves reasoning/tool history and streams before completion', async () => {
  let received: any;
  let finish: (() => void) | undefined;
  const upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      received = {
        path: req.url,
        headers: req.headers,
        body: JSON.parse(Buffer.concat(chunks).toString()),
      };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"reasoning_content":"Checking the result."}}]}\n\n');
      finish = () =>
        res.end(
          'data: {"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":5}}\n\ndata: [DONE]\n\n'
        );
    });
  });
  const base = await listen(upstream);
  const gateway = createModelProxyServer({
    host: '127.0.0.1',
    port: 0,
    backend: 'codex',
    upstreamBaseUrl: null,
    upstreamAuthorization: null,
    allowUnsignedRequests: true,
    glmFallbackBaseUrl: `${base}/v1`,
    glmFallbackApiKey: 'private-key',
  });
  try {
    const url = await listen(gateway);
    const request = {
      model: GLM_FALLBACK_MODEL,
      stream: true,
      reasoning_effort: 'high',
      messages: [
        { role: 'user', content: 'Verify the readiness result.' },
        {
          role: 'assistant',
          content: null,
          reasoning_content: 'Read the actual readiness result.',
          tool_calls: [
            {
              id: 'call-ready',
              type: 'function',
              function: { name: 'record_result', arguments: '{"reason":"Verify readiness."}' },
            },
          ],
        },
        { role: 'tool', tool_call_id: 'call-ready', content: 'ready' },
      ],
      tools: [
        { type: 'function', function: { name: 'record_result', parameters: { type: 'object' } } },
      ],
    };
    const response = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/json' },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-aglit-model-route'), GLM_FALLBACK_MODEL);
    assert.equal(response.headers.get('x-aglit-codex-mcp-rewrite'), null);
    const reader = response.body!.getReader();
    const first = await reader.read();
    assert.match(Buffer.from(first.value!).toString(), /Checking the result/);
    assert.equal(received.path, '/v1/chat/completions');
    assert.deepEqual(received.body, request);
    assert.equal(received.headers.authorization, 'Bearer private-key');
    finish!();
    while (!(await reader.read()).done) {
      /* consume final usage */
    }
  } finally {
    finish?.();
    await close(gateway);
    await close(upstream);
  }
});
