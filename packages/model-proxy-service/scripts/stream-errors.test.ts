import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createModelProxyServer } from '../src/server';

const listen = (server: http.Server): Promise<number> => new Promise(resolve => {
  server.listen(0, '127.0.0.1', () => resolve((server.address() as import('node:net').AddressInfo).port));
});
const close = (server: http.Server): Promise<void> => new Promise(resolve => {
  server.close(() => resolve());
  server.closeAllConnections();
});

test('forwards semantic errors, detects incomplete streams, and records HTTP 200 failures', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'model-stream-errors-'));
  const logPath = join(dir, 'requests.jsonl');
  const backend = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const mode = new URL(req.url!, 'http://localhost').searchParams.get('mode');
      if (mode === 'quota') {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'usage_limit_reached', message: 'Quota exhausted' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"type":"response.created","response":{"id":"fixture"}}\n\n');
      if (mode === 'disconnect') {
        setTimeout(() => res.destroy(), 30);
        return;
      }
      if (mode === 'incomplete') {
        res.end('data: {"type":"response.output_text.delta","delta":"partial"}');
        return;
      }
      const event = mode === 'terminal-incomplete'
        ? { type: 'response.incomplete', response: { id: 'fixture', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } }
        : mode === 'failed'
        ? { type: 'response.failed', response: { status: 'failed', error: { code: 'server_error', message: 'Internal server error' } } }
        : mode === 'error'
          ? { type: 'error', code: 'server_error', message: 'Internal server error' }
          : { type: 'response.completed', response: { id: 'fixture', status: 'completed', output: [] } };
      const data = 'data: ' + JSON.stringify(event) + '\n\n';
      res.write(data.slice(0, 19));
      setTimeout(() => res.end(data.slice(19)), 10);
    });
  });
  const port = await listen(backend);
  const proxy = createModelProxyServer({
    host: '127.0.0.1', port: 0, backend: 'proxy',
    upstreamBaseUrl: `http://127.0.0.1:${port}`, upstreamAuthorization: null,
    allowUnsignedRequests: true, requestLogPath: logPath,
  });
  const proxyPort = await listen(proxy);
  try {
    for (const mode of ['error', 'failed', 'incomplete', 'disconnect', 'completed', 'terminal-incomplete', 'quota']) {
      const response = await fetch(`http://127.0.0.1:${proxyPort}/v1/responses?mode=${mode}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'fixture', input: 'fixture', stream: true }),
      });
      const body = await response.text();
      assert.equal(response.status, mode === 'quota' ? 429 : 200);
      const logs = readFileSync(logPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const record = logs.at(-1);
      if (mode === 'completed') {
        assert.equal(record.responseCompleted, true);
        assert.equal(record.responseError, undefined);
        assert.equal(body.includes('"type":"error"'), false);
      } else if (mode === 'terminal-incomplete') {
        assert.match(body, /max_output_tokens/);
        assert.equal(body.includes('stream_incomplete'), false);
        assert.equal(record.responseError, undefined);
      } else if (mode === 'quota') {
        assert.match(body, /usage_limit_reached/);
        assert.match(record.responseErrorSample, /Quota exhausted/);
      } else {
        const code = mode === 'incomplete' ? 'stream_incomplete' : mode === 'disconnect' ? 'upstream_stream_error' : 'server_error';
        assert.equal(record.responseError.code, code);
        assert.match(body, new RegExp(code));
        assert.equal(record.responseCompleted, undefined);
        assert.equal((body.match(new RegExp(code, 'g')) ?? []).length, 1);
      }
    }
  } finally {
    await close(proxy); await close(backend);
    rmSync(dir, { recursive: true, force: true });
  }
});
