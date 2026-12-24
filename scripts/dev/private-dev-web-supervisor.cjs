'use strict';
const net = require('node:net');
const http = require('node:http');
const {fork, execFile} = require('node:child_process');

// Blue-green front for private Dev web. The public loopback ports live in this
// small process and never close. Vite graphs live in a replaceable backend
// process: retired Vite generations stay pinned in memory, so a backend must be
// recycled now and then. The replacement is started and warmed first, and only
// then does new traffic flip to it. Pages on the old backend reconnect once to a
// warm server instead of every surface hitting "Aglit Dev is starting".
const SURFACES = [['app', 58888, '/'], ['website', 58889, '/'], ['desktop', 58884, '/remote-access/']];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Vite generations are not the only thing a backend retains: dependency
// optimizer runs and module graphs still pile up between generation budgets
// (measured 1.5 GB after 4.4 h, 4.4 GB after 30 h on Agle, mostly compressed).
// A freshly warmed backend is already about 1 GB, so the ceiling sits above
// that baseline and recycles roughly every six hours at the observed growth.
// RSS hides compressed and swapped pages, so read the macOS footprint that
// top reports and recycle through the same warm flip above a ceiling.
const MEMORY_CEILING_MB = Number(process.env.AGLIT_DEV_WEB_MAX_MB) || 1800;
const MEMORY_CHECK_MS = 2 * 60_000;
// A backend never unloads a surface: closed Vite graphs stay pinned. A surface with
// no connection for this long is left out of the next backend, and starts again on
// demand like any surface that was never opened.
const SURFACE_IDLE_MS = 30 * 60_000;
// Loaded surfaces that no client holds open or has used within the idle time.
const idleSurfaces = (used, now, idleMs = SURFACE_IDLE_MS) => [...used]
  .filter(([, use]) => !use.open && now - use.lastUsedAt >= idleMs).map(([surface]) => surface);
const parseTopMemory = value => {
  const match = /^([\d.]+)([BKMG])/.exec(String(value || '').trim());
  if (!match) return undefined;
  return Number(match[1]) * {B: 1 / 1048576, K: 1 / 1024, M: 1, G: 1024}[match[2]];
};
const footprintMb = pid => new Promise(resolve => {
  if (process.platform !== 'darwin') {
    execFile('ps', ['-o', 'rss=', '-p', String(pid)], (error, stdout) => resolve(error ? undefined : Number(stdout) / 1024 || undefined));
    return;
  }
  execFile('top', ['-l', '1', '-pid', String(pid), '-stats', 'pid,mem'], {timeout: 30_000}, (error, stdout) => {
    if (error) {resolve(undefined); return;}
    const row = stdout.split('\n').map(line => line.trim().split(/\s+/)).find(fields => fields[0] === String(pid));
    resolve(parseTopMemory(row?.[1]));
  });
});

