'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const {randomUUID, createHash} = require('node:crypto');
const {readPrivate, createPrivate} = require('./private-files.cjs');

function readDrain(file) {
  let value;
  try { value = JSON.parse(readPrivate(file + '.drain', 512)); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!value || Object.keys(value).sort().join() !== 'client,token,version' || value.version !== 1 ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value.client) ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value.token)) throw Error('invalid_client_drain');
  return value;
}

function qualified(revision) {
  return revision.origin === 'https://staging.aglit.ai' && revision.serverRuntime === 'open-orange' &&
    /^[a-f0-9]{40}$/.test(revision.sourceSha || '') && /^[a-f0-9]{64}$/.test(revision.artifactSha256 || '');
}

async function controlDrain(file, ingressPort, client, token) {
  const configured = loadPool(file, ingressPort);
  if (!configured.some(value => value.id === client && value.enabled)) throw Error('unknown_drain_client');
  if (token !== undefined) {
    const saved = readDrain(file);
    if (!saved || saved.client !== client || saved.token !== token) throw Error('client_drain_owner_differs');
    try {
      if (readPrivate(file + '.drain.ready', 64) !== token) throw Error('client_drain_owner_differs');
      fs.unlinkSync(file + '.drain.ready');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    fs.unlinkSync(file + '.drain');
    return;
  }
  if (readDrain(file)) throw Error('client_drain_already_owned');
  // Check a second real API before changing admission. The running gateway
  // checks it again before acknowledging; a probe alone never authorizes restart.
  let alternate = false;
  for (const candidate of configured.filter(value => value.id !== client && value.enabled)) {
    try {
      const [revision] = await Promise.all([readJson(candidate.origin, '/__aglit_staging_revision'), readJson(candidate.origin, '/health')]);
      if (qualified(revision)) { alternate = true; break; }
    } catch {}
  }
  if (!alternate) throw Error('healthy_alternate_client_required');
  const request = {version: 1, client, token: randomUUID()};
  createPrivate(file + '.drain', JSON.stringify(request));
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const saved = readDrain(file);
    if (!saved || saved.token !== request.token || saved.client !== client) throw Error('client_drain_owner_differs');
    try { if (readPrivate(file + '.drain.ready', 64) === request.token) return request.token; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  // Retain the request on timeout. Never restart a client on an uncertain drain.
  throw Error('client_drain_unconfirmed; request retained for inspection');
}

// An explicit private pool never falls back to the legacy local database.
function loadPool(file, ingressPort) {
  return parsePool(readPrivate(file, 16 * 1024), ingressPort);
}

function parsePool(text, ingressPort) {
  const config = JSON.parse(text);
  if (!config || config.version !== 1 || Object.keys(config).sort().join() !== 'clients,version' ||
      !Array.isArray(config.clients) || config.clients.length < 2 || config.clients.length > 8) {
    throw Error('invalid_staging_upstreams');
  }
  const ids = new Set(), origins = new Set();
  return config.clients.map(client => {
    if (!client || Object.keys(client).sort().join() !== 'enabled,id,origin' ||
        !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(client.id) || typeof client.enabled !== 'boolean') {
      throw Error('invalid_staging_upstream');
    }
    const origin = new URL(client.origin);
    const loopback = origin.protocol === 'http:' && origin.hostname === '127.0.0.1' && Number(origin.port) >= 1024;
    const privateTls = origin.protocol === 'https:' && /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(origin.hostname);
    if (loopback && Number(origin.port) === ingressPort) throw Error('invalid_ingress_loop');
    if ((!loopback && !privateTls) || origin.username || origin.password || origin.pathname !== '/' ||
        origin.search || origin.hash || ids.has(client.id) || origins.has(origin.origin)) {
      throw Error('invalid_staging_upstream_origin');
    }
    ids.add(client.id);
    origins.add(origin.origin);
    return {id: client.id, origin, enabled: client.enabled};
  });
}

// A slot is removed from admission only after repeated failed probes, so one slow
// health answer never empties a pool whose only slot is still serving.
const PROBE_TIMEOUT_MS = 5000, PROBE_FRESH_MS = 15000, FAILED_PROBES = 3;
function readJson(origin, pathname) {
  return new Promise((resolve, reject) => {
    const transport = origin.protocol === 'https:' ? https : http;
    const request = transport.get(new URL(pathname, origin), {
      agent: false, servername: origin.hostname, rejectUnauthorized: true,
      headers: {host: 'staging.aglit.ai'}, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        body += chunk;
        if (body.length > 8192) response.destroy(Error('upstream_health_too_large'));
      });
      response.once('error', reject);
      response.once('end', () => {
        try {
          if (response.statusCode !== 200) throw Error('upstream_not_ready');
          resolve(JSON.parse(body));
        } catch (error) { reject(error); }
      });
    });
    request.once('error', reject);
  });
}

