#!/usr/bin/env node

const { createHash, createSign, randomUUID } = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 49281;
const DEFAULT_TARGET_BASE_URL = 'https://models.aglit.ai';
const DEFAULT_WORKER_ID = 'mike';
const CONFIG_FILE = path.join(os.homedir(), '.aglit-ai', 'codex-proxy.env');

function parseEnvFile(filePath) {
  const values = {};

  if (!filePath || !fs.existsSync(filePath)) {
    return values;
  }

  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);

  for (const line of lines) {
    if (!line || line.trim().startsWith('#')) {
      continue;
    }

    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) {
      continue;
    }

    let [, key, value] = match;
    value = value.trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    values[key] = value;
  }

  return values;
}

function findUp(startDir, fileName) {
  let currentDir = path.resolve(startDir);

  while (true) {
    const candidate = path.join(currentDir, fileName);
    if (fs.existsSync(candidate)) {
      return candidate;
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return '';
    }

    currentDir = parentDir;
  }
}

function resolveEnvFile(configEnv) {
  if (process.env.AGLIT_CODEX_SIGNED_PROXY_ENV_FILE) {
    return process.env.AGLIT_CODEX_SIGNED_PROXY_ENV_FILE;
  }

  if (configEnv.AGLIT_CODEX_SIGNED_PROXY_ENV_FILE) {
    return configEnv.AGLIT_CODEX_SIGNED_PROXY_ENV_FILE;
  }

  const candidates = [
    findUp(process.cwd(), '.env.development'),
    findUp(__dirname, '.env.development'),
    path.join(os.homedir(), 'Projects', 'aglit-ai', '.env.development'),
  ];

  return candidates.find(Boolean) || '';
}

