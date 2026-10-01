import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import test from 'node:test';
import { createGenerationProxyAgent } from '../../packages/desktop-app/api/src/services/deploy/generation-proxy-agent';

async function backend() {
  const source = [
    "const http = require('node:http');",
    "const { parentPort } = require('node:worker_threads');",
    'let mutations = 0;',
    "const server = http.createServer((req, res) => { req.resume(); if (req.method === 'POST') mutations++; if (req.url === '/warm') setTimeout(() => server.closeIdleConnections(), 25); const delay = req.url === '/slow' ? 150 : 0; setTimeout(() => res.end(JSON.stringify({ mutations })), delay); });",
    "server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));",
  ].join(';');
  const worker = new Worker(source, { eval: true });
  const [port] = await once(worker, 'message');
  return { worker, port: port as number };
}

function request(agent: http.Agent, port: number, path: string, method = 'GET') {
  return new Promise<{ mutations: number }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, agent }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', value => {
        body += value;
      });
      res.on('end', () => resolve(JSON.parse(body)));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

async function idleRace(agent: http.Agent, port: number) {
  await request(agent, port, '/warm');
  // Let Node place the socket in its free pool, then reproduce a busy Electron loop
  // while the independent backend closes it. Start the next request before FIN is read.
  await new Promise<void>(resolve => setImmediate(resolve));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  return request(agent, port, '/mutate', 'POST');
}

test('reproduces the idle keep-alive reset seen on the managed supervisor', async () => {
  const { worker, port } = await backend();
  const agent = new http.Agent({ keepAlive: true, maxSockets: 4 });
  try {
    await assert.rejects(
      idleRace(agent, port),
      (error: NodeJS.ErrnoException) => error.code === 'ECONNRESET'
    );
  } finally {
    agent.destroy();
    await worker.terminate();
  }
});

test('fresh bounded localhost connections survive that race without replaying a mutation', async () => {
  const { worker, port } = await backend();
  const agent = createGenerationProxyAgent(4);
  try {
    assert.equal((await idleRace(agent, port)).mutations, 1);
    assert.equal((await request(agent, port, '/slow', 'POST')).mutations, 2);
    assert.equal(agent.maxSockets, 4);
  } finally {
    agent.destroy();
    await worker.terminate();
  }
});
