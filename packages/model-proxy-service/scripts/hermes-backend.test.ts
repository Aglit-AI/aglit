import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createModelProxyServer } from '../src/server.js';

const listen = (server: http.Server): Promise<number> =>
  new Promise(resolve =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port))
  );
const close = (server: http.Server): Promise<void> =>
  new Promise(resolve => server.close(() => resolve()));

test('Hermes backend stays behind gateway verification and preserves inference/route metadata', async () => {
  const calls: { body: string; auth: string; pool: string; session: string }[] = [];
  const backend = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    calls.push({
      body: Buffer.concat(chunks).toString(),
      auth: String(req.headers.authorization),
      pool: String(req.headers['x-aglit-model-account-pool-id']),
      session: String(req.headers['x-aglit-session-id']),
    });
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'x-aglit-model-route': 'gpt-5.6-sol',
      'x-aglit-routed-provider': 'openai-codex',
      'x-aglit-routed-account-id': 'account-b',
      'x-aglit-upstream-attempts': '2',
    });
    res.end(
      'data: {"type":"response.output_item.done","item":{"type":"custom_tool_call","name":"exec_command","input":"pwd"}}\n\n'
    );
  });
  const port = await listen(backend);
  const config = {
    host: '127.0.0.1',
    port: 0,
    backend: 'codex' as const,
    upstreamBaseUrl: null,
    upstreamAuthorization: null,
    hermesBackendBaseUrl: `http://127.0.0.1:${port}/v1`,
    hermesBackendAuthorization: 'Bearer backend-only',
  };
  const locked = createModelProxyServer(config);
  const lockedPort = await listen(locked);
  const proxy = createModelProxyServer({ ...config, allowUnsignedRequests: true });
  const proxyPort = await listen(proxy);
  const body = JSON.stringify({
    model: 'gpt-5.6-sol',
    input: 'check',
    tools: [{ type: 'custom', name: 'exec_command' }],
    stream: true,
  });
  try {
    const denied = await fetch(`http://127.0.0.1:${lockedPort}/v1/responses`, {
      method: 'POST',
      body,
    });
    assert.equal(denied.status, 401);
    await denied.text();
    assert.equal(calls.length, 0);
    const reply = await fetch(`http://127.0.0.1:${proxyPort}/v1/responses`, {
      method: 'POST',
      body,
      headers: { 'x-aglit-session-id': 'test-chat' },
    });
    assert.equal(reply.status, 200);
    assert.match(await reply.text(), /custom_tool_call/);
    assert.equal(reply.headers.get('x-aglit-routed-account-id'), 'account-b');
    assert.deepEqual(calls, [
      { body, auth: 'Bearer backend-only', pool: 'default', session: 'test-chat' },
    ]);
  } finally {
    await close(locked);
    await close(proxy);
    await close(backend);
  }
});
