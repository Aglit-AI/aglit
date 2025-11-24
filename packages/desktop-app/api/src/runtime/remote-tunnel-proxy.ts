#!/usr/bin/env node

import http from 'http';

const gatewayPort = parseInt(
  process.env.REMOTE_TUNNEL_PUBLIC_PORT || process.env.REMOTE_ACCESS_PORT || '49118',
  10
);
const targetPort = parseInt(
  process.env.REMOTE_TUNNEL_TARGET_PORT ||
    process.env.REMOTE_ACCESS_BACKEND_PORT ||
    process.env.REMOTE_ACCESS_TARGET_PORT ||
    '0',
  10
);
// Default to localhost so Node can resolve whichever loopback interface is available (IPv4 or IPv6).
const targetHost = process.env.REMOTE_TUNNEL_TARGET_HOST || 'localhost';
const proxyName = process.env.REMOTE_TUNNEL_NAME || 'remote-access-gateway';

if (!Number.isFinite(targetPort) || targetPort <= 0) {
  console.error(`❌ [${proxyName}] Missing REMOTE_TUNNEL_TARGET_PORT environment variable.`);
  process.exit(1);
}

const respondUnavailable = (res: http.ServerResponse, reason?: string) => {
  if (!res.headersSent) {
    res.statusCode = 202;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
  }

  const payload = {
    status: 'initializing',
    error: 'remote_gateway_initializing',
    message:
      reason ||
      'The remote agent gateway is restarting. Please retry in a few seconds while the desktop app comes back online.',
  };

  try {
    res.end(JSON.stringify(payload));
  } catch {
    try {
      res.end();
    } catch {
      /* ignore */
    }
  }
};

const proxyHttpRequest = (req: http.IncomingMessage, res: http.ServerResponse) => {
  const requestOptions: http.RequestOptions = {
    host: targetHost,
    port: targetPort,
    method: req.method,
    path: req.url,
    headers: {
      ...req.headers,
      'x-remote-tunnel-proxied': '1',
    },
  };

  const proxyReq = http.request(requestOptions, proxyRes => {
    res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
    proxyRes.pipe(res);
  });

  proxyReq.on('error', error => {
    console.warn(
      `⚠️ [${proxyName}] Upstream error:`,
      error instanceof Error ? error.message : error
    );
    respondUnavailable(res);
  });

  req.on('error', error => {
    console.warn(
      `⚠️ [${proxyName}] Client request error:`,
      error instanceof Error ? error.message : error
    );
    proxyReq.destroy(error as Error);
  });

  req.pipe(proxyReq);
};

const server = http.createServer((req, res) => {
  proxyHttpRequest(req, res);
});

server.on('clientError', (err, socket) => {
  console.warn(`⚠️ [${proxyName}] Client error:`, err.message);
  socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

server.on('upgrade', (_req, socket) => {
  try {
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
  } catch {
    /* ignore */
  }
});

const shutdown = () => {
  console.log(`🛑 [${proxyName}] Proxy shutting down`);
  server.close(() => process.exit(0));
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(gatewayPort, '0.0.0.0', () => {
  console.log(
    `🌉 [${proxyName}] Proxy listening on port ${gatewayPort} → http://${targetHost}:${targetPort}`
  );
});
