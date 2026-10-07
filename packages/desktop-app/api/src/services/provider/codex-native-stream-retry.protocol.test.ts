/** @jest-environment node */
import 'reflect-metadata';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { once } from 'events';
import { spawnCodexNativeInvocation } from './codex-native-invocation';

it('the bundled provider retries an idle stream and exposes progress before resuming', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-stream-retry-'));
  const sockets = new Set<import('net').Socket>();
  let requests = 0;
  let handle: ReturnType<typeof spawnCodexNativeInvocation> | undefined;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.method !== 'POST') { res.writeHead(404); res.end(); return; }
      requests++;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (requests === 1) {
        // Match the observed incomplete SSE: data arrives, completion never does.
        res.write('data: {"type":"response.created","response":{"id":"idle"}}\n\n');
        return;
      }
      const item = {
        id: 'resumed', type: 'message', role: 'assistant', phase: 'final_answer',
        content: [{ type: 'output_text', text: 'Resumed', annotations: [] }],
      };
      res.write('data: ' + JSON.stringify({ type: 'response.output_item.done', output_index: 0, item }) + '\n\n');
      res.end('data: ' + JSON.stringify({
        type: 'response.completed',
        response: { id: 'done', status: 'completed', output: [item],
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
      }) + '\n\n');
    });
  });
  server.on('connection', socket => {
    sockets.add(socket); socket.once('close', () => sockets.delete(socket));
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as import('net').AddressInfo).port;
    fs.writeFileSync(path.join(dir, 'config.toml'),
      'model="gpt-6.1-sol"\nmodel_provider="fixture"\n' +
      '[model_providers.fixture]\nname="fixture"\n' +
      'base_url="http://127.0.0.1:' + port + '/v1"\nwire_api="responses"\n' +
      'requires_openai_auth=false\nsupports_websockets=false\n' +
      'stream_idle_timeout_ms=100\nstream_max_retries=2\n');
    const cli = require.resolve('@openai/codex/bin/codex.js');
    handle = spawnCodexNativeInvocation({
      command: process.execPath, args: [cli, 'app-server', '--stdio'],
      env: { ...process.env, CODEX_HOME: dir }, cwd: dir, sessionId: 'fixture',
      guard: undefined as any, input: { prompt: 'Fixture request' },
      mailbox: { peekNativeUserEntries: () => [], acknowledgeNativeUserEntry: () => {} },
      displayCommand: 'isolated SSE fixture', cleanupFn: async () => {}, terminateFn: async () => {},
    });
    const events: any[] = [];
    handle.stdout.on('data', line => events.push(JSON.parse(String(line))));
    const code = await new Promise<number | null>((resolve, reject) => {
      handle!.onExit(resolve); handle!.onError(reject);
    });
    expect(code).toBe(0);
    expect(requests).toBe(2);
    const retry = events.findIndex(event => event.item?.id === 'native-retry-1');
    const completed = events.findIndex(event => event.type === 'turn.completed');
    expect(retry).toBeGreaterThanOrEqual(0);
    expect(completed).toBeGreaterThan(retry);
    expect(events.some(event => event.type === 'turn.failed')).toBe(false);
  } finally {
    if (handle) await handle.kill('SIGTERM');
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}, 30_000);