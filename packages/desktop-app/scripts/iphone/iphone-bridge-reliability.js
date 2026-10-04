'use strict';

const { spawnSync } = require('node:child_process');

const TART_VMNET_GATEWAY_RE = /^192\.168\.(?:2|64)\.1$/;

function createDeadline(timeoutMs, now = Date.now) {
  const duration = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 1;
  const expiresAt = now() + duration;
  return {
    remaining() {
      return Math.max(1, expiresAt - now());
    },
    expired() {
      return now() >= expiresAt;
    },
  };
}

function createKeyedOperationGate() {
  const active = new Map();
  return async function runExclusive(key, operation, options = {}) {
    const previous = active.get(key) || Promise.resolve();
    let release;
    const current = new Promise(resolve => {
      release = resolve;
    });
    active.set(key, current);
    let queueTimer;
    try {
      await Promise.race([
        previous.catch(() => undefined),
        ...(options.timeoutMs ? [new Promise((_, reject) => {
          queueTimer = setTimeout(() => reject(new Error('iPhone operation timed out waiting for the device')), options.timeoutMs);
        })] : []),
      ]);
    } catch (error) {
      // Keep successors behind the active owner even when this caller gives up.
      previous.catch(() => undefined).then(() => {
        release();
        if (active.get(key) === current) active.delete(key);
      });
      throw error;
    } finally {
      if (queueTimer) clearTimeout(queueTimer);
    }
    try {
      return await operation();
    } finally {
      release();
      if (active.get(key) === current) active.delete(key);
    }
  };
}

function isDisconnectedOutput(value) {
  return /device (?:was )?disconnected|device not found|no device|connection (?:was )?(?:closed|lost|reset)|usbmux.*(?:disconnect|closed)|tunneld.*(?:unavailable|connect)|unable to connect to tunneld/i.test(
    String(value || '')
  );
}

function isWdaTransportFailure(value) {
  return /ConnectionFailedError|failed to connect to service port|transport closed|connection reset|broken pipe|response did not contain headers terminator|timed out after|asyncio\.exceptions\.TimeoutError|Number['"]?:\s*3/i.test(
    String(value || '')
  );
}

function isSafeWdaRetryAction(action) {
  return ['screenshot', 'source'].includes(String(action || ''));
}

function isTartHostOnlyBind(host, networkInterfaces = {}) {
  if (host === '192.168.64.1') return true;
  const tartBridgeAddresses = networkInterfaces.bridge100;
  if (!Array.isArray(tartBridgeAddresses)) return false;
  return tartBridgeAddresses.some(
    entry => entry && (entry.family === 'IPv4' || entry.family === 4) && entry.address === host
  );
}

function isTartVmnetGateway(host) {
  return TART_VMNET_GATEWAY_RE.test(String(host || ''));
}

function discoverGuestDefaultGateway() {
  if (process.platform !== 'darwin') return null;
  const result = spawnSync('/sbin/route', ['-n', 'get', 'default'], {
    encoding: 'utf8',
    timeout: 2000,
  });
  if (result.status !== 0) return null;
  const match = /gateway:\s+(\S+)/.exec(result.stdout || '');
  const gateway = match && match[1] ? match[1].trim() : '';
  return gateway || null;
}

function rewriteTartGuestBridgeUrl(url, liveGateway = discoverGuestDefaultGateway()) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (!isTartVmnetGateway(parsed.hostname)) return url;
  if (!liveGateway || liveGateway === parsed.hostname || !isTartVmnetGateway(liveGateway)) {
    return url;
  }
  parsed.hostname = liveGateway;
  return parsed.toString().replace(/\/$/, '');
}

function assertBoundedKeyedResourceCapacity(resources, key, maxEntries, label = 'resource') {
  if (resources.has(key)) return;
  if (resources.size >= maxEntries) {
    throw new Error(`Refusing to create more than ${maxEntries} ${label} entries`);
  }
}

