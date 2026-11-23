'use strict';
const net = require('node:net');

// Keep the public port stable while loading each independent Vite graph only
// when used. TCP forwarding also carries HMR upgrades without rewriting URLs.
async function listenLazyVite({
  port, create,
  // Vite 8's native resolver plugin keeps JS callbacks alive after close(), so every
  // retired generation permanently pins its module graph (40-95 MB each; 42 of them
  // reached 4 GB). Idle retirement therefore frees nothing and only multiplies
  // generations; it is opt-in (finite idleMs) and off by default.
  idleMs = Infinity, startupWaitMs = 12_000,
  coldStartDeadlineMs = 5 * 60 * 1000, onColdStartStalled,
  // After this many generations, ask the supervisor to recycle the process
  // (the only way to release the pinned graphs) instead of creating another one.
  maxGenerations = 4, onGenerationBudgetExceeded,
}) {
  let generations = 0;
  let starting;
  let vite;
  let closed = false;
  let idleTimer;
  let retiring = Promise.resolve();
  let reloading = Promise.resolve();
  const sockets = new Set();
  let active = 0;
  const cancelIdleClose = () => {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  };
  const scheduleIdleClose = () => {
    if (closed || active || !vite || !Number.isFinite(idleMs)) return;
    cancelIdleClose();
    const timer = setTimeout(() => {
      reloading = reloading.catch(() => {}).then(async () => {
        if (closed || idleTimer !== timer || active || !vite) return;
        idleTimer = undefined;
        const previous = vite;
        vite = undefined;
        starting = undefined;
        // Close the old generation's keep-alive transports before Vite closes.
        for (const socket of sockets) socket.destroy();
        retiring = Promise.resolve().then(() => previous.close());
        await retiring;
      }).catch(error => console.error('Idle development surface cleanup failed:', error.message));
    }, idleMs);
    idleTimer = timer;
    timer.unref();
  };
  const beginActivity = () => {
    active++;
    cancelIdleClose();
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      active--;
      scheduleIdleClose();
    };
  };
  const listen = async server => {
    const http = server.httpServer;
    http.prependListener('request', (_request, response) => {
      const finish = beginActivity();
      response.once('finish', finish);
      response.once('close', finish);
    });
    // A live HMR or application WebSocket still needs its Vite graph.
    http.prependListener('upgrade', (_request, socket) => {
      socket.once('close', beginActivity());
    });
    await server.listen();
  };
  const track = socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    return socket;
  };
  const listener = net.createServer({pauseOnConnect: true}, socket => {
    track(socket);
    const unavailable = () => {
      clearTimeout(startupTimer);
      if (socket.destroyed || socket.writableEnded) return;
      const body = 'Aglit Dev is starting. Try again shortly.\n';
      socket.resume();
      // Flip contract: this 503 never reached Vite, so dev clients may retry it.
      socket.end('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 3\r\nX-Aglit-Dev-Unavailable: starting\r\n' +
        'Cache-Control: no-store\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\n' +
        'Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
      socket.destroySoon();
    };
    // Bound each waiting connection while a single cold Vite activation keeps
    // compiling. This timer ends before normal HTTP or HMR traffic is proxied.
    const startupTimer = setTimeout(unavailable, startupWaitMs);
    startupTimer.unref();
    socket.once('close', () => clearTimeout(startupTimer));
    if (!starting) {
      const attempt = (async () => {
        let candidate;
        try {
          await retiring.catch(() => {});
          if (closed) throw Error('Development listener closed during initialization');
          candidate = await create();
          generations++;
          if (closed) throw Error('Development listener closed during initialization');
          await listen(candidate);
          vite = candidate;
          scheduleIdleClose();
          return candidate;
        } catch (error) {
          // A rejected startup must not poison this stable listener forever.
          // Release the failed graph before allowing the next request to retry.
          await candidate?.close().catch(() => {});
          throw error;
        }
      })();
      starting = attempt;
      if (onColdStartStalled) {
        const coldStartDeadline = setTimeout(() => {
          if (!closed && starting === attempt && !vite) onColdStartStalled();
        }, coldStartDeadlineMs);
        coldStartDeadline.unref();
        const clearDeadline = () => clearTimeout(coldStartDeadline);
        void attempt.then(clearDeadline, clearDeadline);
      }
      void attempt.catch(() => {
        if (starting === attempt) starting = undefined;
      });
    }
    void starting.then(async server => {
      if (closed || socket.destroyed) return;
      // Vite briefly clears its HTTP listener while re-optimizing dependencies.
      // Keep requests on the stable public socket until the new listener is ready.
      const deadline = Date.now() + 10000;
      let address;
      while (!(address = server.httpServer?.address())) {
        if (closed || socket.destroyed) return;
        if (Date.now() >= deadline) throw Error('Development renderer restart timed out');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      if (typeof address === 'string') throw Error('Development TCP renderer required');
      const upstream = track(net.connect({host: '127.0.0.1', port: address.port}));
      socket.once('close', () => upstream.destroy());
      upstream.once('close', () => socket.destroy());
      upstream.once('connect', () => {
        clearTimeout(startupTimer);
        if (socket.destroyed || socket.writableEnded) { upstream.destroy(); return; }
        socket.pipe(upstream).pipe(socket);
        socket.resume();
      });
    }).catch(error => {
      console.error('Development surface initialization failed:', error.message);
      unavailable();
    });
  });
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(port, '127.0.0.1', resolve);
  });
  return {
    get port() {return listener.address()?.port;},
    // Config-file-disabled servers cannot reread their original plugin graph via
    // Vite.restart(). Replace the graph behind this same loopback listener.
    reload() {
      reloading = reloading.catch(() => {}).then(async () => {
        if (closed || !starting) return;
        if (generations >= maxGenerations && onGenerationBudgetExceeded) {
          onGenerationBudgetExceeded(generations);
          return;
        }
        const previous = await starting;
        let candidate;
        try {
          candidate = await create();
          generations++;
          await listen(candidate);
          if (closed) { await candidate.close(); return; }
        } catch (error) {
          await candidate?.close().catch(() => {});
          throw error;
        }
        vite = candidate;
        starting = Promise.resolve(candidate);
        scheduleIdleClose();
        try {
          previous.ws.send({type: 'full-reload', path: '*'});
        } finally {
          await previous.close();
        }
      });
      return reloading;
    },
    async close() {
      closed = true;
      cancelIdleClose();
      const stopped = new Promise(resolve => listener.close(resolve));
      for (const socket of sockets) socket.destroy();
      await reloading.catch(() => {});
      await starting?.catch(() => {});
      await vite?.close();
      await stopped;
    },
  };
}
module.exports = {listenLazyVite};
