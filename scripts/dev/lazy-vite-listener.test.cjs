'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {once} = require('node:events');
const {createServer} = require('node:http');
const {listenLazyVite} = require('./lazy-vite-listener.cjs');

test('real Vite stays cold, serves concurrent requests, sends HMR and survives restart', async () => {
  const {createServer} = await import('vite');
  const {WebSocket} = require('ws');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-lazy-vite-'));
  let starts = 0;
  let vite;
  let socket;
  const listener = await listenLazyVite({port: 0, create: async () => {
    starts++;
    vite = await createServer({root, configFile: false, logLevel: 'silent',
      server: {host: '127.0.0.1', port: 0, strictPort: false, hmr: {path: '/__test_hmr'}},
      cacheDir: path.join(root, '.vite'), optimizeDeps: {noDiscovery: true, include: []}});
    return vite;
  }});
  try {
    await fs.writeFile(path.join(root, 'index.html'), '<h1>lazy surface</h1><script type="module" src="/main.js"></script>');
    await fs.writeFile(path.join(root, 'main.js'), 'export const value = 1; if (import.meta.hot) import.meta.hot.accept();');
    assert.equal(starts, 0, 'listening alone must not create a Vite graph');
    const origin = `http://127.0.0.1:${listener.port}`;
    const request = url => fetch(url, {headers: {connection: 'close'}});
    const pages = await Promise.all(Array.from({length: 4}, async () => (await request(origin)).text()));
    assert.ok(pages.every(text => text.includes('lazy surface') && text.includes('/@vite/client')));
    assert.equal(starts, 1, 'concurrent cold clients share initialization');
    assert.match(await (await request(origin + '/main.js')).text(), /value = 1/);
    const token = vite.config.webSocketToken;
    socket = new WebSocket(origin.replace('http:', 'ws:') + '/__test_hmr?token=' + token, 'vite-hmr');
    const update = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('No HMR update through public listener')), 10000);
      socket.on('error', reject);
      socket.on('message', data => {
        const value = JSON.parse(String(data));
        if (value.type === 'connected') {
          void fs.writeFile(path.join(root, 'main.js'), 'export const value = 2; if (import.meta.hot) import.meta.hot.accept();');
        }
        if (value.type === 'update') {clearTimeout(timeout); resolve(value);}
      });
    });
    assert.equal((await update).updates[0].path, '/main.js');
    socket.close();
    await vite.restart();
    assert.match(await (await request(origin + '/main.js')).text(), /value = 2/);
    assert.equal(starts, 1);
  } finally {
    socket?.terminate();
    await listener.close();
    await fs.rm(root, {recursive: true, force: true});
  }
});

test('a failed cold start closes its graph and the next request retries', async () => {
  const http = require('node:http');
  let starts = 0;
  let failedClosed = false;
  const server = http.createServer((_request, response) => response.end('recovered module'));
  const listener = await listenLazyVite({port: 0, create: async () => {
    starts++;
    if (starts === 1) return {
      httpServer: server,
      async listen() { throw Error('synthetic cold-start failure'); },
      async close() { failedClosed = true; },
    };
    return {
      httpServer: server,
      async listen() { await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); },
      async close() { if (server.listening) await new Promise(resolve => server.close(resolve)); },
    };
  }});
  try {
    const origin = 'http://127.0.0.1:' + listener.port;
    const request = () => fetch(origin, {headers: {connection: 'close'}, signal: AbortSignal.timeout(3000)});
    const failed = await request();
    assert.equal(failed.status, 503);
    assert.equal(failed.headers.get('retry-after'), '3');
    assert.equal(failedClosed, true, 'failed Vite graph must release watchers and ports');
    assert.equal(await (await request()).text(), 'recovered module');
    assert.equal(starts, 2);
  } finally { await listener.close(); }
});


test('slow cold start gives clients a retry while the same graph keeps compiling', {timeout: 5000}, async () => {
  let starts = 0;
  let finishStartup;
  const blocked = new Promise(resolve => { finishStartup = resolve; });
  let onColdStartStalled;
  const stalled = new Promise(resolve => { onColdStartStalled = resolve; });
  const listener = await listenLazyVite({port: 0, startupWaitMs: 45,
    coldStartDeadlineMs: 110, onColdStartStalled, create: async () => {
    starts++;
    await blocked;
    const httpServer = createServer((_request, response) => response.end('ready'));
    return {
      httpServer,
      async listen() { await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve)); },
      async close() { await new Promise(resolve => httpServer.close(resolve)); },
    };
  }});
  const request = () => fetch('http://127.0.0.1:' + listener.port, {headers: {connection: 'close'}});
  try {
    const waiting = await Promise.all([request(), request()]);
    for (const response of waiting) {
      assert.equal(response.status, 503);
      assert.equal(response.headers.get('retry-after'), '3');
      assert.match(await response.text(), /Dev is starting/);
    }
    assert.equal(starts, 1);
    await stalled;
    finishStartup();
    assert.equal(await (await request()).text(), 'ready');
    assert.equal(starts, 1);
  } finally {
    finishStartup();
    await listener.close();
  }
});

test('an idle graph closes despite HTTP keep-alive and rebuilds on demand', {timeout: 5000}, async () => {
  let starts = 0;
  let httpServer;
  const listener = await listenLazyVite({port: 0, idleMs: 250, create: async () => {
    const generation = ++starts;
    httpServer = createServer((_request, response) => response.end(String(generation)));
    const server = httpServer;
    return {
      httpServer: server,
      async listen() { await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); },
      async close() { await new Promise(resolve => server.close(resolve)); },
    };
  }});
  const {Agent, get} = require('node:http');
  const agent = new Agent({keepAlive: true});
  const request = () => new Promise((resolve, reject) => {
    get(`http://127.0.0.1:${listener.port}`, {agent}, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {body += chunk;});
      response.once('end', () => resolve(body));
      response.once('error', reject);
    }).once('error', reject);
  });
  try {
    assert.equal(await request(), '1');
    const [idleSocket] = Object.values(agent.freeSockets).flat();
    assert.ok(idleSocket);
    await Promise.all([once(httpServer, 'close'), once(idleSocket, 'close')]);
    assert.equal(await request(), '2');
  } finally {
    agent.destroy();
    await listener.close();
  }
});

test('a failed HMR notification closes the previous graph and keeps the replacement', {timeout: 5000}, async () => {
  let starts = 0;
  let retired = 0;
  const listener = await listenLazyVite({port: 0, create: async () => {
    const generation = ++starts;
    const httpServer = createServer((_request, response) => response.end(String(generation)));
    return {
      httpServer,
      ws: {send() { throw Error('synthetic HMR notification failure'); }},
      async listen() { await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve)); },
      async close() {
        await new Promise(resolve => httpServer.close(resolve));
        retired = generation;
      },
    };
  }});
  const request = () => fetch(`http://127.0.0.1:${listener.port}`, {headers: {connection: 'close'}});
  try {
    assert.equal(await (await request()).text(), '1');
    await assert.rejects(listener.reload(), /synthetic HMR notification failure/);
    assert.equal(retired, 1);
    assert.equal(await (await request()).text(), '2');
  } finally {
    await listener.close();
  }
});