function resolveConfig() {
  const configEnv = parseEnvFile(CONFIG_FILE);
  const envFile = resolveEnvFile(configEnv);
  const fileEnv = parseEnvFile(envFile);

  const get = key => {
    const value = process.env[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }

    const configValue = configEnv[key];
    if (typeof configValue === 'string' && configValue.trim()) {
      return configValue.trim();
    }

    const fileValue = fileEnv[key];
    return typeof fileValue === 'string' && fileValue.trim() ? fileValue.trim() : '';
  };

  const privateKey = get('AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY');
  if (!privateKey) {
    throw new Error(
      'AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY is not configured. Set it in the environment, ~/.aglit-ai/codex-proxy.env, or the repo .env.development file.'
    );
  }

  const listenPort = Number.parseInt(
    get('AGLIT_CODEX_SIGNED_PROXY_PORT') || String(DEFAULT_PORT),
    10
  );

  if (!Number.isFinite(listenPort) || listenPort <= 0) {
    throw new Error(`Invalid AGLIT_CODEX_SIGNED_PROXY_PORT: ${listenPort}`);
  }

  return {
    authenticatedUserEmail:
      get('AGLIT_CODEX_SIGNED_PROXY_USER_EMAIL') ||
      get('AGLIT_EMAIL') ||
      'local-codex@aglit.ai',
    companyId: get('AGLIT_CODEX_SIGNED_PROXY_COMPANY_ID') || 'aglit.ai',
    companyTier: get('AGLIT_CODEX_SIGNED_PROXY_COMPANY_TIER') || 'business',
    deviceHost: get('AGLIT_CODEX_SIGNED_PROXY_DEVICE_HOST') || os.hostname(),
    deviceId:
      get('AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID') ||
      get('AGLIT_REMOTE_ACCESS_DEVICE_ID') ||
      get('AGLIT_MANAGED_DEVICE_ID') ||
      os.hostname(),
    envFile,
    listenHost: get('AGLIT_CODEX_SIGNED_PROXY_HOST') || DEFAULT_HOST,
    listenPort,
    privateKey,
    sessionId: get('AGLIT_CODEX_SIGNED_PROXY_SESSION_ID'),
    targetBaseUrl: (get('MODEL_WORKER_BASE_URL') || DEFAULT_TARGET_BASE_URL).replace(/\/+$/, ''),
    workspaceId: get('AGLIT_CODEX_SIGNED_PROXY_WORKSPACE_ID') || get('AGLIT_WORKSPACE_ID'),
    workerId: get('AGLIT_CODEX_SIGNED_PROXY_WORKER_ID') || DEFAULT_WORKER_ID,
  };
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function buildCanonical({ method, requestPath, timestamp, nonce, workerId, bodySha256 }) {
  return [
    `method=${method.toUpperCase()}`,
    `path=${requestPath}`,
    `timestamp=${timestamp}`,
    `nonce=${nonce}`,
    `workerId=${workerId}`,
    `bodySha256=${bodySha256}`,
  ].join('\n');
}

function signCanonical(privateKeyBase64, canonical) {
  const signer = createSign('RSA-SHA256');
  signer.update(canonical, 'utf8');
  signer.end();

  const pem = `REDACTED PRIVATE KEY\n`;
  return signer.sign(pem).toString('base64');
}

function stripRequestHeaders(headers) {
  const blockedHeaders = new Set([
    'authorization',
    'connection',
    'content-length',
    'host',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
  ]);

  const forwardedHeaders = {};
  for (const [key, value] of Object.entries(headers)) {
    if (blockedHeaders.has(key.toLowerCase()) || value === undefined) {
      continue;
    }

    forwardedHeaders[key] = value;
  }

  return forwardedHeaders;
}

function stripUpgradeHeaders(headers) {
  const blockedHeaders = new Set([
    'authorization',
    'content-length',
    'host',
    'proxy-authenticate',
    'proxy-authorization',
  ]);

  const forwardedHeaders = {};
  for (const [key, value] of Object.entries(headers)) {
    if (blockedHeaders.has(key.toLowerCase()) || value === undefined) {
      continue;
    }
    forwardedHeaders[key] = value;
  }

  return forwardedHeaders;
}

function buildSignedHeaders({ req, config, body, upgrade = false, requestPath: requestPathOverride }) {
  const requestPath = requestPathOverride || req.url || '/';
  const timestamp = new Date().toISOString();
  const nonce = randomUUID();
  const dispatchId = randomUUID();
  const bodySha256 = sha256Hex(body);
  const canonical = buildCanonical({
    bodySha256,
    method: req.method || 'GET',
    nonce,
    requestPath,
    timestamp,
    workerId: config.workerId,
  });
  const signature = signCanonical(config.privateKey, canonical);
  const headers = {
    ...(upgrade ? stripUpgradeHeaders(req.headers) : stripRequestHeaders(req.headers)),
    'x-aglit-authenticated-user-email': config.authenticatedUserEmail,
    'x-aglit-authenticated-user-id': 'local-codex-cli',
    'x-aglit-body-sha256': bodySha256,
    'x-aglit-company-id': config.companyId,
    'x-aglit-company-tier': config.companyTier,
    'x-aglit-device-host': config.deviceHost,
    'x-aglit-device-id': config.deviceId,
    'x-aglit-dispatch-id': dispatchId,
    'x-aglit-request-nonce': nonce,
    'x-aglit-request-signature': signature,
    'x-aglit-request-timestamp': timestamp,
    'x-aglit-signature-algorithm': 'RSA-SHA256',
    'x-aglit-signature-version': 'v1',
    'x-aglit-signed-path': requestPath,
    'x-aglit-worker-id': config.workerId,
  };
  if (config.sessionId) {
    headers['x-aglit-session-id'] = config.sessionId;
  }
  if (config.workspaceId) {
    headers['x-aglit-workspace-id'] = config.workspaceId;
  }
  return headers;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}

function forceResponsesStoreFalse(body, requestPath, method) {
  if (method !== 'POST' || !(requestPath === '/v1/responses' || requestPath.startsWith('/v1/responses?'))) {
    return body;
  }

  let parsed;
  try {
    parsed = JSON.parse(body.toString('utf8'));
  } catch {
    return body;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return body;
  }

  if (parsed.store === false) {
    return body;
  }

  return Buffer.from(JSON.stringify({ ...parsed, store: false }));
}

function stripFastPriorityServiceTier(body, requestPath, method) {
  if (method !== 'POST' || !(requestPath === '/v1/responses' || requestPath.startsWith('/v1/responses?'))) {
    return body;
  }

  let parsed;
  try {
    parsed = JSON.parse(body.toString('utf8'));
  } catch {
    return body;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return body;
  }

  if (parsed.service_tier !== 'priority' && parsed.service_tier !== 'fast') {
    return body;
  }

  const next = { ...parsed };
  delete next.service_tier;
  return Buffer.from(JSON.stringify(next));
}

function rewriteResponsesRequestPathForUpstream(requestPath, method) {
  if (method !== 'POST') {
    return requestPath;
  }
  if (requestPath === '/v1/responses') {
    return '/backend-api/codex/responses';
  }
  if (requestPath.startsWith('/v1/responses?')) {
    return `/backend-api/codex/responses${requestPath.slice('/v1/responses'.length)}`;
  }
  return requestPath;
}

async function pipeResponseBody(upstream, res) {
  if (!upstream.body) {
    res.end();
    return;
  }

  for await (const chunk of upstream.body) {
    res.write(Buffer.from(chunk));
  }

  res.end();
}

async function handleRequest(req, res, config) {
  if ((req.url || '/') === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        targetBaseUrl: config.targetBaseUrl,
        workerId: config.workerId,
      })
    );
    return;
  }

  const requestPath = req.url || '/';
  const method = req.method || 'GET';
  const originalBody = await readBody(req);
  const body = stripFastPriorityServiceTier(
    forceResponsesStoreFalse(originalBody, requestPath, method),
    requestPath,
    method
  );
  const upstreamRequestPath = rewriteResponsesRequestPathForUpstream(requestPath, method);
  const upstreamUrl = new URL(upstreamRequestPath, config.targetBaseUrl);
  const headers = buildSignedHeaders({ req, config, body, requestPath: upstreamRequestPath });

  const upstream = await fetch(upstreamUrl, {
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
    duplex: 'half',
    headers,
    method: req.method || 'GET',
  });

  const responseHeaders = {};
  upstream.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'content-encoding') {
      return;
    }

    responseHeaders[key] = value;
  });

  res.writeHead(upstream.status, responseHeaders);
  await pipeResponseBody(upstream, res);
}

