'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { authenticateControllerSocket } = require('./pipeline-controller-socket.cjs');

const address = '127.0.0.1';
const windows = () => require('../../../scripts/deploy/pipeline-windows-private.cjs');

function privateLocation(stateRoot) {
  if (!path.isAbsolute(stateRoot) || path.normalize(stateRoot) !== stateRoot)
    throw Error('Canonical Pipeline state directory required');
  return path.join(stateRoot, 'controller-host');
}

async function admitDirectory(directory) {
  // Preserve ENOENT for first launch. Windows native custody reports a
  // missing directory as a proof failure, which otherwise prevents launch.
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory()) throw Error('Private Pipeline host directory required');
  if (process.platform === 'win32') return windows().admitPrivateDirectoryAsync(directory);
  if (fs.realpathSync(directory) !== directory || stat.uid !== process.getuid() || (stat.mode & 0o077))
    throw Error('Private Pipeline host directory required');
}

async function readEndpoint(directory) {
  await admitDirectory(directory);
  const file = path.join(directory, 'endpoint.json');
  let bytes;
  if (process.platform === 'win32') bytes = await windows().heldPrivateBytesAsync(file, 1024);
  else {
    const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(descriptor);
      if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > 1024)
        throw Error('Private Pipeline endpoint required');
      bytes = Buffer.alloc(stat.size);
      if (fs.readSync(descriptor, bytes) !== bytes.length) throw Error('Incomplete Pipeline endpoint');
    } finally { fs.closeSync(descriptor); }
  }
  const value = JSON.parse(bytes.toString('utf8'));
  if (value?.version !== 1 || !Number.isInteger(value.port) || value.port < 1 || value.port > 65535 ||
      typeof value.key !== 'string' || !/^[a-f0-9]{64}$/.test(value.key)) throw Error('Invalid Pipeline endpoint');
  return { port: value.port, key: Buffer.from(value.key, 'hex') };
}

function publishEndpoint(directory, port, key) {
  const file = path.join(directory, 'endpoint.json');
  const temporary = file + '.' + randomUUID() + '.tmp';
  const bytes = Buffer.from(JSON.stringify({ version: 1, port, key: key.toString('hex') }));
  try {
    if (process.platform === 'win32') windows().writePrivateBytes(temporary, bytes);
    else fs.writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
}

async function ensureControllerHostDirectory(stateRoot) {
  const directory = privateLocation(stateRoot);
  if (process.platform === 'win32') await windows().ensurePrivateDirectory(directory);
  else fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  await admitDirectory(directory);
  return directory;
}

async function listenForControllerClients({ stateRoot, dispatch }) {
  const directory = await ensureControllerHostDirectory(stateRoot);
  const lease = new DatabaseSync(path.join(directory, 'host.sqlite'));
  const clients = new Set();
  const key = randomBytes(32);
  const server = net.createServer(socket => {
    clients.add(socket);
    socket.once('close', () => clients.delete(socket));
    const connection = { socket, connected: () => !socket.destroyed };
    void authenticateControllerSocket(socket, { key, server: true,
      dispatch: (method, args) => dispatch(connection, method, args) }).catch(() => socket.destroy());
  });
  server.maxConnections = 8;
  try {
    lease.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen({ host: address, port: 0, exclusive: true }, () => {
        server.off('error', reject);
        resolve();
      });
    });
    publishEndpoint(directory, server.address().port, key);
  } catch (error) {
    for (const socket of clients) socket.destroy();
    server.close();
    lease.close();
    throw error;
  }
  let closing;
  return { close() {
    return closing ??= (async () => {
      try {
        for (const socket of clients) socket.destroy();
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        fs.rmSync(path.join(directory, 'endpoint.json'), { force: true });
      } finally { lease.close(); }
    })();
  } };
}

async function connectToControllerHost({ stateRoot, dispatch = () => { throw Error('Unissued Pipeline callback refused'); } }) {
  const { port, key } = await readEndpoint(privateLocation(stateRoot));
  return authenticateControllerSocket(net.createConnection({ host: address, port }), { key, dispatch });
}

module.exports = { connectToControllerHost, listenForControllerClients, ensureControllerHostDirectory };
