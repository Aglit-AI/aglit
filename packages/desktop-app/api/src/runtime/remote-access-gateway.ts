#!/usr/bin/env node

import http from 'http';

const gatewayPort = parseInt(
  process.env.REMOTE_TUNNEL_PUBLIC_PORT || process.env.REMOTE_ACCESS_PORT || '49118',
  10
);

const desktopOrigin = process.env.REMOTE_ACCESS_DESKTOP_ORIGIN;
const desktopPort = process.env.REMOTE_ACCESS_DESKTOP_PORT || process.env.SERVER_PORT || '49117';
const fallbackOrigin = `http://localhost:${desktopPort}`;
const targetOrigin = desktopOrigin || fallbackOrigin;
const targetUrl = new URL(targetOrigin);

const hopByHopHeaders = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const respond = (
  res: http.ServerResponse,
  status: number,
  body: Record<string, unknown>
): void => {
  if (!res.headersSent) {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
  }
  try {
    res.end(JSON.stringify(body));
  } catch {
    try {
      res.end();
    } catch {
      /* ignore */
    }
  }
};

const respondUnavailable = (res: http.ServerResponse, reason?: string): void => {
  respond(res, 503, {
    error: 'remote_access_unavailable',
    message: reason || 'Remote access is initializing. Please retry in a few seconds.',
  });
};

const sanitizeHeaders = (req: http.IncomingMessage, url: URL): http.OutgoingHttpHeaders => {
  const headers: http.OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (!key) {
      continue;
    }
    if (hopByHopHeaders.has(key.toLowerCase())) {
      continue;
    }
    headers[key] = value as string | string[];
  }
  headers['host'] = url.host;
  headers['x-forwarded-host'] = req.headers['host'] || url.host;
  headers['x-forwarded-proto'] = req.headers['x-forwarded-proto'] || 'https';
  headers['x-remote-access-proxy'] = 'remote-access-gateway';
  return headers;
};

const forwardRequest = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  body: Buffer | null
): void => {
  const target = new URL(req.url || '/', targetOrigin);
  const options: http.RequestOptions = {
    protocol: target.protocol,
    host: target.hostname,
    port: target.port || targetUrl.port,
    method: req.method,
    path: `${target.pathname}${target.search}`,
    headers: sanitizeHeaders(req, target),
  };

  const proxyReq = http.request(options, proxyRes => {
    res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
    proxyRes.pipe(res);
  });

  proxyReq.on('error', error => {
    console.warn(
      '⚠️ [RemoteAccessGateway] Upstream request failed:',
      error instanceof Error ? error.message : error
    );
    respondUnavailable(res);
  });

  if (body && body.length > 0) {
    proxyReq.write(body);
  }
  proxyReq.end();
};

const server = http.createServer((req, res) => {
  if (!req.url) {
    respondUnavailable(res, 'Missing request URL');
    return;
  }

  if (req.url === '/health') {
    respond(res, 200, {
      status: 'ok',
      server: 'remote-access-gateway',
      target: targetOrigin,
      pid: process.pid,
      timestamp: new Date().toISOString(),
    });
    return;
  }

  const chunks: Buffer[] = [];
  req.on('data', chunk => {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  });

  req.on('end', () => {
    const body = chunks.length > 0 ? Buffer.concat(chunks) : null;
    forwardRequest(req, res, body);
  });

  req.on('error', error => {
    console.warn(
      '⚠️ [RemoteAccessGateway] Client request error:',
      error instanceof Error ? error.message : error
    );
    respondUnavailable(res);
  });
});

const shutdown = () => {
  console.log('🛑 [RemoteAccessGateway] Shutting down');
  server.close(() => process.exit(0));
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(gatewayPort, '0.0.0.0', () => {
  console.log(
    `🌉 [RemoteAccessGateway] Listening on port ${gatewayPort} → ${targetOrigin}`
  );
});