async function supervise({script, startupWaitMs = 12_000, warmDeadlineMs = 4 * 60_000}) {
  const alive = new Set();
  const used = new Map();
  let current;
  let replacing;
  let recovering;
  let stopping = false;
  let generation = 0;
  let waiters = [];

  const setCurrent = backend => {
    current = backend;
    for (const wake of waiters) wake();
    waiters = [];
  };
  const waitForCurrent = ms => current ? Promise.resolve(current) : new Promise(resolve => {
    const wake = () => {clearTimeout(timer); resolve(current);};
    const timer = setTimeout(() => {waiters = waiters.filter(item => item !== wake); resolve(undefined);}, ms);
    waiters.push(wake);
  });

  const spawnBackend = () => new Promise((resolve, reject) => {
    const backend = {id: ++generation, ports: undefined, sockets: new Set(), exited: false};
    backend.child = fork(script, ['--backend'], {stdio: ['ignore', 'inherit', 'inherit', 'ipc']});
    alive.add(backend);
    backend.child.on('message', message => {
      if (message?.type === 'ready' && !backend.ports) {
        backend.ports = message.ports;
        resolve(backend);
      } else if (message?.type === 'recycle' && backend === current) {
        void replace('Vite generation budget reached');
      }
    });
    backend.child.once('exit', (code, signal) => {
      backend.exited = true;
      alive.delete(backend);
      for (const socket of backend.sockets) socket.destroy();
      if (!backend.ports) {reject(Error(`Private development web backend exited during startup (${signal || code})`)); return;}
      if (backend === current && !stopping) {
        console.error('Private development web backend exited unexpectedly:', signal || code);
        current = undefined;
        if (!replacing) void recover();
      }
    });
  });

  const recover = () => recovering ||= (async () => {
    let delay = 1000;
    while (!stopping && !current) {
      try {
        const backend = await spawnBackend();
        if (stopping) {backend.child.kill('SIGTERM'); break;}
        setCurrent(backend);
        console.log('Private development web backend ready:', backend.id);
      } catch (error) {
        console.error(error.message);
        await sleep(delay);
        delay = Math.min(delay * 2, 30_000);
      }
    }
  })().finally(() => {recovering = undefined;});

  // Load each surface agents have used, so the flip lands on a graph whose
  // config and dependency optimizer are already done. Any non-503 is ready.
  const warm = backend => {
    const deadline = Date.now() + warmDeadlineMs;
    return Promise.all(SURFACES.filter(([surface]) => used.has(surface)).map(async ([surface, , pathname]) => {
      for (;;) {
        if (backend.exited) throw Error('Backend exited while warming');
        const status = await new Promise(resolve => {
          const request = http.get({host: '127.0.0.1', port: backend.ports[surface], path: pathname}, response => {
            response.resume();
            resolve(response.statusCode);
          });
          request.setTimeout(30_000, () => request.destroy());
          request.once('error', () => resolve(0));
        });
        if (status && status !== 503) return;
        if (Date.now() > deadline) throw Error(`Surface did not warm: ${surface}`);
        await sleep(1000);
      }
    }));
  };

  const retire = backend => {
    if (backend.exited) return;
    backend.child.send({type: 'shutdown'}, () => {});
    setTimeout(() => {if (!backend.exited) backend.child.kill('SIGKILL');}, 20_000).unref();
  };

  const replace = reason => replacing ||= (async () => {
    const previous = current;
    console.log('Starting warm private development web backend:', reason);
    let next;
    try {
      next = await spawnBackend();
      await warm(next);
    } catch (error) {
      console.error('Warm private development web backend failed; keeping the current one:', error.message);
      next?.child.kill('SIGTERM');
      if (!current) void recover();
      else if (!stopping) setTimeout(() => {if (current === previous) void replace(reason);}, 30_000).unref();
      return;
    }
    if (stopping) {next.child.kill('SIGTERM'); return;}
    setCurrent(next);
    console.log('Switched private development web to warm backend:', next.id);
    if (previous) retire(previous);
  })().finally(() => {replacing = undefined;});

  const unavailable = socket => {
    const body = 'Aglit Dev is starting. Try again shortly.\n';
    socket.resume();
    // Flip contract: this 503 never reached a backend, so dev clients may retry it.
    socket.end('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 3\r\nX-Aglit-Dev-Unavailable: starting\r\n' +
      'Cache-Control: no-store\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\n' +
      'Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
    socket.destroySoon();
  };

  // TCP forwarding carries HTTP and HMR upgrades without rewriting anything.
  const listeners = await Promise.all(SURFACES.map(([surface, port]) => new Promise((resolve, reject) => {
    const server = net.createServer({pauseOnConnect: true}, async socket => {
      socket.on('error', () => socket.destroy());
      const use = used.get(surface) ?? {open: 0};
      used.set(surface, use);
      use.open++;
      use.lastUsedAt = Date.now();
      socket.once('close', () => {use.open--; use.lastUsedAt = Date.now();});
      const backend = await waitForCurrent(startupWaitMs);
      if (socket.destroyed) return;
      if (!backend || backend.exited) {unavailable(socket); return;}
      backend.sockets.add(socket);
      socket.once('close', () => backend.sockets.delete(socket));
      const upstream = net.connect({host: '127.0.0.1', port: backend.ports[surface]});
      upstream.on('error', () => socket.destroy());
      socket.once('close', () => upstream.destroy());
      upstream.once('close', () => socket.destroy());
      upstream.once('connect', () => {
        if (socket.destroyed) {upstream.destroy(); return;}
        socket.pipe(upstream).pipe(socket);
        socket.resume();
      });
    });
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  })));
  console.log('Private development web available on demand on loopback ports 58884, 58888 and 58889');
  void recover();

  const stop = async () => {
    if (stopping) return;
    stopping = true;
    for (const listener of listeners) listener.close();
    const deadline = setTimeout(() => {
      console.error('Private development web did not shut down within 15 seconds');
      for (const backend of alive) backend.child.kill('SIGKILL');
      process.exit(1);
    }, 15_000);
    deadline.unref();
    await Promise.all([...alive].map(backend => new Promise(resolve => {
      backend.child.once('exit', resolve);
      backend.child.kill('SIGTERM');
    })));
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
  // Agents swap to a fresh backend without dropping the public ports:
  // kill -USR2 <supervisor pid>
  process.on('SIGUSR2', () => {if (current && !stopping) void replace('requested');});
  // Give each backend 20 minutes before judging it, so a fresh backend that
  // warms above the ceiling cannot trigger back-to-back recycles.
  let judged, judgedSince = 0;
  setInterval(async () => {
    const backend = current;
    if (backend !== judged) {judged = backend; judgedSince = Date.now(); return;}
    if (!backend || replacing || stopping || Date.now() - judgedSince < 20 * 60_000) return;
    const idle = idleSurfaces(used, Date.now());
    if (idle.length) {
      for (const surface of idle) used.delete(surface);
      void replace(`releasing unused surfaces: ${idle.join(', ')}`);
      return;
    }
    const megabytes = await footprintMb(backend.child.pid);
    if (megabytes === undefined || megabytes < MEMORY_CEILING_MB || backend !== current || replacing) return;
    void replace(`memory ceiling (${Math.round(megabytes)} MB > ${MEMORY_CEILING_MB} MB)`);
  }, MEMORY_CHECK_MS).unref();
}

module.exports = {supervise, parseTopMemory, idleSurfaces};
