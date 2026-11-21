'use strict';

// Internal adapter: the deployment controller supplies original-device paths.
// Operators never select TLS policy, certificate files or an engine credential.
const fs = require('node:fs');
const path = require('node:path');
const tls = require('node:tls');
const net = require('node:net');
const { X509Certificate } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { privateText } = require('./server-profile-file.cjs');

async function tailnetCertificate({ directory, tailscaleBinary, hostname }) {
  if (!/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(hostname))
    throw Error('An original-device Tailscale DNS name is required.');
  if (!path.isAbsolute(directory) || fs.realpathSync(directory) !== directory ||
      !process.getuid || fs.statSync(directory).uid !== process.getuid() ||
      fs.statSync(directory).mode & 0o077)
    throw Error('The certificate directory must be canonical and owner-only.');
  if (!path.isAbsolute(tailscaleBinary) || fs.realpathSync(tailscaleBinary) !== tailscaleBinary)
    throw Error('The original installed Tailscale executable is required.');
  const execute = promisify(execFile);
  const status = JSON.parse((await execute(tailscaleBinary, ['status', '--json'], { timeout: 15000 })).stdout);
  if (status.BackendState !== 'Running' || status.Self?.DNSName !== hostname + '.')
    throw Error('The certificate hostname differs from the original Tailscale device.');
  const temporary = fs.mkdtempSync(path.join(directory, 'tls-'));
  fs.chmodSync(temporary, 0o700);
  try {
    const certificateFile = path.join(temporary, 'certificate.pem');
    const privateKeyFile = path.join(temporary, 'key.pem');
    // Both outputs are new files inside our exclusive private directory.
    await execute(tailscaleBinary, ['cert', '--cert-file', certificateFile, '--key-file', privateKeyFile, hostname], { timeout: 60000 });
    for (const file of [certificateFile, privateKeyFile]) {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid())
        throw Error('Certificate issuance did not produce original owner files.');
      fs.chmodSync(file, 0o600);
    }
    return { certificateFile, privateKeyFile, dispose: () => fs.rmSync(temporary, { recursive: true }) };
  } catch (error) {
    fs.rmSync(temporary, { recursive: true });
    // Tool output can include paths or daemon diagnostics, never retain it here.
    throw Error('Managed Tailscale certificate issuance failed.', { cause: error.code });
  }
}

async function startEngineTls({ engine, certificateFile, privateKeyFile }) {
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw Error('Managed TLS verification cannot be disabled.');
  const endpoint = new URL(engine.publicEndpoint);
  const upstream = new URL(engine.localEndpoint);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash ||
      upstream.protocol !== 'http:' || upstream.hostname !== '127.0.0.1' || !upstream.port || upstream.username || upstream.password || upstream.pathname !== '/' || upstream.search || upstream.hash)
    throw Error('The original HTTPS engine and loopback guard endpoints are required.');
  const cert = privateText(certificateFile), key = privateText(privateKeyFile);
  const leaf = new X509Certificate(cert), now = Date.now();
  if (!leaf.checkHost(endpoint.hostname) || Date.parse(leaf.validFrom) > now || Date.parse(leaf.validTo) <= now)
    throw Error('The managed engine certificate does not match the endpoint or validity window.');
  const sockets = new Set();
  let stopped = false;
  const server = tls.createServer({ cert, key, minVersion: 'TLSv1.3', handshakeTimeout: 10000 }, socket => {
    if (stopped) { socket.destroy(); return; }
    const backend = net.connect({ host: '127.0.0.1', port: Number(upstream.port) });
    sockets.add(backend);
    backend.once('close', () => { sockets.delete(backend); socket.destroy(); });
    socket.once('close', () => backend.destroy());
    backend.on('error', () => socket.destroy());
    socket.on('error', () => backend.destroy());
    socket.pipe(backend).pipe(socket);
  });
  server.on('connection', socket => {
    if (stopped || sockets.size >= 128) { socket.destroy(); return; }
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => {});
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const localPort = server.address().port;
  let stopPromise;
  function stop() {
    if (stopPromise) return stopPromise;
    stopped = true;
    stopPromise = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    for (const socket of sockets) socket.destroy();
    return stopPromise;
  }
  // If the retained engine closes, stop admitting TLS connections immediately.
  void engine.closed.then(stop).catch(() => {});
  return { localPort, stop };
}

module.exports = { tailnetCertificate, startEngineTls };
