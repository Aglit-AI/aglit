'use strict';

const http = require('node:http');
const {matchRemoteBrowserRoute} = require('./console-routes.generated.cjs');
const https = require('node:https');
const http2 = require('node:http2');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const tls = require('node:tls');
const {randomUUID, X509Certificate} = require('node:crypto');
const {parseArgs} = require('node:util');
const {createGzip} = require('node:zlib');
const {createPrivate, privateDirectory, readPrivate} = require('./private-files.cjs');
const {loadPool, createPool, controlDrain} = require('./staging-upstreams.cjs');

const world = require('./world-ingress.cjs');
const stagingHost = 'staging.aglit.ai';
const consoleHost = 'console.staging.aglit.ai';
const stagingAuthority = /^(?:[a-z0-9-]+\.)?staging\.aglit\.ai(?::443)?$/;
const accountPage = /^\/(?:chats|tasks|pipelines|settings|agents|setup)(?:\/[^/.\\]+)*\/?$/i;
// The ingress forwards everything it can route. It has no request-count admission:
// fixed caps were exhausted by ordinary fleet traffic and refused real work with 503.
// Streams use pipe() backpressure, so a slow client slows its own upstream only.
// A routine release switch restarts the API for a few seconds. Hold new
// requests for that long instead of failing them.
const upstreamHoldMs = 30_000;
const upstreamRetryMs = 250;
const uploadStreamWindow = 8 * 1024 * 1024;
const uploadSessionWindow = 16 * 1024 * 1024;
const loggedUploadBytes = 1024 * 1024;
const slowUploadMs = 10_000;
const retryableConnect = new Set(['ECONNREFUSED', 'ECONNRESET', 'EPIPE']);
const retryHeaders = {'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '2'};
const hopHeaders = ['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

function loadIngress(filename) {
  const config = JSON.parse(readPrivate(filename, 32 * 1024));
  const fields = ['consoleCertFile', 'consoleKeyFile', 'stagingCertFile', 'stagingKeyFile', 'stagingPort', 'tlsPort', 'version'];
  if (config && Object.hasOwn(config, 'upstreamsFile')) fields.push('upstreamsFile');
  fields.sort();
  if (!config || config.version !== 4 || Object.keys(config).sort().join() !== fields.join()) {
    throw Error('invalid_ingress_config');
  }
  if (config.tlsPort === config.stagingPort ||
      ![config.tlsPort, config.stagingPort].every(port => Number.isInteger(port) && port >= 1024 && port <= 65535)) {
    throw Error('invalid_ingress_ports');
  }
  if (config.upstreamsFile !== undefined) {
    loadPool(config.upstreamsFile, config.tlsPort);
  }
  // A missing or expired game certificate must never take down the Console.
  function loadWorld() {
    const file = path.join(path.dirname(filename), 'world-staging.json');
    if (!fs.existsSync(file)) return null;
    try {
      const {certFile, keyFile, target} = JSON.parse(readPrivate(file, 4096));
      if (typeof target !== 'string' || !/^brian[.]tail[a-z0-9]+[.]ts[.]net$/.test(target)) throw Error();
      return {target, tls: loadTls(certFile, keyFile, world.host)};
    } catch {
      console.error('world_staging_route_disabled');
      return null;
    }
  }
  function loadTls(certFile, keyFile, hostname) {
    const cert = readPrivate(certFile);
    const key = readPrivate(keyFile);
    const leaf = new X509Certificate(cert);
    const now = Date.now();
    if (!leaf.checkHost(hostname) || Date.parse(leaf.validFrom) > now || Date.parse(leaf.validTo) <= now) {
      throw Error('invalid_ingress_certificate');
    }
    return {cert, key, leaf, context: tls.createSecureContext({cert, key, minVersion: 'TLSv1.2'})};
  }
  return {
    worldRoute: loadWorld(),
    tlsPort: config.tlsPort,
    stagingPort: config.stagingPort,
    upstreamsFile: config.upstreamsFile,
    stagingTls: loadTls(config.stagingCertFile, config.stagingKeyFile, stagingHost),
    consoleTls: loadTls(config.consoleCertFile, config.consoleKeyFile, consoleHost),
  };
}

// Record large uploads that fail or crawl. Path only: never the query, headers or body.
function logUpload(request, response, pathname) {
  const bytes = Number(request.headers['content-length']) || 0;
  if (bytes < loggedUploadBytes) return;
  const startedAt = Date.now();
  let receivedMs = null;
  request.once('end', () => { receivedMs = Date.now() - startedAt; });
  response.once('close', () => {
    const failed = receivedMs === null || response.statusCode >= 400;
    if (!failed && receivedMs < slowUploadMs) return;
    console.log('Staging ingress upload ' + JSON.stringify({at: new Date().toISOString(), method: request.method,
      path: pathname, bytes, receivedMs, status: response.headersSent ? response.statusCode : null,
      elapsedMs: Date.now() - startedAt, outcome: failed ? 'failed' : 'slow'}));
  });
}

function withoutHopHeaders(headers) {
  const named = String(headers.connection || '').toLowerCase().split(',').map(x => x.trim());
  return Object.fromEntries(Object.entries(headers).filter(([name]) =>
    !name.startsWith(':') && !hopHeaders.includes(name) && !named.includes(name)));
}

function browserRoute(request, hostname, url) {
  const destination = request.headers['sec-fetch-dest'];
  const accept = request.headers.accept;
  if (!['GET', 'HEAD'].includes(request.method) || request.headers.upgrade ||
      request.headers['x-aglit-mobile-client'] === '1' || url.searchParams.get('client') === 'mobile' ||
      /Aglit-Mobile/i.test(String(request.headers['user-agent'] || '')) ||
      destination && !['document', 'iframe'].includes(destination) ||
      accept && !/(?:text\/html|application\/xhtml\+xml|\*\/\*)/i.test(accept)) return null;
  const pathname = url.pathname;
  if (hostname === consoleHost && ['/', '/index.html'].includes(pathname)) {
    return {path: '/remote-access/' + url.search};
  }
  // Only explicit Console hosts select Console browser pages.
  if (hostname === consoleHost && !pathname.startsWith('/remote-access') &&
      (pathname === '/login' || pathname === '/account/server' || matchRemoteBrowserRoute(pathname) || accountPage.test(pathname))) {
    return {path: '/remote-access' + pathname + url.search};
  }
  return null;
}

function isRetired(pathname) {
  return /^\/(?:__vite|@|src\/|node_modules\/|hot(?:\/|$)|status$|__aglit-prod(?:\/|$))/.test(pathname) ||
    pathname.includes('__vite_hmr');
}

// While an installer drains this ingress for a release switch, new requests wait
// for the switch to finish (bounded by the upstream hold) instead of failing.
function whenServing(drain, gone, run, refuse) {
  const deadline = Date.now() + upstreamHoldMs;
  (function check() {
    if (gone()) return;
    if (!drain.isDraining()) run();
    else if (Date.now() < deadline) setTimeout(check, upstreamRetryMs).unref();
    else refuse();
  })();
}

function incomingHeaders(request, route) {
  const headers = withoutHopHeaders(request.headers);
  if (route.alias && headers.origin === 'https://' + route.authority) {
    headers.origin = 'https://' + route.upstream;
  }
  return {...headers, host: route.upstream, 'x-forwarded-proto': 'https', 'x-forwarded-host': route.upstream};
}

function outgoingHeaders(result, request, route, loopbackPorts) {
  const headers = withoutHopHeaders(result.headers);
  const origin = request.headers.origin;
  if ((origin === 'https://' + route.upstream || route.alias && origin === 'https://' + route.authority) &&
      ['http://' + route.upstream, 'https://' + route.upstream].includes(headers['access-control-allow-origin'])) {
    headers['access-control-allow-origin'] = origin;
  }
  if (typeof headers['content-security-policy'] === 'string') {
    const ws = 'wss://' + route.authority;
    headers['content-security-policy'] = headers['content-security-policy'].replace(/connect-src ([^;]*)/, (directive, sources) =>
      sources.split(/\s+/).includes(ws) ? directive : directive + ' ' + ws);
  }
  if (headers.location) {
    let redirect;
    try { redirect = new URL(headers.location); } catch {}
    if (redirect) {
      const loopback = ['127.0.0.1', 'localhost'].includes(redirect.hostname) && loopbackPorts.includes(Number(redirect.port));
      const canonicalAlias = route.alias && redirect.origin === 'https://' + route.upstream;
      const sameHostHttp = redirect.protocol === 'http:' && !redirect.port && redirect.hostname === route.hostname;
      if (loopback || canonicalAlias || sameHostHttp) {
        redirect.protocol = 'https:';
        redirect.host = route.authority;
        redirect.port = '';
        headers.location = redirect.toString();
      } else if (['https:', 'http:'].includes(redirect.protocol) &&
          (redirect.hostname === 'aglit.ai' || redirect.hostname.endsWith('.aglit.ai')) &&
          !stagingAuthority.test(redirect.host)) return null;
    }
  }
  headers.vary = headers.vary ? headers.vary + ', Accept-Encoding' : 'Accept-Encoding';
  return headers;
}

function acceptsGzip(value) {
  return String(value || '').split(',').some(entry => {
    const [name, ...params] = entry.trim().split(';');
    const quality = params.find(p => p.trim().startsWith('q='));
    return name === 'gzip' && (!quality || Number(quality.trim().slice(2)) > 0);
  });
}

function createDrain(file) {
  const finite = new Set();
  const streams = new Set();
  let request, acknowledged;
  function refresh() {
    try {
      request = readPrivate(file, 64);
      if (!/^[0-9a-f-]{36}$/.test(request)) request = '';
    } catch (error) {
      request = error.code === 'ENOENT' ? undefined : '';
    }
    if (!request || request === acknowledged) return;
    for (const close of streams) close();
    if (streams.size || finite.size) return;
    const temporary = file + '.' + randomUUID();
    try {
      createPrivate(temporary, request);
      fs.renameSync(temporary, file + '.ready');
      acknowledged = request;
    } catch {
      // Keep admission paused until the installer observes a positive acknowledgment.
      try { fs.unlinkSync(temporary); } catch {}
    }
  }

  if (file) refresh();
  const timer = file && setInterval(refresh, 100);
  timer?.unref();
  return {
    isDraining: () => request !== undefined,
    track(close, streaming) {
      const group = streaming ? streams : finite;
      group.add(close);
      return () => group.delete(close);
    },
    stop: () => clearInterval(timer),
  };
}

function startIngress(config) {
  const {stagingTls, consoleTls, stagingPort} = config;
  const pool = createPool(config.upstreamsFile, stagingPort, config.tlsPort);
  const drain = createDrain(config.drainFile);
  const sockets = new Set(), sessions = new Set();
  const tlsFor = hostname => hostname === world.host && config.worldRoute
    ? config.worldRoute.tls : hostname === consoleHost ? consoleTls : stagingTls;
  function routeRequest(request) {
    const authority = request.headers.host || request.headers[':authority'];
    if (typeof authority !== 'string' || !stagingAuthority.test(authority) ||
        !/^\/(?![/\\])/.test(request.url)) return null;
    const hostname = authority.replace(/:443$/, '');
    if (!tlsFor(hostname).leaf.checkHost(hostname)) return null;
    const url = new URL(request.url, 'https://' + authority);
    if (url.hostname !== hostname || isRetired(url.pathname)) return null;
    const browser = browserRoute(request, hostname, url);
    const alias = hostname === consoleHost;
    return {authority, hostname, alias, upstream: alias ? authority.replace(/^console\./, '') : authority,
      path: browser?.path || request.url, pathname: url.pathname};
  }
  const server = http2.createSecureServer({
    cert: stagingTls.cert, key: stagingTls.key, minVersion: 'TLSv1.2', allowHTTP1: true,
    SNICallback: (hostname, callback) => callback(null, tlsFor(hostname).context),
    // Node's 64 KB default window caps uploads at 64 KB per round trip.
    settings: {maxConcurrentStreams: 128, initialWindowSize: uploadStreamWindow},
  }, (request, response) => {
    if (world.forward(request, response, config.worldRoute?.target)) return;
    const route = routeRequest(request);
    if (!route) { response.writeHead(421).end(); return; }
    if (request.method !== 'GET' && request.method !== 'HEAD') logUpload(request, response, route.pathname);
    const close = () => {
      if (response.stream) response.stream.close(http2.constants.NGHTTP2_CANCEL);
      else response.destroy();
    };
    let untrack = () => {};
    response.once('close', () => untrack());
    response.once('finish', () => untrack());
    whenServing(drain, () => request.aborted || response.destroyed, forward, () => {
      request.resume();
      response.writeHead(503, retryHeaders).end('Staging service is switching releases. Retry shortly.');
    });
    function forward() {
      untrack = drain.track(close, false);
      // A release switch restarts the API behind this ingress. Hold the request
      // while the API is not listening, and forward it once the new release
      // accepts connections. Only a refused connection is retried, before any
      // byte of the request reached the API, so a write is never replayed.
      const deadline = Date.now() + upstreamHoldMs;
      let upstream, untrackClient = () => {};
      const cancel = () => upstream?.destroy();
      request.once('aborted', cancel);
      response.once('close', cancel);
      response.stream?.once('close', cancel);
      response.once('close', () => untrackClient());
      response.once('finish', () => untrackClient());
      function unavailable(status = 503) {
        request.resume();
        response.writeHead(status, status === 503 ? retryHeaders : {'cache-control': 'no-store'})
          .end('Staging service unavailable. Retry shortly.');
      }
      function attempt() {
        if (request.aborted || response.destroyed) return;
        const client = pool.pick();
        if (!client) {
          if (Date.now() < deadline) { setTimeout(attempt, upstreamRetryMs).unref(); return; }
          unavailable();
          return;
        }
        untrackClient = pool.track(client, close, false);
        let connected = false, retrying = false;
        function fail() {
          if (request.aborted || response.destroyed) return;
          if (response.headersSent) response.destroy();
          else response.writeHead(503, retryHeaders).end('Staging service unavailable. Retry shortly.');
        }
        try {
          const transport = client.origin.protocol === 'https:' ? https : http;
          upstream = transport.request({
            hostname: client.origin.hostname, servername: client.origin.hostname, rejectUnauthorized: true,
            port: Number(client.origin.port) || 443, agent: false, method: request.method,
            path: route.path, headers: incomingHeaders(request, route),
          }, result => {
            if (response.destroyed || response.writableEnded) { result.destroy(); return; }
            if (request.method === 'GET' &&
                /^text\/event-stream\b/i.test(String(result.headers['content-type'] || ''))) {
              untrack();
              untrack = drain.track(close, true);
              untrackClient();
              untrackClient = pool.track(client, close, true);
            }
            result.once('error', fail);
            // A release slot answers on its own loopback port; 58987 is the stable alias.
            const headers = outgoingHeaders(result, request, route, [stagingPort, Number(client.origin.port)]);
            if (!headers) {
              result.resume();
              response.writeHead(502, {'cache-control': 'no-store'}).end('Staging redirect refused.');
              return;
            }
            const compress = request.method !== 'HEAD' && result.statusCode === 200 &&
              !headers['content-encoding'] && /(?:text\/(?!event-stream)|javascript|json|svg)/i.test(String(headers['content-type'] || '')) &&
              acceptsGzip(request.headers['accept-encoding']);
            let body = result;
            if (compress) {
              delete headers['content-length'];
              if (headers.etag && !headers.etag.startsWith('W/')) headers.etag = 'W/' + headers.etag;
              headers['content-encoding'] = 'gzip';
              const gzip = createGzip();
              gzip.once('error', fail);
              response.once('close', () => gzip.destroy());
              body = result.pipe(gzip);
            }
            response.writeHead(result.statusCode, headers);
            body.pipe(response);
          });
        } catch {
          pool.failed(client);
          untrackClient();
          unavailable(502);
          return;
        }
        const current = upstream;
        current.once('socket', socket => {
          const forward = () => { connected = true; request.pipe(current); };
          if (socket.connecting) socket.once('connect', forward);
          else forward();
        });
        current.once('error', error => {
          if (!connected && !response.headersSent && !request.aborted && !response.destroyed &&
              retryableConnect.has(error?.code) && Date.now() < deadline) {
            retrying = true;
            untrackClient();
            setTimeout(attempt, upstreamRetryMs).unref();
            return;
          }
          pool.failed(client);
          fail();
        });
      }
      attempt();
    }
  });

  server.on('upgrade', (request, socket, head) => {
    if (world.forward(request, socket, config.worldRoute?.target, head)) return;
    const route = routeRequest(request);
    socket.on('error', () => socket.destroy());
    if (!route) { socket.destroy(); return; }
    const refuse = () => socket.end('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 2\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    // Same hold as other requests: a device or browser reconnecting during a
    // release switch waits for the new API instead of being refused.
    let deadline, upstream, untrack = () => {};
    const finish = () => untrack();
    socket.once('close', () => { upstream?.destroy(); finish(); });
    function attempt() {
      if (socket.destroyed) { finish(); return; }
      const client = pool.pick();
      if (!client) {
        if (Date.now() < deadline) { setTimeout(attempt, upstreamRetryMs).unref(); return; }
        finish();
        refuse();
        return;
      }
      const secure = client.origin.protocol === 'https:';
      let connected = false, retrying = false;
      const current = upstream = (secure ? tls.connect : net.connect)({host: client.origin.hostname,
        port: Number(client.origin.port) || 443, ...(secure ? {servername: client.origin.hostname, rejectUnauthorized: true} : {})}, () => {
        connected = true;
        const headers = request.rawHeaders;
        const forwarded = [];
        for (let i = 0; i < headers.length; i += 2) {
          const name = headers[i], lower = name.toLowerCase();
          if (['host', 'x-forwarded-proto', 'x-forwarded-host'].includes(lower)) continue;
          const value = route.alias && lower === 'origin' && headers[i + 1] === 'https://' + route.authority
            ? 'https://' + route.upstream : headers[i + 1];
          forwarded.push(name + ': ' + value);
        }
        forwarded.push('Host: ' + route.upstream, 'X-Forwarded-Proto: https', 'X-Forwarded-Host: ' + route.upstream);
        current.write(request.method + ' ' + route.path + ' HTTP/' + request.httpVersion + '\r\n' + forwarded.join('\r\n') + '\r\n\r\n');
        if (head.length) current.write(head);
        current.pipe(socket);
        socket.pipe(current);
      });
      const untrackClient = pool.track(client, () => { current.destroy(); socket.destroy(); }, true);
      current.once('close', () => {
        untrackClient();
        if (retrying) return;
        finish();
        socket.destroy();
      });
      current.on('error', error => {
        if (!connected && !socket.destroyed && retryableConnect.has(error?.code) && Date.now() < deadline) {
          retrying = true;
          current.destroy();
          setTimeout(attempt, upstreamRetryMs).unref();
          return;
        }
        pool.failed(client);
        current.destroy();
        socket.destroy();
      });
    }
    whenServing(drain, () => socket.destroyed, () => {
      deadline = Date.now() + upstreamHoldMs;
      untrack = drain.track(() => { upstream?.destroy(); socket.destroy(); }, true);
      attempt();
    }, refuse);
  });

  server.headersTimeout = 15_000;
  server.on('session', session => {
    session.setLocalWindowSize(uploadSessionWindow);
    sessions.add(session);
    session.once('close', () => sessions.delete(session));
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  function stop() {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    const timer = setTimeout(() => { for (const socket of sockets) socket.destroy(); }, 15_000);
    timer.unref();
    server.close(() => clearTimeout(timer));
    server.closeIdleConnections?.();
    for (const session of sessions) session.close();
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  function stopMonitoring() {
    pool.close();
  }
  server.once('close', () => {
    drain.stop();
    stopMonitoring();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  });
  server.once('error', () => {
    drain.stop();
    stopMonitoring();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    console.error('staging_ingress_listen_failed');
    process.exitCode = 1;
  });
  server.listen(config.tlsPort, '127.0.0.1', () => console.log('Staging HTTPS ingress ready'));
  return server;
}

async function runIngress(args) {
  try {
    const {values} = parseArgs({args, options: {
      config: {type: 'string'}, 'drain-file': {type: 'string'}, check: {type: 'boolean'},
      'drain-client': {type: 'string'}, 'resume-client': {type: 'string'}, 'drain-token': {type: 'string'},
    }});
    const config = loadIngress(values.config);
    const client = values['drain-client'] || values['resume-client'];
    if (client) {
      if (!config.upstreamsFile || values.check || values['drain-file'] ||
          values['drain-client'] && values['resume-client'] ||
          Boolean(values['resume-client']) !== Boolean(values['drain-token'])) throw Error('invalid_client_drain_command');
      const token = await controlDrain(config.upstreamsFile, config.tlsPort, client, values['drain-token']);
      console.log(token || 'Staging API client resumed');
      return;
    }
    if (values['drain-token']) throw Error('invalid_client_drain_command');
    if (values['drain-file'] !== undefined) {
      if (!path.isAbsolute(values['drain-file'])) throw Error('invalid_drain_file');
      privateDirectory(path.dirname(values['drain-file']));
      config.drainFile = values['drain-file'];
    }
    if (values.check) console.log('Staging HTTPS ingress configuration valid');
    else startIngress(config);
  } catch {
    console.error('staging_ingress_config_invalid');
    process.exitCode = 1;
  }
}

module.exports = {runIngress};
