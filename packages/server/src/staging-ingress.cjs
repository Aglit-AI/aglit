'use strict';

const http = require('node:http');
const http2 = require('node:http2');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const tls = require('node:tls');
const {randomUUID, X509Certificate} = require('node:crypto');
const {parseArgs} = require('node:util');
const {createGzip} = require('node:zlib');
const {createPrivate, privateDirectory, readPrivate} = require('./private-files.cjs');

const stagingHost = 'staging.aglit.ai';
const consoleHost = 'console.staging.aglit.ai';
const stagingAuthority = /^(?:[a-z0-9-]+\.)?staging\.aglit\.ai(?::443)?$/;
const accountPage = /^\/(?:chats|tasks|pipelines|settings|agents|employees|setup)(?:\/[^/.\\]+)*\/?$/i;
const devicePage = /^\/devices\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\/(?:chats|tasks|pipelines|settings|agents|employees|setup)(?:\/[^/.\\]+)*)?\/?$/i;
const immutableAsset = /^\/remote-access\/assets\/[A-Za-z0-9_-]{8}\.(?:js|css|woff2)$/;
const limits = {finite: 48, assets: 16, events: 128, health: 4, upgrades: 16};
const eventsPerSession = 32;
const maxBufferedResponseBytes = 512 * 1024;
const maxBufferedIngressBytes = 8 * 1024 * 1024;
const retryHeaders = {'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '2'};
const hopHeaders = ['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

function loadIngress(filename) {
  const config = JSON.parse(readPrivate(filename, 32 * 1024));
  const fields = ['consoleCertFile', 'consoleKeyFile', 'stagingCertFile', 'stagingKeyFile', 'stagingPort', 'tlsPort', 'version'];
  if (!config || config.version !== 4 || Object.keys(config).sort().join() !== fields.join()) {
    throw Error('invalid_ingress_config');
  }
  if (config.tlsPort === config.stagingPort ||
      ![config.tlsPort, config.stagingPort].every(port => Number.isInteger(port) && port >= 1024 && port <= 65535)) {
    throw Error('invalid_ingress_ports');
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
    tlsPort: config.tlsPort,
    stagingPort: config.stagingPort,
    stagingTls: loadTls(config.stagingCertFile, config.stagingKeyFile, stagingHost),
    consoleTls: loadTls(config.consoleCertFile, config.consoleKeyFile, consoleHost),
  };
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
  if (hostname !== stagingHost) return null;
  const route = pathname.startsWith('/remote-access/') ? pathname.slice('/remote-access'.length) : pathname;
  if (['/remote-access', '/remote-access/', '/login'].includes(pathname) || accountPage.test(route) || devicePage.test(route)) {
    url.hostname = consoleHost;
    return {redirect: url.href};
  }
  return null;
}

function isRetired(pathname) {
  return /^\/(?:__vite|@|src\/|node_modules\/|hot(?:\/|$)|status$|__aglit-prod(?:\/|$))/.test(pathname) ||
    pathname.includes('__vite_hmr');
}

function createAdmission(metrics) {
  const active = {finite: 0, assets: 0, events: 0, health: 0, upgrades: 0};
  const eventsBySession = new WeakMap();
  const waitingAssets = new Set();
  function admit(kind, session) {
    const sessionEvents = session ? eventsBySession.get(session) ?? 0 : 0;
    if (active[kind] >= limits[kind] || sessionEvents >= eventsPerSession) return null;
    active[kind]++;
    if (kind === 'events') metrics.peakEvents = Math.max(metrics.peakEvents, active.events);
    if (session) eventsBySession.set(session, sessionEvents + 1);
    return () => {
      active[kind]--;
      if (session) eventsBySession.set(session, eventsBySession.get(session) - 1);
      if (kind === 'assets') waitingAssets.values().next().value?.(admit('assets'));
    };
  }
  function queueAsset(request, response, connect) {
    if (waitingAssets.size >= 32) return false;
    const stream = response.stream;
    const cancel = () => finish(null);
    const timer = setTimeout(cancel, 10_000);
    timer.unref();
    function finish(release) {
      waitingAssets.delete(finish);
      clearTimeout(timer);
      request.off('aborted', cancel);
      response.off('close', cancel);
      stream?.off('close', cancel);
      connect(release);
    }
    waitingAssets.add(finish);
    request.once('aborted', cancel);
    response.once('close', cancel);
    stream?.once('close', cancel);
    return true;
  }
  return {admit, queueAsset, active};
}

function createBufferMonitor(metrics) {
  const paused = new Set();
  const timer = setInterval(() => {
    let bufferedBytes = 0;
    const samples = [];
    for (const response of paused) {
      const bytes = response.bufferedBytes();
      metrics.peakResponseBytes = Math.max(metrics.peakResponseBytes, bytes);
      bufferedBytes += bytes;
      samples.push({response, bytes});
    }
    metrics.peakBufferedBytes = Math.max(metrics.peakBufferedBytes, bufferedBytes);
    if (bufferedBytes > maxBufferedIngressBytes) samples.sort((a, b) => b.bytes - a.bytes);
    for (const {response, bytes} of samples) {
      if (bytes > maxBufferedResponseBytes || bufferedBytes > maxBufferedIngressBytes) {
        bufferedBytes -= bytes;
        response.cancel('bufferLimit');
      }
    }
  }, 250);
  timer.unref();
  return {paused, close: () => clearInterval(timer)};
}

function sendBody(source, body, response, monitor, metrics, cancel) {
  let timer;
  const pending = {
    // Node exposes these queues, while the kernel's TCP queues remain separate.
    bufferedBytes: () => source.readableLength
      + (body === source ? 0 : body.writableLength + body.readableLength)
      + (response.stream?.writableLength ?? response.writableLength ?? 0),
    cancel(reason) {
      clear();
      metrics[reason]++;
      cancel();
    },
  };
  const clear = () => {
    monitor.paused.delete(pending);
    clearTimeout(timer);
    timer = undefined;
  };
  body.on('pause', () => {
    if (!timer && !body.readableEnded && !response.destroyed) {
      monitor.paused.add(pending);
      timer = setTimeout(() => pending.cancel('stalledWrites'), 30_000);
      timer.unref();
    }
  });
  body.on('resume', clear);
  body.once('end', clear);
  response.once('close', clear);
  response.once('finish', clear);
  body.pipe(response);
}

function incomingHeaders(request, route) {
  const headers = withoutHopHeaders(request.headers);
  if (route.alias && headers.origin === 'https://' + route.authority) {
    headers.origin = 'https://' + route.upstream;
  }
  return {...headers, host: route.upstream, 'x-forwarded-proto': 'https', 'x-forwarded-host': route.upstream};
}

function outgoingHeaders(result, request, route, stagingPort) {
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
      const loopback = ['127.0.0.1', 'localhost'].includes(redirect.hostname) && Number(redirect.port) === stagingPort;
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
    if (!request || finite.size || request === acknowledged) return;
    for (const close of streams) close();
    if (streams.size) return;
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
  const drain = createDrain(config.drainFile);
  const metrics = {peakEvents: 0, peakResponseBytes: 0, peakBufferedBytes: 0, eventRejections: 0,
    eventCloses: 0, bufferLimit: 0, stalledWrites: 0};
  const {admit, queueAsset, active} = createAdmission(metrics);
  const monitor = createBufferMonitor(metrics);
  const report = setInterval(() => {
    if (Object.values(metrics).some(Boolean)) {
      console.log('Staging ingress metrics ' + JSON.stringify({activeEvents: active.events, ...metrics}));
      for (const key of Object.keys(metrics)) metrics[key] = 0;
      metrics.peakEvents = active.events;
    }
  }, 60_000);
  report.unref();
  const sockets = new Set(), sessions = new Set();
  const tlsFor = hostname => hostname === consoleHost ? consoleTls : stagingTls;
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
      path: browser?.path || request.url, redirect: browser?.redirect, pathname: url.pathname};
  }
  const server = http2.createSecureServer({
    cert: stagingTls.cert, key: stagingTls.key, minVersion: 'TLSv1.2', allowHTTP1: true,
    SNICallback: (hostname, callback) => callback(null, tlsFor(hostname).context),
    settings: {maxConcurrentStreams: 128},
  }, (request, response) => {
    const route = routeRequest(request);
    if (!route) { response.writeHead(421).end(); return; }
    if (drain.isDraining()) {
      request.resume();
      response.writeHead(503, retryHeaders).end('Staging service is switching releases. Retry shortly.');
      return;
    }
    if (route.redirect) {
      response.writeHead(307, {location: route.redirect, 'cache-control': 'no-store'}).end();
      return;
    }
    const health = ['GET', 'HEAD'].includes(request.method) && route.pathname === '/health';
    const asset = request.method === 'GET' && immutableAsset.test(route.pathname);
    const events = request.method === 'GET' && /(?:^|,)\s*text\/event-stream(?:\s*[;,]|$)/i.test(String(request.headers.accept || ''));
    const kind = health ? 'health' : asset ? 'assets' : events ? 'events' : 'finite';
    const close = () => {
      if (response.stream) response.stream.close(http2.constants.NGHTTP2_CANCEL);
      else response.destroy();
    };
    let untrack = drain.track(close, false);
    response.once('close', () => untrack());
    response.once('finish', () => untrack());
    function connect(release) {
      if (request.aborted || response.destroyed) { release?.(); return; }
      if (!release) {
        if (kind === 'events') metrics.eventRejections++;
        request.resume();
        response.writeHead(503, retryHeaders).end('Staging service busy. Retry shortly.');
        return;
      }
      let upstream;
      function fail() {
        if (request.aborted || response.destroyed) return;
        if (response.headersSent) response.destroy();
        else response.writeHead(503, retryHeaders).end('Staging service unavailable. Retry shortly.');
      }
      try {
        upstream = http.request({
          host: '127.0.0.1', port: stagingPort, agent: false, method: request.method,
          path: route.path, headers: incomingHeaders(request, route),
        }, result => {
          if (request.method === 'GET' &&
              /^text\/event-stream\b/i.test(String(result.headers['content-type'] || ''))) {
            untrack();
            untrack = drain.track(close, true);
          }
          result.once('error', fail);
          const headers = outgoingHeaders(result, request, route, stagingPort);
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
          sendBody(result, body, response, monitor, metrics, () => {
            upstream.destroy();
            close();
          });
        });
      } catch {
        release();
        response.writeHead(502, {'cache-control': 'no-store'}).end('Staging service unavailable.');
        return;
      }
      upstream.once('close', () => {
        release();
        if (kind === 'events') metrics.eventCloses++;
      });
      upstream.once('error', fail);
      const cancel = () => upstream.destroy();
      request.once('aborted', cancel);
      response.once('close', cancel);
      response.stream?.once('close', cancel);
      request.pipe(upstream);
    }
    const slot = admit(kind, kind === 'events' ? request.stream?.session : undefined);
    // Only immutable renderer reads may wait. Protected POSTs are never retried.
    if (slot || kind !== 'assets' || !queueAsset(request, response, connect)) connect(slot);
  });

  server.on('upgrade', (request, socket, head) => {
    const route = routeRequest(request);
    const release = route && !drain.isDraining() ? admit('upgrades') : null;
    socket.on('error', () => socket.destroy());
    if (!route) { socket.destroy(); return; }
    if (!release) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 2\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const upstream = net.connect({host: '127.0.0.1', port: stagingPort}, () => {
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
      upstream.write(request.method + ' ' + route.path + ' HTTP/' + request.httpVersion + '\r\n' + forwarded.join('\r\n') + '\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    const untrack = drain.track(() => {
      upstream.destroy();
      socket.destroy();
    }, true);
    upstream.once('close', () => {
      release();
      untrack();
      socket.destroy();
    });
    upstream.on('error', () => { upstream.destroy(); socket.destroy(); });
    socket.once('close', () => upstream.destroy());
  });

  server.headersTimeout = 15_000;
  server.on('session', session => {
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
    monitor.close();
    clearInterval(report);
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

function runIngress(args) {
  try {
    const {values} = parseArgs({args, options: {
      config: {type: 'string'}, 'drain-file': {type: 'string'}, check: {type: 'boolean'},
    }});
    const config = loadIngress(values.config);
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