function createPool(file, stagingPort, ingressPort) {
  if (!file) {
    return {pick: () => ({origin: new URL('http://127.0.0.1:' + stagingPort)}),
      failed() {}, track: () => () => {}, close() {}};
  }
  let clients = [], stopped = false, refreshing = false, cursor = 0, nextCheck = 0, drain = null;
  let applied = null, lastState = '', lastStateAt = 0;
  try { drain = readDrain(file); } catch { drain = {invalid: true}; }
  // Clients removed from the file keep their requests and streams until those end.
  const draining = new Set();
  async function refresh() {
    if (refreshing || stopped || Date.now() < nextCheck) return;
    nextCheck = Date.now() + 2000;
    refreshing = true;
    try {
      const text = readPrivate(file, 16 * 1024);
      const configured = parsePool(text, ingressPort);
      const next = configured.map(config => {
        const previous = clients.find(client => client.id === config.id && client.origin.href === config.origin.href);
        return previous ? Object.assign(previous, {enabled: config.enabled}) :
          {...config, healthy: false, checkedAt: 0, failures: 0, finite: new Set(), streams: new Set()};
      });
      for (const client of clients) {
        if (!next.includes(client)) { client.enabled = false; draining.add(client); }
      }
      clients = next;
      await Promise.all(clients.map(async client => {
        if (!client.enabled) { client.healthy = false; client.failures = 0; return; }
        let passed = false;
        try {
          const [revision] = await Promise.all([
            readJson(client.origin, '/__aglit_staging_revision'), readJson(client.origin, '/health'),
          ]);
          passed = qualified(revision);
        } catch {}
        client.failures = passed ? 0 : client.failures + 1;
        if (passed) client.healthy = true;
        else if (client.failures >= FAILED_PROBES || !client.checkedAt) client.healthy = false;
        client.checkedAt = Date.now();
      }));
      // Admission and health now reflect exactly this pool file.
      applied = createHash('sha256').update(text).digest('hex');
    } catch {
      for (const client of clients) { client.enabled = false; client.healthy = false; }
      applied = null;
    } finally { refreshing = false; }
  }
  // Owner-only report for the installer: which pool file is applied, and what each
  // client still carries. A release switch waits on it; it never decides admission.
  function writeState() {
    const value = JSON.stringify({version: 1, pid: process.pid, poolSha256: applied,
      clients: [...clients, ...draining].map(client => ({id: client.id, enabled: client.enabled,
        healthy: client.healthy && Date.now() - client.checkedAt < PROBE_FRESH_MS,
        finite: client.finite.size, streams: client.streams.size}))});
    if (value === lastState && Date.now() - lastStateAt < 5000) return;
    const temporary = file + '.state.' + randomUUID();
    try {
      createPrivate(temporary, JSON.stringify({...JSON.parse(value), updatedAt: Date.now()}));
      fs.renameSync(temporary, file + '.state');
      lastState = value;
      lastStateAt = Date.now();
    } catch { try { fs.unlinkSync(temporary); } catch {} }
  }
  // A client leaves admission without losing anything it carries: finite requests
  // finish, and streams and WebSockets stay open until their peers close them. The
  // release installer retires the old slot once it is idle (or after its bound).
  const timer = setInterval(() => {
    try { drain = readDrain(file); } catch { drain = {invalid: true}; }
    void refresh();
    for (const client of draining) if (!client.finite.size && !client.streams.size) draining.delete(client);
    writeState();
    if (drain && !drain.invalid) {
      // Explicit API-client drain (a remote client about to restart): acknowledge once
      // no finite request remains on it. Its streams end when that client restarts.
      const client = clients.find(value => value.id === drain.client);
      const alternate = clients.some(value => value.id !== drain.client && value.enabled && value.healthy && Date.now() - value.checkedAt < PROBE_FRESH_MS);
      if (client && alternate && !client.finite.size) {
        const temporary = file + '.drain.' + randomUUID();
        try {
          if (readPrivate(file + '.drain.ready', 64) === drain.token) return;
        } catch (error) { if (error.code !== 'ENOENT') return; }
        try {
          createPrivate(temporary, drain.token);
          fs.renameSync(temporary, file + '.drain.ready');
        } catch { try { fs.unlinkSync(temporary); } catch {} }
      }
    }
  }, 500);
  timer.unref();
  void refresh();
  return {
    pick() {
      const eligible = clients.filter(client => !drain?.invalid && client.id !== drain?.client &&
        client.enabled && client.healthy && Date.now() - client.checkedAt < PROBE_FRESH_MS);
      return eligible.length ? eligible[cursor++ % eligible.length] : null;
    },
    // One failed request fails over only when another healthy slot can take traffic.
    failed(client) {
      if (clients.some(value => value !== client && value.enabled && value.healthy)) client.healthy = false;
    },
    track(client, close, streaming) {
      const group = streaming ? client.streams : client.finite;
      group.add(close);
      return () => group.delete(close);
    },
    close() { stopped = true; clearInterval(timer); },
  };
}

module.exports = {loadPool, parsePool, createPool, controlDrain};
