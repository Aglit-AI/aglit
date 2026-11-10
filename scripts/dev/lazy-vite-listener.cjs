'use strict';
const net = require('node:net');

// Keep the public port stable while loading each independent Vite graph only
// when used. TCP forwarding also carries HMR upgrades without rewriting URLs.
async function listenLazyVite({port, create, idleMs = 5 * 60 * 1000}) {
  let starting;
  let vite;
  let closed = false;
  let idleTimer;
  let retiring = Promise.resolve();
  let reloading = Promise.resolve();
  const sockets = new Set();
  const cancelIdleClose = () => {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  };
  const scheduleIdleClose = () => {
    if (closed || sockets.size || !vite) return;
    cancelIdleClose();
    const timer = setTimeout(() => {
      reloading = reloading.catch(() => {}).then(async () => {
        if (closed || idleTimer !== timer || sockets.size || !vite) return;
        idleTimer = undefined;
        const previous = vite;
        vite = undefined;
        starting = undefined;
        retiring = Promise.resolve().then(() => previous.close());
        await retiring;
      }).catch(error => console.error('Idle development surface cleanup failed:', error.message));
    }, idleMs);
    idleTimer = timer;
    timer.unref();
  };
  const track = socket => {
    cancelIdleClose();
    sockets.add(socket);
    socket.once('close', () => {
      sockets.delete(socket);
      scheduleIdleClose();
    });
    socket.on('error', () => socket.destroy());
    return socket;
  };
  const listener = net.createServer({pauseOnConnect: true}, socket => {
    track(socket);
    if (!starting) {
      const attempt = (async () => {
        let candidate;
        try {
          await retiring.catch(() => {});
          if (closed) throw Error('Development listener closed during initialization');
          candidate = await create();
          if (closed) throw Error('Development listener closed during initialization');
          await candidate.listen();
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
        socket.pipe(upstream).pipe(socket);
        socket.resume();
      });
    }).catch(error => {
      console.error('Development surface initialization failed:', error.message);
      socket.destroy();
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
        const previous = await starting;
        let candidate;
        try {
          candidate = await create();
          await candidate.listen();
          if (closed) { await candidate.close(); return; }
        } catch (error) {
          await candidate?.close().catch(() => {});
          throw error;
        }
        vite = candidate;
        starting = Promise.resolve(candidate);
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
