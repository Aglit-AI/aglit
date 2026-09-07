'use strict';

const net = require('net');

// OS-owned local mutex: released automatically on crash, with no stale PID files to reclaim.
// This is not an HTTP endpoint and exposes no metadata or commands.
async function acquireDevRuntimeOwner(port = 55199) {
  const server = net.createServer(socket => socket.destroy());
  return new Promise((resolve, reject) => {
    server.once('error', error => {
      if (error.code === 'EADDRINUSE') resolve({ acquired: false });
      else reject(error);
    });
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      resolve({
        acquired: true,
        port: server.address().port,
        release: () => new Promise(done => server.close(done)),
      });
    });
  });
}

module.exports = { acquireDevRuntimeOwner };