function handleUpgrade(req, socket, head, config) {
  const requestPath = req.url || '/';
  const upstreamUrl = new URL(requestPath, config.targetBaseUrl);
  const transport = upstreamUrl.protocol === 'http:' ? http : https;
  const headers = buildSignedHeaders({
    req,
    config,
    body: Buffer.alloc(0),
    upgrade: true,
  });

  const upstreamReq = transport.request({
    protocol: upstreamUrl.protocol,
    hostname: upstreamUrl.hostname,
    port: upstreamUrl.port || (upstreamUrl.protocol === 'http:' ? 80 : 443),
    method: req.method || 'GET',
    path: `${upstreamUrl.pathname}${upstreamUrl.search}`,
    headers,
  });

  upstreamReq.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
    socket.write(
      `HTTP/${upstreamRes.httpVersion} ${upstreamRes.statusCode} ${upstreamRes.statusMessage}\r\n`
    );
    for (const [key, value] of Object.entries(upstreamRes.headers)) {
      if (Array.isArray(value)) {
        for (const entry of value) socket.write(`${key}: ${entry}\r\n`);
      } else if (value !== undefined) {
        socket.write(`${key}: ${value}\r\n`);
      }
    }
    socket.write('\r\n');
    if (upstreamHead?.length) socket.write(upstreamHead);
    if (head?.length) upstreamSocket.write(head);
    upstreamSocket.pipe(socket);
    socket.pipe(upstreamSocket);
  });

  upstreamReq.on('response', upstreamRes => {
    socket.write(
      `HTTP/${upstreamRes.httpVersion} ${upstreamRes.statusCode || 502} ${upstreamRes.statusMessage || 'Bad Gateway'}\r\n\r\n`
    );
    upstreamRes.resume();
    socket.end();
  });

  upstreamReq.on('error', error => {
    socket.write(
      `HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\n\r\n${error instanceof Error ? error.message : String(error)}`
    );
    socket.end();
  });

  upstreamReq.end();
}

function main() {
  const config = resolveConfig();
  const server = http.createServer((req, res) => {
    handleRequest(req, res, config).catch(error => {
      if (res.headersSent) {
        res.destroy(error);
        return;
      }
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: 'signed_proxy_failed',
          message: error instanceof Error ? error.message : String(error),
        })
      );
    });
  });
  server.on('upgrade', (req, socket, head) => {
    handleUpgrade(req, socket, head, config);
  });

  server.listen(config.listenPort, config.listenHost, () => {
    const statePath = path.join(os.tmpdir(), 'aglit-codex-signed-proxy.json');
    fs.writeFileSync(
      statePath,
      `${JSON.stringify(
        {
          envFile: config.envFile || null,
          host: config.listenHost,
          pid: process.pid,
          port: config.listenPort,
          startedAt: new Date().toISOString(),
          targetBaseUrl: config.targetBaseUrl,
          deviceHost: config.deviceHost,
          deviceId: config.deviceId,
          workerId: config.workerId,
        },
        null,
        2
      )}\n`
    );
    process.stdout.write(`http://${config.listenHost}:${config.listenPort}\n`);
  });
}

main();
