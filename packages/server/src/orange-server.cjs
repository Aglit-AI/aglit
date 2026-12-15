'use strict';

const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { createPrivate, privateDirectory } = require('./private-files.cjs');

const engineEnvironment = ['RIVET_ENDPOINT', 'RIVET_TOKEN', 'RIVET_NAMESPACE', 'RIVET_POOL'];
const notificationKv = ['SUBDOMAIN_REGISTRY', 'SCOPED_REMOTE_DEVICES'];
const reservedPaths = ['api.json', 'notifications.json', 'worker.mjs', 'notification-worker.mjs'];

function checkOrangeEngine() {
  const endpoint = process.env.RIVET_ENDPOINT;
  if (endpoint === undefined) return;
  let url;
  try { url = new URL(endpoint); } catch { throw Error('invalid_orange_engine'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))) {
    throw Error('invalid_orange_engine');
  }
}

function choosePort(port) {
  return new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once('error', reject);
    listener.listen(port, '127.0.0.1', () => {
      const selected = listener.address().port;
      listener.close(error => error ? reject(error) : resolve(selected));
    });
  });
}

async function startOrange({ packageDirectory, state, manifest, bindings, notifications, port, signal }) {
  const directory = path.join(state, 'open-orange');
  privateDirectory(directory);
  const pool = Object.fromEntries(engineEnvironment
    .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
  const serve = Boolean(pool.RIVET_ENDPOINT);
  const selectedPort = await choosePort(port);
  const kv = names => names.map(binding => ({ binding, id: binding }));
  const privateRoutes = bindings.AGLIT_PRIVATE_DEVICE_ROUTES;
  const relayEnabled = Boolean(privateRoutes?.relayDeviceIds?.length || privateRoutes?.relayFallback);
 const durable = Object.entries(manifest.durableObjects).filter(([name]) =>
   name !== 'AGLIT_HOSTED_RELAY' || relayEnabled).map(([name, value]) => ({
    name, class_name: value.className,
  }));
  // OpenOrange reads the existing compiled bundles. The private files are
  // removed at shutdown and never used as a Docker build or upload context.
  const base = {
    no_bundle: true,
    compatibility_date: manifest.compatibilityDate,
    compatibility_flags: manifest.compatibilityFlags,
  };
  const notifyName = 'aglit-enterprise-notification';
  const api = {
    ...base, main: 'worker.mjs', name: 'aglit-enterprise-server', vars: bindings,
    kv_namespaces: kv(manifest.kv),
    r2_buckets: manifest.r2.map(binding => ({ binding, bucket_name: binding.toLowerCase().replaceAll('_', '-') })),
    durable_objects: { bindings: durable },
    migrations: [{ tag: 'server-initial', new_sqlite_classes: durable.map(value => value.class_name) }],
    services: [{ binding: 'NOTIFICATION_CAPABILITIES', service: notifyName }],
  };
  const notify = {
    ...base, main: 'notification-worker.mjs', name: notifyName, vars: notifications,
    kv_namespaces: kv(notificationKv.filter(name => manifest.kv.includes(name))),
  };
  const created = [];
  let child, closed;
  let stopping;
  const url = 'http://127.0.0.1:' + selectedPort;
  async function stop() {
    return stopping ??= (async () => {
      if (child && child.exitCode === null && !child.signalCode) child.kill('SIGTERM');
      await closed;
      for (const file of created) fs.unlinkSync(file);
    })();
  }
  try {
    const files = [JSON.stringify(api), JSON.stringify(notify),
      fs.readFileSync(path.join(packageDirectory, 'worker.js')),
      fs.readFileSync(path.join(packageDirectory, 'notification-worker.js'))];
    for (const [index, name] of reservedPaths.entries()) {
      const file = path.join(directory, name);
      const next = file + '.' + randomUUID();
      try {
        createPrivate(next, files[index]);
        fs.renameSync(next, file);
      } finally {
        try { fs.unlinkSync(next); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      created.push(file);
    }
    signal.throwIfAborted();
    child = spawn('orange', [serve ? 'serve' : 'dev', '-c', 'api.json', '-c', 'notifications.json',
      '--ip', '127.0.0.1', '--port', String(selectedPort), ...(serve ? [] : ['--json'])], {
      cwd: directory,
      env: { HOME: directory, PATH: process.env.PATH || '/usr/bin:/bin', DO_NOT_TRACK: '1',
        WRANGLER_SEND_METRICS: 'false', ...(serve ? pool : {}) },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let failure, ready = false;
    const output = createInterface({ input: child.stdout });
    const {marker, parseKvUsage} = require('./kv-usage.cjs');
    const allowedBindings = new Set(manifest.kv);
    const signalingMarker = '[WebRTC signaling] Authorization refused ';
    const bootstrapDeniedMarker = '[remote-auth] Device bootstrap denied ';
    const peerDeniedMarker = '[remote-auth] Signed peer request denied ';
    const peerPaths = new Set(['/remote-access/api/auth', '/remote-access/api/folder-sync/catalog',
      '/remote-access/api/models/provider-accounts/sync', '/remote-access/api/ssh/stream',
      '/remote-access/api/ssh/open', '/remote-access/api/ssh/close']);
    output.on('line', line => {
      if (bindings.ENVIRONMENT === 'staging' && line.startsWith(peerDeniedMarker)) {
        if (line.length > 1024) return;
        try {
          const {reason, source, target, path: route} = JSON.parse(line.slice(peerDeniedMarker.length));
          const device = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
          // An error reason carries an exception message. Forward only that it was an error.
          const named = typeof reason !== 'string' ? null : reason.startsWith('error: ') ? 'error' :
            /^[a-z_]{1,48}(?: source=\d{1,3} target=\d{1,3})?$/.test(reason) ? reason : null;
          if (named && typeof source === 'string' && device.test(source) && typeof target === 'string' &&
              device.test(target) && peerPaths.has(route)) {
            console.warn(peerDeniedMarker + JSON.stringify({reason: named, source, target, path: route}));
          }
        } catch { return; }
        return;
      }
      if (bindings.ENVIRONMENT === 'staging' && line.startsWith(bootstrapDeniedMarker)) {
        const reason = line.slice(bootstrapDeniedMarker.length);
        if (reason === 'computer_scope' || reason === 'device_access' || reason === 'device_record') {
          console.warn(bootstrapDeniedMarker + reason);
        }
        return;
      }
      if (bindings.ENVIRONMENT === 'staging' && line.startsWith(signalingMarker)) {
        if (line.length > 512) return;
        try {
          const {traceId, route, status, source, upstreamStatus, gatewayAuthorized} = JSON.parse(line.slice(signalingMarker.length));
          if (typeof traceId === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(traceId) &&
              (route === 'connect' || route === 'events') && (status === 401 || status === 403) &&
              source === (upstreamStatus === status ? 'upstream' : 'public-api') &&
              (upstreamStatus === null || (Number.isInteger(upstreamStatus) && upstreamStatus >= 100 && upstreamStatus <= 599)) &&
              typeof gatewayAuthorized === 'boolean') {
            console.warn(signalingMarker + JSON.stringify({traceId, route, status, source, upstreamStatus, gatewayAuthorized}));
          }
        } catch { return; }
        return;
      }
      if (bindings.ENVIRONMENT === 'staging' && line.startsWith(marker)) {
        const batch = parseKvUsage(line, allowedBindings);
        if (batch) console.log(marker + JSON.stringify(batch));
        return;
      }
      if (serve) {
        ready ||= line === 'orange serve listening on ' + url + ' with 2 Workers';
      } else {
        try {
          const event = JSON.parse(line);
          ready ||= event.type === 'ready' && event.url === url;
        } catch { /* Do not expose third-party logs from an authenticated runner. */ }
      }
    });
    child.once('error', error => { failure = error; });
    closed = new Promise(resolve => child.once('close', resolve));
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && !failure && child.exitCode === null && !child.signalCode) {
      if (ready) {
        try {
          const response = await fetch(url + '/health', { signal: AbortSignal.timeout(750) });
          if (response.ok && (await response.json()).status === 'healthy') {
            return { port: selectedPort, closed, stop };
          }
        } catch { /* OpenOrange and the local Rivet Engine are still starting. */ }
      }
      await delay(200, undefined, { signal });
    }
    throw Error(failure?.code === 'ENOENT' ? 'open_orange_executable_required' : 'open_orange_start_failed');
  } catch (error) {
    await stop();
    throw error;
  }
}

module.exports = { checkOrangeEngine, engineEnvironment, startOrange };
