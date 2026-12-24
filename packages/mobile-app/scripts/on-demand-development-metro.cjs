'use strict';
const http = require('node:http');
const net = require('node:net');
const {setTimeout: delay} = require('node:timers/promises');
const {superviseDevelopmentMetro} = require('./supervise-development-metro.cjs');

// Metro holds about 2 GB once it has built the app, and nothing needs it while no
// Dev phone is open. This front owns the public loopback port and never closes it.
// Metro itself runs on a private port: the first client request starts it, and it
// stops again once no client has used it for a while. The Dev app probes every 15
// seconds and keeps its built-in interface until Metro answers, so a cold start
// only delays the live bundle.
const IDLE_MS = 15 * 60_000;
const START_WAIT_MS = 60_000;
const START_DEADLINE_MS = 10 * 60_000;
const RETRY_DELAY_MS = 30_000;
const STOP_GRACE_MS = 5000;

const availablePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const {port} = probe.address();
    probe.close(error => error ? reject(error) : resolve(port));
  });
});

function serveDevelopmentMetroOnDemand({
  launch, metroOrigin, port = 57882, idleMs = IDLE_MS, startWaitMs = START_WAIT_MS,
  supervise = superviseDevelopmentMetro,
}) {
  let metro, starting, retryAt = 0, active = 0, lastUsedAt = Date.now(), closing = false;
  const running = new Set();

  const stopMetro = (instance, reason) => {
    if (instance.stopping || instance.exited) return;
    instance.stopping = true;
    if (metro === instance) metro = undefined;
    console.info(`Dev Metro stopping: ${reason}`);
    instance.child.kill('SIGTERM');
    setTimeout(() => {if (!instance.exited) instance.child.kill('SIGKILL');}, STOP_GRACE_MS).unref();
  };

  const startMetro = async () => {
    // One Metro at a time: a stopping one still owns the shared transform cache.
    await Promise.all([...running].map(instance => instance.done));
    const privatePort = await availablePort();
    if (closing) throw Error('Dev Metro is shutting down');
    const startedAt = Date.now();
    const instance = {child: launch(privatePort), port: privatePort, exited: false, stopping: false};
    running.add(instance);
    instance.done = new Promise(resolve => {
      const ended = detail => {
        if (instance.exited) return;
        instance.exited = true;
        running.delete(instance);
        if (metro === instance) metro = undefined;
        if (!instance.stopping) console.error(`Dev Metro ended: ${detail}; the next client request starts it again`);
        resolve();
      };
      instance.child.once('error', error => ended(error.message));
      instance.child.once('exit', (code, signal) => ended(signal || `exit ${code}`));
    });
    while (!instance.exited && !instance.stopping && !closing) {
      const ready = await fetch(`http://127.0.0.1:${privatePort}/status`, {method: 'HEAD', signal: AbortSignal.timeout(15_000)})
        .then(response => response.ok, () => false);
      if (ready && !instance.exited) {
        metro = instance;
        lastUsedAt = Date.now();
        supervise(instance.child, metroOrigin, privatePort);
        console.info(`Dev Metro started for a client in ${Date.now() - startedAt} ms`);
        return instance;
      }
      if (Date.now() - startedAt > START_DEADLINE_MS) stopMetro(instance, 'it did not become ready');
      await delay(250);
    }
    throw Error('Dev Metro stopped before it was ready');
  };

  const ensureMetro = () => {
    if (metro) return Promise.resolve(metro);
    if (!starting) {
      if (closing || Date.now() < retryAt) return Promise.reject(Error('Dev Metro is not available yet'));
      starting = startMetro().catch(error => {
        retryAt = Date.now() + RETRY_DELAY_MS;
        console.error(error.message);
        throw error;
      }).finally(() => {starting = undefined;});
      starting.catch(() => {});
    }
    return Promise.race([starting, delay(startWaitMs, undefined, {ref: false}).then(() => {
      throw Error('Dev Metro is still starting');
    })]);
  };

  const use = () => {
    active++;
    lastUsedAt = Date.now();
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      active--;
      lastUsedAt = Date.now();
    };
  };
  const unavailable = {
    'Retry-After': '3', 'X-Aglit-Dev-Unavailable': 'starting', 'Cache-Control': 'no-store',
    'Content-Type': 'text/plain; charset=utf-8',
  };

  const server = http.createServer(async (request, response) => {
    request.on('error', () => {});
    response.on('error', () => {});
    // Health checks read this path. They neither start Metro nor keep it running;
    // while it runs, they see its real answer.
    const status = request.url.split('?')[0] === '/status';
    if (status && !metro) {
      response.writeHead(200, {'Content-Type': 'text/plain', 'X-Aglit-Dev-Metro': starting ? 'starting' : 'on-demand'});
      response.end('packager-status:running');
      return;
    }
    if (!status) response.once('close', use());
    let target;
    try { target = await ensureMetro(); }
    catch {
      if (!response.destroyed) response.writeHead(503, unavailable).end('Aglit Dev Metro is starting. Try again shortly.\n');
      return;
    }
    if (response.destroyed) return;
    const upstream = http.request({
      host: '127.0.0.1', port: target.port, method: request.method, path: request.url,
      headers: request.rawHeaders, agent: false,
    }, reply => {
      response.writeHead(reply.statusCode, reply.statusMessage, reply.rawHeaders);
      response.flushHeaders();
      reply.once('error', () => response.destroy());
      reply.once('aborted', () => response.destroy());
      reply.pipe(response);
    });
    upstream.once('error', () => {
      if (response.headersSent) response.destroy();
      else if (!response.destroyed) response.writeHead(503, unavailable).end('Aglit Dev Metro restarted. Try again shortly.\n');
    });
    response.once('close', () => upstream.destroy());
    request.pipe(upstream);
  });

  // Hot reload and debugger sockets keep Metro in use for as long as they are open.
  server.on('upgrade', async (request, socket, head) => {
    socket.on('error', () => socket.destroy());
    socket.once('close', use());
    let target;
    try { target = await ensureMetro(); } catch { socket.destroy(); return; }
    if (socket.destroyed) return;
    const upstream = net.connect({host: '127.0.0.1', port: target.port});
    upstream.on('error', () => socket.destroy());
    upstream.once('close', () => socket.destroy());
    socket.once('close', () => upstream.destroy());
    upstream.once('connect', () => {
      let text = `${request.method} ${request.url} HTTP/${request.httpVersion}\r\n`;
      for (let i = 0; i < request.rawHeaders.length; i += 2) text += `${request.rawHeaders[i]}: ${request.rawHeaders[i + 1]}\r\n`;
      upstream.write(text + '\r\n', 'latin1');
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
  });

  setInterval(() => {
    if (metro && !active && Date.now() - lastUsedAt >= idleMs) stopMetro(metro, 'no client has used it recently');
  }, Math.min(30_000, idleMs)).unref();

  const close = async () => {
    if (closing) return;
    closing = true;
    server.close();
    for (const instance of [...running]) stopMetro(instance, 'the launcher is shutting down');
    await Promise.all([...running].map(instance => instance.done));
  };
  server.listen(port, '127.0.0.1', () => console.info(`Dev Metro available on demand on loopback port ${port}`));
  return {server, close};
}
module.exports = {serveDevelopmentMetroOnDemand};
