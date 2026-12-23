'use strict';

// Internal deployment adapter. Operators never supply engine tokens or bind
// addresses. The engine stays on loopback; the verified HTTPS gateway is separate.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { privateText } = require('./server-profile-file.cjs');

function privateDirectory(directory) {
  if (!path.isAbsolute(directory) || path.resolve(directory) !== directory)
    throw Error('An absolute canonical managed engine directory is required.');
  for (let current = directory; ; current = path.dirname(current)) {
    if (fs.existsSync(path.join(current, '.git'))) throw Error('Managed engine state must stay outside source checkouts.');
    if (fs.existsSync(current) && fs.realpathSync(current) !== current)
      throw Error('The managed engine directory must be canonical.');
    if (current === path.dirname(current)) break;
  }
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (fs.realpathSync(directory) !== directory || !stat.isDirectory() ||
      !process.getuid || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error('The managed engine directory must be private and canonical.');
}

function credentials(directory) {
  const file = path.join(directory, 'engine.token');
  try { fs.writeFileSync(file, randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const token = privateText(file).trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw Error('The retained managed engine credential is invalid.');
  return { file, token };
}

async function availablePort() {
  const socket = net.createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  return port;
}

async function reusablePort(port) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  const socket = net.createServer();
  try { await new Promise((resolve, reject) => socket.once('error', reject).listen(port, '127.0.0.1', resolve)); }
  catch { return null; }
  await new Promise(resolve => socket.close(() => resolve()));
  return port;
}

function writePrivateJson(file, value) {
  const next = file + '.' + randomUUID();
  try {
    fs.writeFileSync(next, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(next, file);
  } finally { try { fs.unlinkSync(next); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
}

// A launcher that was killed (for example SIGKILL after a supervisor timeout)
// cannot remove its lock. Reclaim it only when its recorded owner process no
// longer exists; a live owner keeps exclusive ownership. The engine's own store
// lock still guards the data if an orphaned engine survived its launcher.
function reclaimStaleLock(lockFile) {
  let text;
  try { text = privateText(lockFile); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  let pid;
  try { ({ pid } = JSON.parse(text)); } catch { throw Error('The managed engine lock is unreadable; it was retained.'); }
  if (!Number.isInteger(pid) || pid <= 0) throw Error('The managed engine lock is unreadable; it was retained.');
  try { process.kill(pid, 0); throw Error('The managed engine is already owned by process ' + pid + '.'); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
  const retired = lockFile + '.stale-' + randomUUID();
  fs.renameSync(lockFile, retired);
  if (privateText(retired) !== text) {
    // Another starter replaced the lock between our read and rename; restore it.
    try { fs.linkSync(retired, lockFile); } finally { fs.unlinkSync(retired); }
    throw Error('The managed engine owner changed; its lock was retained.');
  }
  fs.unlinkSync(retired);
}

async function startEngine({ directory, engineBinary, publicEndpoint, signal, commandTimeoutMs, blockCacheBytes, nodePingIntervalMs }) {
  if (process.platform === 'win32') throw Error('The managed engine launcher requires Unix.');
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw Error('Managed engines refuse disabled TLS verification.');
  const endpoint = publicEndpoint === undefined ? undefined : new URL(publicEndpoint);
  if (endpoint && (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password ||
      endpoint.pathname !== '/' || endpoint.search || endpoint.hash))
    throw Error('The managed engine requires a verified HTTPS gateway origin.');
  if (!path.isAbsolute(engineBinary) || fs.realpathSync(engineBinary) !== engineBinary ||
      !fs.statSync(engineBinary).isFile()) throw Error('The original installed engine binary is required.');
  privateDirectory(directory);
  const lockFile = path.join(directory, 'engine.lock');
  const owner = JSON.stringify({ version: 1, pid: process.pid, owner: randomUUID() });
  reclaimStaleLock(lockFile);
  fs.writeFileSync(lockFile, owner, { flag: 'wx', mode: 0o600 });
  let child, exited, stopPromise;
  async function stop() {
    return stopPromise ??= (async () => {
      try { fs.unlinkSync(path.join(directory, 'local-endpoint.json')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      signal?.removeEventListener('abort', aborted);
      if (child && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        await Promise.race([exited, delay(15000, undefined, { ref: false })]);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
      await exited;
      if (privateText(lockFile) !== owner) throw Error('The managed engine owner changed; its lock was retained.');
      fs.unlinkSync(lockFile);
    })();
  }
  function aborted() { void stop().catch(() => {}); }
  try {
    signal?.throwIfAborted();
    const secret = credentials(directory);
    for (const name of ['log', 'objects']) privateDirectory(path.join(directory, name));
    // Keep the loopback ports across engine restarts, so servers on this machine that
    // reach the guard directly (local-endpoint.json) still find it after a restart.
    const portsFile = path.join(directory, 'engine-ports.json');
    let saved = [];
    try { const recorded = JSON.parse(privateText(portsFile)); saved = [recorded.guard, recorded.peer, recorded.metrics]; }
    catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    const ports = [];
    for (const preferred of saved.concat([undefined, undefined, undefined]).slice(0, 3)) {
      let port = await reusablePort(preferred);
      while (!port || ports.includes(port)) port = await availablePort();
      ports.push(port);
    }
    const [guard, peer, metrics] = ports;
    writePrivateJson(portsFile, { version: 1, guard, peer, metrics });
    const localEndpoint = 'http://127.0.0.1:' + guard;
    const localEndpointFile = path.join(directory, 'local-endpoint.json');
    const configFile = path.join(directory, 'engine.json');
    const next = configFile + '.' + randomUUID();
    const config = { topology: { datacenter_label: 1, datacenters: { default: {
      datacenter_label: 1, is_leader: true, peer_url: 'http://127.0.0.1:' + peer,
      public_url: endpoint?.origin ?? localEndpoint,
    } } } };
    try {
      fs.writeFileSync(next, JSON.stringify(config), { flag: 'wx', mode: 0o600 });
      if (fs.existsSync(configFile)) privateText(configFile);
      fs.renameSync(next, configFile);
    } finally { try { fs.unlinkSync(next); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
    // 1/16 of memory, between 128 MiB and 1 GiB.
    const engineCacheBytes = Math.min(1024 ** 3, Math.max(128 * 1024 ** 2, 2 ** Math.floor(Math.log2(require('node:os').totalmem() / 16))));
    child = spawn(engineBinary, ['--config', configFile], {
      cwd: directory, stdio: 'ignore', env: {
        HOME: directory, PATH: '/usr/bin:/bin', DO_NOT_TRACK: '1',
        RIVET__AUTH__ADMIN_TOKEN: secret.token,
        RIVET__GUARD__HOST: '127.0.0.1', RIVET__GUARD__PORT: String(guard),
        RIVET__API_PEER__HOST: '127.0.0.1', RIVET__API_PEER__PORT: String(peer),
        RIVET__METRICS__HOST: '127.0.0.1', RIVET__METRICS__PORT: String(metrics),
        RIVET__STORAGE__LOG_DIRECTORY: path.join(directory, 'log'),
        RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH: path.join(directory, 'objects'),
        RIVET__STORAGE__LOG_SHARD__MAX_DISK_BYTES: String(2 * 1024 ** 3),
        RIVET__STORAGE__AUTO_PROVISION_PARTITIONS: '1',
        RIVET__STORAGE__BALANCING__ENABLED: 'false',
        RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES: '0',
        // The 4 MiB default index/filter cache misses on almost every read once the store holds
        // a few GB, and each miss re-reads a whole ~19 MB SST (Staging: 46 MB/s, 2 CPUs, 4-15 s
        // device lists). Size both caches from this machine's memory.
        RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES: String(blockCacheBytes ?? engineCacheBytes),
        RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES: String(engineCacheBytes / 4),
        RIVET__STORAGE__WRITE_TO_COLD_AFTER_MS: '5000',
        // A store whose caches start cold can need longer than the engine's default command
        // deadline for its first writes; callers with large local stores raise it.
        ...(commandTimeoutMs ? { RIVET__STORAGE__COMMAND_TIMEOUT_MS: String(commandTimeoutMs) } : {}),
        // How often a connected worker renews its registration (engine default 3 s; it counts
        // as gone after 15 s).
        ...(nodePingIntervalMs ? { RIVET__PEGBOARD__NODE_UPDATE_PING_INTERVAL: String(nodePingIntervalMs) } : {}),
        RIVET__STORAGE__STOP_TIMEOUT_MS: '6000', RIVET__STORAGE__STOP_TEARDOWN_MS: '2000',
        RIVET__RUNTIME__WORKER_SHUTDOWN_DURATION: '1',
        RIVET__RUNTIME__GUARD_SHUTDOWN_DURATION: '1', RIVET__RUNTIME__FORCE_SHUTDOWN_DURATION: '10',
      },
    });
    let failure;
    child.once('error', error => { failure = error; });
    exited = new Promise(resolve => child.once('close', resolve));
    signal?.addEventListener('abort', aborted, { once: true });
    // No deadline: a loaded host can take minutes to open a large store. Wait while the
    // engine process lives; an engine that exits or fails to spawn still fails startup.
    while (!failure && child.exitCode === null && child.signalCode === null) {
      signal?.throwIfAborted();
      try {
        const response = await fetch(localEndpoint + '/actors/names?namespace=default', {
          headers: { authorization: 'Bearer ' + secret.token }, redirect: 'error', signal: AbortSignal.timeout(15000),
        });
        await response.arrayBuffer();
        if (response.ok) {
          // Owner-only, beside the token: only a server that already holds this engine's
          // credential on this machine can use the loopback guard. Remote servers keep
          // the verified HTTPS route.
          writePrivateJson(localEndpointFile, { version: 1, endpoint: localEndpoint + '/', pid: child.pid });
          return { localEndpoint, publicEndpoint: endpoint?.origin ?? localEndpoint, tokenFile: secret.file, stop, closed: exited };
        }
      } catch { /* The owned engine may still be starting. */ }
      await delay(200, undefined, { signal });
    }
    throw Error('The managed engine did not become ready. Its retained data and credential were preserved.');
  } catch (error) { await stop(); throw error; }
}

module.exports = { startEngine };
