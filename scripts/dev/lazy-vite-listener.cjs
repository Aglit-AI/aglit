'use strict';
const net = require('node:net');

// Keep the public port stable while loading each independent Vite graph only
// when used. TCP forwarding also carries HMR upgrades without rewriting URLs.
async function listenLazyVite({port, create}) {
  let starting;
  let vite;
  let closed = false;
  const sockets = new Set();
  const track = socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    return socket;
  };
  const listener = net.createServer({pauseOnConnect: true}, socket => {
    track(socket);
    starting ||= (async () => {
      vite = await create();
      if (closed) throw Error('Development listener closed during initialization');
      await vite.listen();
      return vite;
    })();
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
    async close() {
      closed = true;
      const stopped = new Promise(resolve => listener.close(resolve));
      for (const socket of sockets) socket.destroy();
      await starting?.catch(() => {});
      await vite?.close();
      await stopped;
    },
  };
}
module.exports = {listenLazyVite};
