'use strict';

// Self-contained so Staging preflight can run the same checks on each target.
// Credentials are returned for the server child only; never print this result.
function readSharedEngine(state, required = false, configurationFile, storage) {
  const fs = require('node:fs'), path = require('node:path'), { createHash } = require('node:crypto');
  function privateFile(file) {
    if (!path.isAbsolute(file) || fs.realpathSync(file) !== file) throw Error('Original private OpenOrange file required');
    for (let directory = path.dirname(file); ; directory = path.dirname(directory)) {
      if (fs.existsSync(path.join(directory, '.git'))) throw Error('Keep OpenOrange configuration and tokens outside source checkouts');
      if (path.dirname(directory) === directory) break;
    }
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 131072 ||
          !process.getuid || stat.uid !== process.getuid() || stat.mode & 0o077)
        throw Error('Owner-only OpenOrange file required');
      return fs.readFileSync(fd, 'utf8');
    } finally { fs.closeSync(fd); }
  }
  const file = configurationFile || path.join(state, 'open-orange.json');
  // Shared storage must not inherit an ambient switch that disables Node's
  // certificate verification, including during CLI validation and OIDC probes.
  if ((required || configurationFile || storage !== undefined || fs.existsSync(file)) && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0')
    throw Error('Shared OpenOrange refuses disabled TLS certificate verification');
  let config = storage;
  const configKeys = ['endpoint', 'namespace', 'pool', 'tokenFile'];
  if (storage === undefined) {
    if (!fs.existsSync(file)) {
      if (required || configurationFile) throw Error('Private shared OpenOrange configuration required');
      return null;
    }
    try { config = JSON.parse(privateFile(file)); } catch { throw Error('Cannot read private OpenOrange configuration'); }
    if (config?.version !== 1) throw Error('Invalid shared OpenOrange configuration');
    configKeys.push('version');
  }
  const name = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      Object.keys(config).some(key => !configKeys.includes(key)) ||
      typeof config.endpoint !== 'string' || !name(config.namespace) ||
      config.pool !== undefined && !name(config.pool) || typeof config.tokenFile !== 'string')
    throw Error('Invalid shared OpenOrange configuration');
  let endpoint;
  try { endpoint = new URL(config.endpoint); } catch { throw Error('Invalid shared OpenOrange endpoint'); }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
    throw Error('Shared OpenOrange requires an HTTPS engine endpoint without embedded credentials');
  const token = privateFile(config.tokenFile).trim();
  if (!token || /[\r\n\0]/.test(token)) throw Error('Invalid private OpenOrange token');
  // Blue/green release slots each run a server against the same shared engine.
  const serverStates = [path.join(state, 'server'), ...['a', 'b', 'c'].map(slot => path.join(state, 'server-slots', slot))];
  if (['kv', 'r2', 'do'].some(name => fs.existsSync(path.join(state, name)) || serverStates.some(directory => fs.existsSync(path.join(directory, name)))))
    throw Error('Migrate and verify the original store offline before selecting shared OpenOrange');
  // OpenOrange 1.0.3 can retain path-dependent identities from older releases.
  // Those clients would silently address different stores on the same engine.
  const identities = new Map(['aglit-enterprise-server', 'aglit-enterprise-notification'].map(worker => {
    const digest = createHash('sha256').update('open-orange-deployment\0\0' + worker + '\0').digest('hex');
    return [digest.slice(0, 32), digest];
  }));
  for (const directory of [path.join(state, 'open-orange'), ...serverStates.map(directory => path.join(directory, 'open-orange'))]) {
    const root = path.join(directory, '.open-orange', 'rivetkit');
    if (!fs.existsSync(root)) continue;
    if (fs.realpathSync(root) !== root) throw Error('Original OpenOrange identity directory required');
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      const expected = identities.get(entry.name), saved = path.join(root, entry.name, 'deployment-identity');
      if (!entry.isDirectory() || !expected || fs.existsSync(path.join(root, entry.name, '.rivetkit')))
        throw Error('Offline OpenOrange storage and identity migration required before shared storage');
      const stat = fs.lstatSync(saved);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 128 || fs.readFileSync(saved, 'utf8').trim() !== expected)
        throw Error('OpenOrange client identity differs from the shared deployment');
    }
  }
  // A server on the engine's own machine reaches its guard over loopback instead of
  // through the tailnet route, where every engine call paid for TLS, Tailscale and a
  // TLS gateway on the same host. The engine launcher writes this owner-only file
  // beside the token while that engine runs; a stale, foreign or remote engine keeps
  // the verified HTTPS route. The deployment identity stays the configured endpoint.
  let runtimeEndpoint = endpoint.href;
  try {
    const local = JSON.parse(privateFile(path.join(path.dirname(config.tokenFile), 'local-endpoint.json')));
    const url = new URL(local?.endpoint);
    let running = false;
    if (Number.isInteger(local?.pid) && local.pid > 1) { try { process.kill(local.pid, 0); running = true; } catch {} }
    if (local?.version === 1 && running && url.protocol === 'http:' && url.hostname === '127.0.0.1' && /^[0-9]+$/.test(url.port) &&
        url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash)
      runtimeEndpoint = url.href;
  } catch { /* No engine on this machine: keep the verified HTTPS route. */ }
  const identity = JSON.stringify({ endpoint: endpoint.href, namespace: config.namespace, pool: config.pool ?? 'default' });
  return {
    sha256: createHash('sha256').update(identity).digest('hex'),
    environment: { NODE_TLS_REJECT_UNAUTHORIZED: '1', RIVET_ENDPOINT: runtimeEndpoint, RIVET_TOKEN: token, RIVET_NAMESPACE: config.namespace,
      ...(config.pool === undefined ? {} : { RIVET_POOL: config.pool }) },
  };
}
async function probeSharedEngine(environment) {
  const endpoint = new URL(environment.RIVET_ENDPOINT);
  // Verified HTTPS, or the engine's own loopback guard on this machine.
  const loopback = endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1';
  if (endpoint.protocol !== 'https:' && !loopback || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0')
    throw Error('Shared OpenOrange readiness requires verified HTTPS or its local loopback guard');
  const namespace = environment.RIVET_NAMESPACE;
  const token = environment.RIVET_TOKEN;
  if (!namespace || !token) throw Error('Shared OpenOrange readiness requires a namespace and credential');
  endpoint.pathname = endpoint.pathname.replace(/\/$/, '') + '/actors/names';
  endpoint.searchParams.set('namespace', namespace);
  async function requestStatus(headers) {
    try {
      const response = await fetch(endpoint, {
        headers, redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      await response.body?.cancel();
      return response.status;
    } catch {
      throw Error('Shared OpenOrange is unreachable' + (loopback ? ' on its loopback guard' : ' over verified HTTPS'));
    }
  }
  const anonymous = await requestStatus();
  if (anonymous !== 401 && anonymous !== 403)
    throw Error('Shared OpenOrange did not require authentication (HTTP ' + anonymous + ')');
  const authenticated = await requestStatus({ authorization: 'Bearer ' + token });
  if (authenticated !== 200)
    throw Error('Shared OpenOrange rejected readiness (HTTP ' + authenticated + ')');
}

module.exports = { readSharedEngine, probeSharedEngine };
