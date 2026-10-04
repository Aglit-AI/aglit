#!/usr/bin/env node
'use strict';

// Optional physical-device ingress to the existing local HTTPS service.
// TLS passes through unchanged; the normal application auth boundary still applies.
const http = require('node:http');
const net = require('node:net');

const GOOGLE_OAUTH_AUTHORITIES = new Set([
  'accounts.google.com:443',
  'oauth2.googleapis.com:443',
  'openidconnect.googleapis.com:443',
  'www.googleapis.com:443',
  'ssl.gstatic.com:443',
  'www.gstatic.com:443',
  'www.google.com:443',
]);

function createDeviceProxy({
  listenHost,
  port,
  deviceAddress,
  upstreamPort,
  googleOAuthDirect = false,
  metroPort = null,
  observe = () => {},
  connectUpstream = options => net.connect(options),
}) {
  if (
    !net.isIP(listenHost) ||
    net.isIP(listenHost) !== net.isIP(deviceAddress) ||
    ['0.0.0.0', '::'].includes(listenHost)
  ) {
    throw new Error('Explicit host and device addresses of the same IP family are required');
  }
  if (typeof googleOAuthDirect !== 'boolean' || (googleOAuthDirect && !net.isIPv6(listenHost))) {
    throw new Error('Google OAuth pass-through requires explicit IPv6 USB ingress');
  }
  if (metroPort !== null && (!net.isIPv6(listenHost) || !Number.isInteger(metroPort) || metroPort < 1024 || metroPort > 65535)) {
    throw new Error('Metro pass-through requires an explicit unprivileged IPv6 USB port');
  }
  const authority = net.isIPv6(listenHost) ? `[${listenHost}]` : listenHost;
  for (const value of [port, upstreamPort]) {
    if (!Number.isInteger(value) || value < 1024 || value > 65535) {
      throw new Error('Unprivileged proxy ports are required');
    }
  }
  const allowed = socket => [deviceAddress, listenHost, '127.0.0.1'].includes(socket.remoteAddress);
  const sockets = new Set();
  const pac = `function FindProxyForURL(url, host) { return host === "console.aglit.app" ? "PROXY ${authority}:${port}" : "DIRECT"; }\n`;
  const metroTarget = req => {
    if (metroPort === null || !allowed(req.socket)) return null;
    try {
      const target = new URL(req.url, `http://${req.headers.host}`);
      return target.origin === `http://${authority}:${metroPort}` && !target.username && !target.password ? target : null;
    } catch { return null; }
  };
  const server = http.createServer({ maxHeaderSize: 8192 }, (req, res) => {
    const metro = metroTarget(req);
    if (metro && ['GET', 'HEAD', 'POST'].includes(req.method)) {
      observe({ event: 'metro', method: req.method, destination: metro.host });
      const upstream = http.request({ hostname: '127.0.0.1', port: metroPort, method: req.method,
        path: `${metro.pathname}${metro.search}`, headers: { ...req.headers, host: metro.host } }, response => {
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
      });
      upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      upstream.setTimeout(120000, () => upstream.destroy());
      res.on('close', () => upstream.destroy());
      req.pipe(upstream);
      return;
    }
    if (
      !allowed(req.socket) ||
      req.method !== 'GET' ||
      !['/aglit-local-dev.pac', '/aglit-local-dev.pac/'].includes(req.url)
    ) {
      let destination = 'invalid';
      try {
        const target = new URL(req.url);
        destination = target.host;
      } catch {}
      observe({ event: 'http_rejected', method: req.method, destination });
      res.writeHead(403).end();
      return;
    }
    // CFNetwork splits an IPv6 PAC authority at the first colon, even when bracketed.
    // A manual IPv6 proxy works; never advertise a PAC that silently bypasses this ingress.
    if (net.isIPv6(listenHost)) {
      res.writeHead(409, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      res.end('Use manual proxy settings for IPv6 device ingress.');
      return;
    }
    observe({ event: 'pac', peer: req.socket.remoteAddress });
    res.writeHead(200, {
      'Content-Type': 'application/x-ns-proxy-autoconfig',
      'Cache-Control': 'no-store',
      'X-Aglit-Device-Proxy-Peer': deviceAddress,
    });
    res.end(pac);
  });
  server.on('connection', socket => {
    observe({ event: 'connection', peer: socket.remoteAddress, allowed: allowed(socket) });
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    if (!allowed(socket)) socket.destroy();
  });
  server.on('connect', (req, client, head) => {
    const localConsole = req.url === 'console.aglit.app:443';
    const googleOAuth = googleOAuthDirect && GOOGLE_OAUTH_AUTHORITIES.has(req.url);
    if (!allowed(client) || (!localConsole && !googleOAuth)) {
      observe({
        event: 'connect_rejected',
        peer: client.remoteAddress,
        authority: /^[a-zA-Z0-9.-]+:[0-9]{1,5}$/.test(req.url || '') ? req.url : 'invalid',
      });
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    observe({ event: 'connect', peer: client.remoteAddress, authority: req.url });
    const upstream = connectUpstream(
      localConsole
        ? { host: '127.0.0.1', port: upstreamPort }
        : { host: req.url.slice(0, -4), port: 443 }
    );
    sockets.add(upstream);
    upstream.on('close', () => {
      sockets.delete(upstream);
      client.destroy();
    });
    client.on('close', () => upstream.destroy());
    upstream.setTimeout(300000, () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      client.pipe(upstream).pipe(client);
    });
  });
  server.on('upgrade', (req, client, head) => {
    const metro = metroTarget(req);
    if (!metro || req.method !== 'GET') { client.destroy(); return; }
    const upstream = net.connect({ host: '127.0.0.1', port: metroPort });
    sockets.add(upstream);
    upstream.on('close', () => { sockets.delete(upstream); client.destroy(); });
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.destroy());
    upstream.once('connect', () => {
      const headers = Object.entries({ ...req.headers, host: metro.host }).map(([k,v]) => `${k}: ${v}`).join('\r\n');
      upstream.write(`GET ${metro.pathname}${metro.search} HTTP/1.1\r\n${headers}\r\n\r\n`);
      if (head.length) upstream.write(head);
      client.pipe(upstream).pipe(client);
    });
  });
  server.on('clientError', (_error, socket) => socket.destroy());
  return {
    server,
    stop: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

if (require.main === module) {
  const [listenHost, portText, deviceAddress, upstreamText, ...options] = process.argv.slice(2);
  if (new Set(options).size !== options.length || options.some(option => option !== '--google-oauth-direct' && !/^--metro-port=\d+$/.test(option)) || options.filter(option => option.startsWith('--metro-port=')).length > 1) {
    throw new Error('Only --google-oauth-direct and one --metro-port=<port> are supported');
  }
  const metroOption = options.find(option => option.startsWith('--metro-port='));
  const proxy = createDeviceProxy({
    listenHost,
    port: Number(portText),
    deviceAddress,
    upstreamPort: Number(upstreamText),
    googleOAuthDirect: options.includes('--google-oauth-direct'),
    metroPort: metroOption ? Number(metroOption.slice('--metro-port='.length)) : null,
    observe: event => console.log(JSON.stringify({ time: new Date().toISOString(), ...event })),
  });
  proxy.server.on('error', error => {
    console.error(error.message);
    process.exitCode = 1;
    proxy.stop();
  });
  proxy.server.listen(Number(portText), listenHost, () =>
    console.log(`Device ingress ready; PID ${process.pid}; ${listenHost}:${portText}`)
  );
  process.once('SIGINT', proxy.stop);
  process.once('SIGTERM', proxy.stop);
}
module.exports = { createDeviceProxy };