function selectSupersededMetroProxyKeys(
  states,
  { proxyKey, transport, udid, listenPort, listenHost }
) {
  const normalizedUdid = String(udid || '').trim();
  const requestedPort = Number.parseInt(String(listenPort ?? ''), 10);
  const requestedHost = String(listenHost || '').trim();
  const keys = [];
  for (const [key, state] of states) {
    if (key === proxyKey) continue;
    const listenerClosed = state?.server && state.server.listening === false;
    const sameUsbDevice =
      transport === 'usb-developer-tunnel' &&
      state?.transport === transport &&
      normalizedUdid &&
      state.udid === normalizedUdid;
    const samePort = Number.isFinite(requestedPort) && Number(state.listenPort) === requestedPort;
    const tunnelMoved = Boolean(
      requestedHost && state.listenHost && state.listenHost !== requestedHost
    );
    const supersededUsbListener = sameUsbDevice && (samePort || tunnelMoved);
    const supersededSamePort =
      transport === 'network' && state?.transport === 'network' && samePort && tunnelMoved;
    if (listenerClosed || supersededUsbListener || supersededSamePort) keys.push(key);
  }
  return keys;
}

module.exports = {
  assertBoundedKeyedResourceCapacity,
  createDeadline,
  createKeyedOperationGate,
  discoverGuestDefaultGateway,
  isDisconnectedOutput,
  isSafeWdaRetryAction,
  isTartHostOnlyBind,
  isTartVmnetGateway,
  isWdaTransportFailure,
  rewriteTartGuestBridgeUrl,
  selectSupersededMetroProxyKeys,
};

const http = require('node:http');
const net = require('node:net');

function getProxyUpstreamLocalAddress(targetHost) {
  if (process.env.AGLIT_IOS_METRO_PROXY_UPSTREAM_LOCAL_ADDRESS) {
    return process.env.AGLIT_IOS_METRO_PROXY_UPSTREAM_LOCAL_ADDRESS;
  }
  return undefined;
}

function proxyHttpRequest(req, res, targetHost, targetPort) {
  const localAddress = getProxyUpstreamLocalAddress(targetHost);
  const forwardedHost = req.headers.host || `${targetHost}:${targetPort}`;
  const forwardedPort = String(req.socket.localPort || targetPort);
  const upstreamReq = http.request(
    {
      host: targetHost,
      port: targetPort,
      ...(localAddress ? { localAddress } : {}),
      method: req.method,
      path: req.url,
      headers: {
        ...req.headers,
        // Metro derives the bundle and HMR URLs from Host. Preserve the
        // phone-visible USB/LAN endpoint while only routing the TCP connection
        // to the VM; otherwise Metro leaks an unreachable VM/Tailscale address
        // back to the physical iPhone.
        host: forwardedHost,
        'x-forwarded-host': forwardedHost,
        'x-forwarded-port': forwardedPort,
        'x-forwarded-proto': 'http',
      },
    },
    upstreamRes => {
      res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    }
  );
  upstreamReq.on('error', error => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    }
    res.end(`Metro proxy upstream error: ${error.message || error}`);
  });
  req.once('aborted', () => upstreamReq.destroy());
  res.once('close', () => upstreamReq.destroy());
  req.pipe(upstreamReq);
}

function proxyUpgrade(req, socket, head, targetHost, targetPort) {
  const localAddress = getProxyUpstreamLocalAddress(targetHost);
  const forwardedHost = req.headers.host || `${targetHost}:${targetPort}`;
  const forwardedPort = String(req.socket.localPort || targetPort);
  const upstream = net.connect(
    {
      host: targetHost,
      port: targetPort,
      ...(localAddress ? { localAddress } : {}),
    },
    () => {
      upstream.write(
        `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n` +
          Object.entries({
            ...req.headers,
            host: forwardedHost,
            'x-forwarded-host': forwardedHost,
            'x-forwarded-port': forwardedPort,
            'x-forwarded-proto': 'http',
          })
            .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : value}`)
            .join('\r\n') +
          '\r\n\r\n'
      );
      if (head?.length) {
        upstream.write(head);
      }
      upstream.pipe(socket);
      socket.pipe(upstream);
    }
  );
  const closePair = () => {
    socket.destroy();
    upstream.destroy();
  };
  socket.once('error', closePair);
  socket.once('close', closePair);
  socket.once('end', closePair);
  upstream.once('error', closePair);
  upstream.once('close', closePair);
  upstream.once('end', closePair);
}

function trackConnections(server) {
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  return () => {
    for (const socket of sockets) socket.destroy();
  };
}

Object.assign(module.exports, { proxyHttpRequest, proxyUpgrade, trackConnections });
