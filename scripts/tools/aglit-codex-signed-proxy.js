#!/usr/bin/env node

const { createHash, createPrivateKey, createSign, randomUUID } = require('crypto');
const { once } = require('events');
const fs = require('fs');
const http = require('http');
const http2 = require('http2');
const https = require('https');
const os = require('os');
const path = require('path');
const tls = require('tls');
// Capture once: hashing the file at health-check time would disguise a stale
// running process after deployment replaces its on-disk executable.
const LOADED_SOURCE_SHA256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 49281;
const DEFAULT_TARGET_BASE_URL = 'https://console.aglit.ai';
const DEFAULT_MAX_CONCURRENT_STREAMS = 32;
const DEFAULT_MAX_QUEUED_REQUESTS = 256;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS = 120_000;
const DEFAULT_HTTP2_SESSION_COUNT = 1;
// A large cache-seeding upload can consume the shared HTTP/2 connection's
// outbound flow-control window and delay unrelated tiny deltas. Give such
// uploads a short-lived session of their own; this is a routing threshold,
// not a request-size limit.
const DEFAULT_HTTP2_ISOLATED_UPLOAD_BYTES = 256 * 1024;
const RESPONSES_BODY_CACHE_TTL_MS = 60 * 60 * 1000;
const MAX_RESPONSES_BODY_CACHE_ENTRIES = 128;
const MAX_PERSISTED_RESPONSES_BODY_CACHE_ENTRY_BYTES = 32 * 1024 * 1024;
const CONFIG_FILE = path.join(os.homedir(), '.aglit-ai', 'codex-proxy.env');
const DEFAULT_RESPONSES_BODY_CACHE_DIR = path.join(
  os.homedir(),
  '.aglit-ai',
  'runtime',
  'codex-responses-transport-cache'
);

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

  const managedDeviceKeyPath =
    get('AGLIT_MANAGED_DEVICE_PRIVATE_KEY_PATH') ||
    (process.platform === 'win32'
      ? path.join(
          process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
          'Aglit AI',
          'app-rsa-key.pem'
        )
      : path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI', 'app-rsa-key.pem'));
  const managedDeviceKey = fs.existsSync(managedDeviceKeyPath)
    ? fs.readFileSync(managedDeviceKeyPath, 'utf8').trim()
    : '';
  const authMode =
    get('AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE') || (managedDeviceKey ? 'managed-device' : 'worker');
  const privateKey =
    authMode === 'managed-device' && managedDeviceKey
      ? managedDeviceKey
      : get('AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY') || managedDeviceKey;
  if (!['worker', 'managed-device'].includes(authMode))
    throw new Error('Invalid proxy authentication mode');
  if (!privateKey) {
    throw new Error(
      'AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY is not configured. Set it in the environment, ~/.aglit-ai/codex-proxy.env, or the repo .env.development file.'
    );
  }
  const workerId = get('AGLIT_CODEX_SIGNED_PROXY_WORKER_ID');
  if (authMode === 'worker' && !workerId) {
    throw new Error('An explicitly configured worker identity is required');
  }

  const listenPort = Number.parseInt(
    get('AGLIT_CODEX_SIGNED_PROXY_PORT') || String(DEFAULT_PORT),
    10
  );

  if (!Number.isFinite(listenPort) || listenPort <= 0) {
    throw new Error(`Invalid AGLIT_CODEX_SIGNED_PROXY_PORT: ${listenPort}`);
  }

  const positiveInteger = (key, fallback) => {
    const value = Number.parseInt(get(key) || String(fallback), 10);
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`Invalid ${key}: ${value}`);
    }
    return value;
  };

  return {
    authenticatedUserEmail:
      get('AGLIT_CODEX_SIGNED_PROXY_USER_EMAIL') || get('AGLIT_EMAIL'),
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
    maxConcurrentStreams: positiveInteger(
      'AGLIT_CODEX_SIGNED_PROXY_MAX_CONCURRENT_STREAMS',
      DEFAULT_MAX_CONCURRENT_STREAMS
    ),
    maxQueuedRequests: positiveInteger(
      'AGLIT_CODEX_SIGNED_PROXY_MAX_QUEUED_REQUESTS',
      DEFAULT_MAX_QUEUED_REQUESTS
    ),
    connectTimeoutMs: positiveInteger(
      'AGLIT_CODEX_SIGNED_PROXY_CONNECT_TIMEOUT_MS',
      DEFAULT_CONNECT_TIMEOUT_MS
    ),
    upstreamIdleTimeoutMs: positiveInteger(
      'AGLIT_CODEX_SIGNED_PROXY_UPSTREAM_IDLE_TIMEOUT_MS',
      DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS
    ),
    http2ConnectHost: get('AGLIT_CODEX_SIGNED_PROXY_HTTP2_CONNECT_HOST'),
    http2ConnectPort: get('AGLIT_CODEX_SIGNED_PROXY_HTTP2_CONNECT_PORT')
      ? positiveInteger('AGLIT_CODEX_SIGNED_PROXY_HTTP2_CONNECT_PORT', 443)
      : null,
    http2SessionCount: positiveInteger(
      'AGLIT_CODEX_SIGNED_PROXY_HTTP2_SESSION_COUNT',
      DEFAULT_HTTP2_SESSION_COUNT
    ),
    http2IsolatedUploadBytes: positiveInteger(
      'AGLIT_CODEX_SIGNED_PROXY_HTTP2_ISOLATED_UPLOAD_BYTES',
      DEFAULT_HTTP2_ISOLATED_UPLOAD_BYTES
    ),
    privateKey,
    authMode,
    responsesBodyCacheDir:
      get('AGLIT_CODEX_SIGNED_PROXY_RESPONSES_CACHE_DIR') || DEFAULT_RESPONSES_BODY_CACHE_DIR,
    targetBaseUrl: (get('MODEL_WORKER_BASE_URL') || DEFAULT_TARGET_BASE_URL).replace(/\/+$/, ''),
    targetIsPublicApi: get('AGLIT_CODEX_SIGNED_PROXY_TARGET_IS_PUBLIC_API') === '1',
    forceHttp2: get('AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2') === '1',
    workerId,
  };
}

function createConcurrencyGate(maxActive, maxQueued) {
  let active = 0;
  const queue = [];

  const release = () => {
    active = Math.max(0, active - 1);
    while (queue.length > 0 && active < maxActive) {
      const waiter = queue.shift();
      if (waiter.signal?.aborted) continue;
      waiter.cleanup();
      active += 1;
      waiter.resolve(release);
    }
  };

  return {
    async acquire(signal) {
      if (signal?.aborted) {
        throw new DOMException(
          'Request aborted while waiting for an upstream stream.',
          'AbortError'
        );
      }
      if (active < maxActive) {
        active += 1;
        return release;
      }
      if (queue.length >= maxQueued) {
        const error = new Error('The signed proxy upstream queue is full.');
        error.code = 'AGLIT_PROXY_QUEUE_FULL';
        throw error;
      }
      return new Promise((resolve, reject) => {
        const waiter = {
          cleanup: () => signal?.removeEventListener('abort', waiter.abort),
          abort: () => {
            const index = queue.indexOf(waiter);
            if (index >= 0) queue.splice(index, 1);
            waiter.cleanup();
            reject(
              new DOMException(
                'Request aborted while waiting for an upstream stream.',
                'AbortError'
              )
            );
          },
          reject,
          resolve,
          signal,
        };
        signal?.addEventListener('abort', waiter.abort, { once: true });
        queue.push(waiter);
      });
    },
    stats() {
      return { active, queued: queue.length, maxActive, maxQueued };
    },
  };
}

function createHttp2SessionPool(targetBaseUrl, options = {}) {
  const baseUrl = new URL(targetBaseUrl);
  const origin = baseUrl.origin;
  const connectTimeoutMs = options.connectTimeoutMs || DEFAULT_CONNECT_TIMEOUT_MS;
  let session = null;
  let connecting = null;
  let lastError = null;
  let pendingRequests = 0;
  let activeStreams = 0;
  const sessionStreams = new Map();

  const failSessionStreams = (candidate, error) => {
    const records = sessionStreams.get(candidate);
    if (!records) return;
    sessionStreams.delete(candidate);
    const failure =
      error ||
      Object.assign(new Error('HTTP/2 upstream session closed.'), {
        code: 'AGLIT_PROXY_UPSTREAM_SESSION_CLOSED',
      });
    for (const record of records) {
      record.fail(failure);
      if (!record.stream.closed) {
        record.stream.close(http2.constants.NGHTTP2_CANCEL);
      }
      if (!record.stream.destroyed) record.stream.destroy(failure);
    }
  };

  const invalidate = (candidate, error) => {
    if (candidate && session !== candidate) {
      failSessionStreams(candidate, error);
      return;
    }
    const previous = session;
    session = null;
    if (previous) {
      failSessionStreams(
        previous,
        error ||
          Object.assign(new Error('HTTP/2 upstream session closed.'), {
            code: 'AGLIT_PROXY_UPSTREAM_SESSION_CLOSED',
          })
      );
    }
    if (previous && !previous.closed && !previous.destroyed) previous.destroy();
  };

  const retire = candidate => {
    if (!candidate || session !== candidate) return;
    session = null;
    // Stop assigning new requests to a session that reset a stream before
    // response headers. Close it gracefully so unrelated in-flight streams
    // can still finish, while the next request establishes a fresh session.
    if (!candidate.closed && !candidate.destroyed) candidate.close();
  };

  const connect = async () => {
    if (session && !session.closed && !session.destroyed) return session;
    if (connecting) return connecting;

    connecting = new Promise((resolve, reject) => {
      const connectOptions =
        baseUrl.protocol === 'https:' && options.connectHost
          ? {
              createConnection: () =>
                tls.connect({
                  ALPNProtocols: ['h2'],
                  host: options.connectHost,
                  keepAlive: true,
                  keepAliveInitialDelay: 15_000,
                  noDelay: true,
                  port: options.connectPort || Number(baseUrl.port) || 443,
                  servername: baseUrl.hostname,
                }),
            }
          : undefined;
      const next = http2.connect(origin, connectOptions);
      let settled = false;
      const connectTimer = setTimeout(() => {
        const error = new Error(
          `HTTP/2 upstream connection timed out after ${connectTimeoutMs}ms.`
        );
        error.code = 'AGLIT_PROXY_CONNECT_TIMEOUT';
        fail(error);
      }, connectTimeoutMs);
      connectTimer.unref?.();
      const cleanupPending = () => {
        clearTimeout(connectTimer);
        next.removeListener('connect', connected);
      };
      const fail = error => {
        if (settled) return;
        settled = true;
        cleanupPending();
        lastError = error instanceof Error ? error.message : String(error);
        next.destroy();
        reject(error);
      };
      const connected = () => {
        if (settled) return;
        if (baseUrl.protocol === 'https:' && next.socket.alpnProtocol !== 'h2') {
          fail(
            new Error(
              `Upstream did not negotiate HTTP/2 (ALPN=${next.socket.alpnProtocol || 'none'}).`
            )
          );
          return;
        }
        try {
          next.ping(error => {
            if (settled) return;
            if (error) {
              fail(error);
              return;
            }
            settled = true;
            cleanupPending();
            // GOAWAY stops admission, not streams already accepted by the peer.
            next.on('goaway', () => retire(next));
            next.on('close', () => {
              if (session === next) session = null;
              failSessionStreams(
                next,
                Object.assign(new Error('HTTP/2 upstream session closed.'), {
                  code: 'AGLIT_PROXY_UPSTREAM_SESSION_CLOSED',
                })
              );
            });
            session = next;
            lastError = null;
            resolve(next);
          });
        } catch (error) {
          fail(error);
        }
      };
      // Keep an error listener attached for the entire lifetime of the session.
      // Removing the connect-time listener before installing the steady-state
      // listener leaves a small window where an HTTP/2 protocol error crashes
      // the proxy and strands every in-flight downstream response.
      next.on('error', sessionError => {
        if (!settled) {
          fail(sessionError);
          return;
        }
        lastError = sessionError instanceof Error ? sessionError.message : String(sessionError);
        invalidate(next, sessionError);
      });
      next.once('connect', connected);
    }).finally(() => {
      connecting = null;
    });
    return connecting;
  };

  return {
    async request(headers, body, signal) {
      pendingRequests += 1;
      let handedOffStream = false;
      let lastRequestError;
      try {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const client = await connect();
          let streamCreated = false;
          try {
            const stream = client.request(headers, { endStream: body.length === 0 });
            streamCreated = true;
            const records = sessionStreams.get(client) || new Set();
            let countedActive = false;
            let finished = false;
            let rejectSessionFailure;
            const sessionFailure = new Promise((_, reject) => {
              rejectSessionFailure = reject;
            });
            const abort = () => {
              if (!stream.closed) stream.close(http2.constants.NGHTTP2_CANCEL);
              if (!stream.destroyed) stream.destroy();
            };
            const record = {
              stream,
              fail(error) {
                if (finished) return;
                rejectSessionFailure(error);
                this.finish();
              },
              finish() {
                if (finished) return;
                finished = true;
                signal?.removeEventListener('abort', abort);
                records.delete(record);
                if (records.size === 0) sessionStreams.delete(client);
                if (countedActive) activeStreams = Math.max(0, activeStreams - 1);
              },
              markActive() {
                if (finished || countedActive) return;
                countedActive = true;
                activeStreams += 1;
              },
            };
            records.add(record);
            sessionStreams.set(client, records);
            const idleTimeoutMs = options.upstreamIdleTimeoutMs || DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS;
            stream.setTimeout(idleTimeoutMs, () => {
              const error = Object.assign(
                new Error(`HTTP/2 upstream stream was idle for ${idleTimeoutMs}ms.`),
                { code: 'AGLIT_PROXY_UPSTREAM_IDLE_TIMEOUT' }
              );
              lastError = error.message;
              record.fail(error);
              if (!stream.closed) stream.close(http2.constants.NGHTTP2_CANCEL);
              if (!stream.destroyed) stream.destroy(error);
            });
            stream.once('close', () => {
              if (!countedActive && !finished) {
                const rstCode = Number(stream.rstCode || 0);
                rejectSessionFailure(
                  Object.assign(
                    new Error(
                      `HTTP/2 upstream stream closed before response headers (rstCode=${rstCode}).`
                    ),
                    {
                      code: 'AGLIT_PROXY_UPSTREAM_STREAM_CLOSED',
                      rstCode,
                    }
                  )
                );
              }
              record.finish();
            });
            if (signal?.aborted) abort();
            else signal?.addEventListener('abort', abort, { once: true });
            try {
              if (body.length > 0) stream.end(body);
              const [responseHeaders] = await Promise.race([
                once(stream, 'response'),
                sessionFailure,
              ]);
              pendingRequests = Math.max(0, pendingRequests - 1);
              record.markActive();
              handedOffStream = true;
              return { stream, responseHeaders, sessionFailure };
            } catch (error) {
              stream.destroy();
              throw error;
            }
          } catch (error) {
            lastRequestError = error;
            if (signal?.aborted) throw error;
            // A graceful GOAWAY marks the session closed while accepted streams
            // still drain. One rejected stream must not fail those other streams.
            if (client.destroyed) invalidate(client, error);
            // Once a request stream exists, Mike may already have submitted the
            // inference upstream. Leave retry ownership to Codex so a transport
            // reset cannot silently duplicate quota-consuming model requests.
            // Retire the failed shared session so Codex's next retry does not
            // reuse a half-open or otherwise poisoned HTTP/2 connection.
            if (streamCreated) {
              lastError = error instanceof Error ? error.message : String(error);
              retire(client);
              throw error;
            }
          }
        }
        throw lastRequestError || new Error('HTTP/2 upstream request failed.');
      } finally {
        if (!handedOffStream) pendingRequests = Math.max(0, pendingRequests - 1);
      }
    },
    stats() {
      return {
        activeStreams,
        connected: Boolean(session && !session.closed && !session.destroyed),
        lastError,
        load: activeStreams + pendingRequests,
        pendingRequests,
        remoteMaxConcurrentStreams: session?.remoteSettings?.maxConcurrentStreams ?? null,
      };
    },
    close() {
      const previous = session;
      session = null;
      previous?.close();
    },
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

function signCanonical(privateKeyMaterial, canonical) {
  const signer = createSign('RSA-SHA256');
  signer.update(canonical, 'utf8');
  signer.end();

  // Managed registry identities encode the complete PEM; older signer setups
  // encode PKCS#8 DER or a base64 PEM. Parse all three without rewriting the
  // identity material used by other managed authentication boundaries.
  const trimmed = String(privateKeyMaterial).trim();
  const key = trimmed.startsWith('-----BEGIN ')
    ? createPrivateKey(trimmed)
    : (() => {
        const decoded = Buffer.from(trimmed, 'base64');
        return decoded.toString('utf8').startsWith('-----BEGIN ')
          ? createPrivateKey(decoded)
          : createPrivateKey({ key: decoded, format: 'der', type: 'pkcs8' });
      })();
  return signer.sign(key).toString('base64');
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

function buildSignedHeaders({
  req,
  config,
  body,
  upgrade = false,
  requestPath: requestPathOverride,
}) {
  const requestPath = requestPathOverride || req.url || '/';
  const timestamp = new Date().toISOString();
  const nonce = randomUUID();
  const dispatchId = randomUUID();
  const bodySha256 = sha256Hex(body);
  if (config.authMode === 'managed-device') {
    const forwarded = Object.fromEntries(
      Object.entries(stripRequestHeaders(req.headers)).filter(
        ([name]) =>
          !name.toLowerCase().startsWith('x-aglit-') ||
          ['x-aglit-session-id', 'x-aglit-workspace-id'].includes(name.toLowerCase())
      )
    );
    const canonical = [
      `method=${req.method || 'GET'}`,
      `path=${requestPath}`,
      `timestamp=${timestamp}`,
      `nonce=${nonce}`,
      `deviceId=${config.deviceId}`,
      `bodySha256=${bodySha256}`,
    ].join('\n');
    return {
      ...forwarded,
      'x-aglit-device-id': config.deviceId,
      'x-aglit-request-timestamp': timestamp,
      'x-aglit-request-nonce': nonce,
      'x-aglit-signed-path': requestPath,
      'x-aglit-body-sha256': bodySha256,
      'x-aglit-signature-version': 'v1',
      'x-aglit-signature-algorithm': 'RSA-SHA256',
      'x-aglit-request-signature': signCanonical(config.privateKey, canonical)
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, ''),
    };
  }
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
  // stripRequestHeaders retains per-request session/workspace attribution. A shared
  // relay cannot replace it with one task's startup environment. Auth identity above
  // continues to come exclusively from the configured signer.
  return headers;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}

const CODEX_TOOL_TYPES = new Set(['function', 'web_search', 'x_search']);

function rewriteCodexResponsesInputItem(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return item;
  }
  if (item.type === 'agent_message') {
    const content = Array.isArray(item.content) ? item.content : [];
    const text = content
      .map(block => {
        if (!block || typeof block !== 'object') return '';
        return String(block.text || block.encrypted_content || '');
      })
      .join('');
    if (!text) return null;
    return {
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text }],
    };
  }
  if (item.type === 'context_compaction') {
    return { ...item, type: 'compaction' };
  }
  if (item.type === 'local_shell_call') {
    return { ...item, type: 'shell_call' };
  }
  if (item.type === 'local_shell_call_output') {
    return { ...item, type: 'shell_call_output' };
  }
  return item;
}

function normalizeFunctionTool(tool) {
  if (tool.parameters && typeof tool.parameters === 'object') return tool;
  const nested = tool.function && typeof tool.function === 'object' ? tool.function : null;
  return {
    ...tool,
    name: tool.name || nested?.name,
    parameters:
      nested && nested.parameters && typeof nested.parameters === 'object'
        ? nested.parameters
        : { type: 'object', properties: {} },
  };
}

function flattenCodexTools(tools) {
  const flattened = [];
  for (const tool of tools) {
    if (!tool || typeof tool !== 'object' || Array.isArray(tool)) continue;
    if (tool.type === 'namespace' || tool.type === 'custom') {
      flattened.push(tool);
      continue;
    }
    if (tool.type === 'mcp') {
      if (!tool.name) continue;
      flattened.push(
        normalizeFunctionTool({
          type: 'function',
          name: tool.name,
          description: tool.description,
          parameters:
            tool.parameters && typeof tool.parameters === 'object'
              ? tool.parameters
              : { type: 'object', properties: {} },
        })
      );
      continue;
    }
    if (!CODEX_TOOL_TYPES.has(tool.type)) continue;
    flattened.push(tool.type === 'function' ? normalizeFunctionTool(tool) : tool);
  }
  return flattened;
}

function sanitizeCodexResponsesRecord(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return parsed;
  }
  const next = { ...parsed, store: false };
  const extraTools = [];
  if (Array.isArray(parsed.input)) {
    const input = [];
    for (const item of parsed.input) {
      if (item && typeof item === 'object' && item.type === 'additional_tools') {
        if (Array.isArray(item.tools)) extraTools.push(...item.tools);
        continue;
      }
      const rewritten = rewriteCodexResponsesInputItem(item);
      if (rewritten != null) input.push(rewritten);
    }
    next.input = input;
  }
  const originalTools = Array.isArray(parsed.tools) ? parsed.tools : [];
  const flattenedTools = flattenCodexTools([...originalTools, ...extraTools]);
  if (originalTools.length > 0 || extraTools.length > 0) {
    next.tools = flattenedTools;
  }
  const hasTools = Array.isArray(next.tools) ? next.tools.length > 0 : false;
  if (!hasTools && next.tool_choice != null) {
    delete next.tool_choice;
  }
  return next;
}

function forceResponsesStoreFalse(body, requestPath, method) {
  if (method !== 'POST' || !isResponsesRequestPath(requestPath)) {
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

  return Buffer.from(JSON.stringify(sanitizeCodexResponsesRecord(parsed)));
}

function isResponsesRequestPath(requestPath) {
  const pathOnly = String(requestPath || '').split('?')[0];
  return (
    pathOnly === '/v1/responses' ||
    pathOnly === '/backend-api/codex/responses' ||
    pathOnly === '/api/models/v1/responses' ||
    pathOnly === '/api/models/responses'
  );
}

function responsesTransportCacheKey(deviceId, promptCacheKey) {
  return sha256Hex(Buffer.from(`${deviceId}\n${promptCacheKey}`));
}

function prepareResponsesTransport(body, requestPath, method, config, cache) {
  if (method !== 'POST' || !isResponsesRequestPath(requestPath)) {
    return { mode: 'none', fullBody: body, wireBody: body, cacheUpdate: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(body.toString('utf8'));
  } catch {
    return { mode: 'none', fullBody: body, wireBody: body, cacheUpdate: null };
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    typeof parsed.prompt_cache_key !== 'string' ||
    !parsed.prompt_cache_key.trim() ||
    !Array.isArray(parsed.input)
  ) {
    return { mode: 'none', fullBody: body, wireBody: body, cacheUpdate: null };
  }

  const currentInput = parsed.input;
  const bodyFields = { ...parsed };
  delete bodyFields.input;
  const normalizedBody = Buffer.from(JSON.stringify({ ...bodyFields, input: currentInput }));
  const bodySha256 = sha256Hex(normalizedBody);
  const currentInputItemHashes = currentInput.map(item =>
    sha256Hex(Buffer.from(JSON.stringify(item)))
  );
  const key = responsesTransportCacheKey(config.deviceId, parsed.prompt_cache_key.trim());
  const prior = cache.get(key);
  let prefixMatches = Boolean(prior && prior.inputLength <= currentInput.length);
  if (prefixMatches) {
    for (let index = 0; index < prior.inputItemHashes.length; index += 1) {
      if (prior.inputItemHashes[index] !== currentInputItemHashes[index]) {
        prefixMatches = false;
        break;
      }
    }
  }
  const cacheUpdate = {
    key,
    bodySha256,
    inputLength: currentInput.length,
    inputItemHashes: currentInputItemHashes,
    updatedAtMs: Date.now(),
  };
  if (prefixMatches) {
    const envelope = {
      version: 1,
      base_body_sha256: prior.bodySha256,
      input_prefix_items: prior.inputLength,
      input_suffix: currentInput.slice(prior.inputLength),
      body: bodyFields,
    };
    const deltaBody = Buffer.from(JSON.stringify(envelope));
    if (deltaBody.length < normalizedBody.length) {
      return {
        mode: 'delta',
        fullBody: normalizedBody,
        wireBody: deltaBody,
        cacheKey: key,
        cacheUpdate,
      };
    }
  }
  return {
    mode: 'full',
    fullBody: normalizedBody,
    wireBody: normalizedBody,
    cacheKey: key,
    cacheUpdate,
  };
}

function persistedResponsesBodyCachePath(cacheDir, key) {
  return path.join(cacheDir, `${key}.json`);
}

function isValidResponsesBodyCacheEntry(entry, now = Date.now()) {
  return Boolean(
    entry &&
    typeof entry === 'object' &&
    entry.version === 2 &&
    /^[a-f0-9]{64}$/.test(entry.key) &&
    /^[a-f0-9]{64}$/.test(entry.bodySha256) &&
    Number.isInteger(entry.inputLength) &&
    entry.inputLength >= 0 &&
    Array.isArray(entry.inputItemHashes) &&
    entry.inputItemHashes.length === entry.inputLength &&
    entry.inputItemHashes.every(item => /^[a-f0-9]{64}$/.test(item)) &&
    Number.isFinite(entry.updatedAtMs) &&
    now - entry.updatedAtMs <= RESPONSES_BODY_CACHE_TTL_MS
  );
}

function removePersistedResponsesBodyCacheEntry(cacheDir, key) {
  try {
    fs.unlinkSync(persistedResponsesBodyCachePath(cacheDir, key));
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      process.stderr.write(
        `[aglit-codex-signed-proxy] Failed to remove stale responses cache entry: ${error instanceof Error ? error.message : String(error)}\n`
      );
    }
  }
}

function persistResponsesBodyCacheEntry(cacheDir, entry) {
  const serialized = Buffer.from(JSON.stringify({ version: 2, ...entry }));
  if (serialized.length > MAX_PERSISTED_RESPONSES_BODY_CACHE_ENTRY_BYTES) return;
  try {
    fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    const destination = persistedResponsesBodyCachePath(cacheDir, entry.key);
    const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, serialized, { mode: 0o600 });
      fs.renameSync(temporary, destination);
    } finally {
      try {
        fs.unlinkSync(temporary);
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
    }
  } catch (error) {
    process.stderr.write(
      `[aglit-codex-signed-proxy] Failed to persist responses cache entry: ${error instanceof Error ? error.message : String(error)}\n`
    );
  }
}

function loadResponsesBodyCache(cacheDir) {
  const now = Date.now();
  let fileNames;
  try {
    fileNames = fs.readdirSync(cacheDir).filter(name => /^[a-f0-9]{64}\.json$/.test(name));
  } catch (error) {
    if (error?.code === 'ENOENT') return new Map();
    process.stderr.write(
      `[aglit-codex-signed-proxy] Failed to load responses cache: ${error instanceof Error ? error.message : String(error)}\n`
    );
    return new Map();
  }

  const entries = [];
  for (const fileName of fileNames) {
    const filePath = path.join(cacheDir, fileName);
    try {
      const stat = fs.statSync(filePath);
      if (stat.size > MAX_PERSISTED_RESPONSES_BODY_CACHE_ENTRY_BYTES) continue;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!isValidResponsesBodyCacheEntry(parsed, now)) {
        removePersistedResponsesBodyCacheEntry(cacheDir, fileName.slice(0, -5));
        continue;
      }
      entries.push(parsed);
    } catch {
      removePersistedResponsesBodyCacheEntry(cacheDir, fileName.slice(0, -5));
    }
  }

  entries.sort((left, right) => left.updatedAtMs - right.updatedAtMs);
  const retained = entries.slice(-MAX_RESPONSES_BODY_CACHE_ENTRIES);
  const retainedKeys = new Set(retained.map(entry => entry.key));
  for (const entry of entries) {
    if (!retainedKeys.has(entry.key)) {
      removePersistedResponsesBodyCacheEntry(cacheDir, entry.key);
    }
  }
  return new Map(retained.map(entry => [entry.key, entry]));
}

function rememberResponsesTransportBody(cache, entry, cacheDir) {
  if (!entry) return;
  const now = Date.now();
  cache.delete(entry.key);
  for (const [key, value] of cache) {
    if (now - value.updatedAtMs > RESPONSES_BODY_CACHE_TTL_MS) {
      cache.delete(key);
      removePersistedResponsesBodyCacheEntry(cacheDir, key);
    }
  }
  while (cache.size >= MAX_RESPONSES_BODY_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (!oldestKey) break;
    cache.delete(oldestKey);
    removePersistedResponsesBodyCacheEntry(cacheDir, oldestKey);
  }
  cache.set(entry.key, entry);
  persistResponsesBodyCacheEntry(cacheDir, entry);
}

function isAglitPublicModelOrigin(targetBaseUrl) {
  try {
    const host = new URL(targetBaseUrl).hostname;
    return host === 'console.aglit.ai' || host === 'console.aglit.app';
  } catch {
    return false;
  }
}

function rewriteResponsesRequestPathForUpstream(requestPath, method, targetBaseUrl, targetIsPublicApi = false) {
  // An isolated staging gateway has a different origin. This flag is owned by
  // backend configuration; caller headers and tool inputs cannot select it.
  if (targetIsPublicApi || isAglitPublicModelOrigin(targetBaseUrl)) {
    // Codex discovery consumes the native { models: [...] } contract. The generic
    // /v1/models catalog has { object, data } and cannot be substituted for it.
    const pathname = requestPath.split('?')[0];
    if (method === 'GET' &&
        ['/backend-api/aura/identity', '/backend-api/aura/site_status'].includes(pathname)) {
      return `/api/models${requestPath}`;
    }
    if (method === 'GET' && pathname === '/backend-api/codex/models') {
      return `/api/models${requestPath}`;
    }
    const suffix = requestPath.replace(/^\/backend-api\/codex(?=\/|$)/, '/v1');
    if (suffix.startsWith('/api/models')) {
      return suffix;
    }
    if (suffix.startsWith('/v1')) {
      return `/api/models${suffix}`;
    }
    return `/api/models/v1${suffix.startsWith('/') ? suffix : `/${suffix}`}`;
  }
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

// Retain only bounded diagnostic metadata, never request/response payloads.
function createStreamTrace(req, protocol, write = line => process.stdout.write(line)) {
  const enabled = req.method === 'POST' && isResponsesRequestPath(req.url || '/');
  const uuid = value =>
    typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
      ? value
      : null;
  const metadata = {
    traceId: randomUUID(),
    protocol,
    nativeSessionId: uuid(req.headers.session_id || req.headers['x-codex-session-id']),
    aglitSessionId: uuid(req.headers['x-aglit-session-id']),
    nativeTurnId: uuid(req.headers['x-codex-turn-id']),
    requestNonce: null,
    dispatchId: null,
    cfRay: null,
    status: null,
    responseEncoding: null,
    responseContentLength: null,
    requestBodyBytes: 0,
    responseBodyBytes: 0,
  };
  const startedAt = Date.now();
  let abortCause = null;
  let finished = false;
  const emit = (event, fields = {}) => {
    if (!enabled) return;
    // Diagnostics must not turn a healthy inference stream into a failure.
    try { write(`${JSON.stringify({ event, ...metadata, ...fields })}\n`); } catch {}
  };
  return {
    request(headers, bytes) {
      metadata.requestNonce = uuid(headers['x-aglit-request-nonce']);
      metadata.requestBodyBytes = bytes;
      emit('signed_proxy_request_started');
    },
    response(status, get) {
      metadata.status = status;
      metadata.dispatchId = uuid(get('x-aglit-dispatch-id'));
      const ray = get('cf-ray');
      metadata.cfRay = typeof ray === 'string' && /^[a-f0-9]{16}-[a-z]{3}$/i.test(ray) ? ray : null;
      const encoding = get('content-encoding');
      metadata.responseEncoding = !encoding ? 'identity' :
        ['gzip', 'br', 'deflate', 'identity'].includes(encoding) ? encoding : 'other';
      const length = get('content-length');
      metadata.responseContentLength = typeof length === 'string' && /^\d{1,15}$/.test(length)
        ? Number(length) : null;
    },
    chunk(bytes) { metadata.responseBodyBytes += bytes; },
    abort(cause) {
      if (['client_request_aborted', 'client_response_closed', 'upstream_idle_timeout'].includes(cause))
        abortCause ||= cause;
    },
    finish(error) {
      if (finished) return;
      finished = true;
      const code = error?.cause?.code || error?.code;
      const errorCode = ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE',
        'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
        'UND_ERR_BODY_TIMEOUT', 'ERR_STREAM_PREMATURE_CLOSE', 'AGLIT_PROXY_QUEUE_FULL'].includes(code)
        ? code : error ? 'other' : null;
      emit('signed_proxy_stream_ended', {
        outcome: abortCause || (error ? 'upstream_stream_error' : 'completed'),
        errorCode,
        elapsedMs: Date.now() - startedAt,
      });
    },
  };
}

async function pipeResponseBody(upstream, res, onChunk) {
  if (!upstream.body) {
    res.end();
    return;
  }

  for await (const chunk of upstream.body) {
    onChunk?.(chunk.length);
    if (!res.write(Buffer.from(chunk))) {
      await Promise.race([once(res, 'drain'), once(res, 'close')]);
      if (res.destroyed || res.writableEnded) return;
    }
  }

  res.end();
}

async function pipeHttp2ResponseBody(stream, res, onChunk) {
  for await (const chunk of stream) {
    onChunk?.(chunk.length);
    if (!res.write(Buffer.from(chunk))) {
      await Promise.race([once(res, 'drain'), once(res, 'close')]);
      if (res.destroyed || res.writableEnded) {
        stream.close(http2.constants.NGHTTP2_CANCEL);
        return;
      }
    }
  }
  res.end();
}

function http2ResponseHeaders(headers) {
  const forwarded = {};
  const blocked = new Set([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
  ]);
  for (const [key, value] of Object.entries(headers)) {
    if (key.startsWith(':') || blocked.has(key.toLowerCase()) || value === undefined) continue;
    forwarded[key] = value;
  }
  return forwarded;
}

async function forwardHttp2Request(
  req,
  res,
  config,
  transport,
  prepared,
  upstreamRequestPath,
  onTransportAccepted,
  trace
) {
  const release = await transport.gate.acquire(transport.abortController.signal);
  try {
    const upstreamUrl = new URL(upstreamRequestPath, config.targetBaseUrl);
    const requestOnce = async mode => {
      const wireBody = mode === 'full' ? prepared.fullBody : prepared.wireBody;
      const signedHeaders = buildSignedHeaders({
        req,
        config,
        body: prepared.fullBody,
        requestPath: upstreamRequestPath,
      });
      trace.request(signedHeaders, wireBody.length);
      if (mode !== 'none') {
        signedHeaders['x-aglit-responses-transport'] = `${mode}-v1`;
        signedHeaders['x-aglit-responses-cache-key'] = prepared.cacheKey;
      }
      const headers = {
        ':method': req.method || 'GET',
        ':path': `${upstreamUrl.pathname}${upstreamUrl.search}`,
        ':scheme': upstreamUrl.protocol.slice(0, -1),
        ':authority': upstreamUrl.host,
        ...signedHeaders,
      };
      const selected = transport.selectHttp2Pool(wireBody.length);
      try {
        const result = await selected.pool.request(
          headers,
          wireBody,
          transport.abortController.signal
        );
        return { ...result, releasePool: selected.release };
      } catch (error) {
        selected.release?.();
        throw error;
      }
    };
    let { stream, responseHeaders, sessionFailure, releasePool } = await requestOnce(prepared.mode);
    let status = Number(responseHeaders[':status'] || 502);
    if (
      prepared.mode === 'delta' &&
      status === 409 &&
      responseHeaders['x-aglit-responses-cache-miss'] === '1'
    ) {
      for await (const _chunk of stream) {
        // Drain the cache-miss response before retrying the signed full body.
      }
      releasePool?.();
      ({ stream, responseHeaders, sessionFailure, releasePool } = await requestOnce('full'));
      status = Number(responseHeaders[':status'] || 502);
    }
    if (!(status === 409 && responseHeaders['x-aglit-responses-cache-miss'] === '1')) {
      onTransportAccepted?.();
    }
    try {
      trace.response(status, name => responseHeaders[name]);
      res.writeHead(status, http2ResponseHeaders(responseHeaders));
      await Promise.race([pipeHttp2ResponseBody(stream, res, bytes => trace.chunk(bytes)), sessionFailure]);
      return status;
    } finally {
      if (res.destroyed || !res.writableEnded || !stream.readableEnded) {
        if (!stream.closed) stream.close(http2.constants.NGHTTP2_CANCEL);
        if (!stream.destroyed) stream.destroy();
      }
      releasePool?.();
    }
  } finally {
    release();
  }
}

async function handleRequest(req, res, config, sharedTransport) {
  if ((req.url || '/') === '/health') {
    const gateStats = sharedTransport.gate.stats();
    const http2Stats = sharedTransport.http2Pools?.map(pool => pool.stats()) || [];
    const connectedHttp2Stats = http2Stats.filter(stats => stats.connected);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        authenticatedPreflightVersion: 1,
        upstreamRequestAccountingVersion: 2,
        loadedSourceSha256: LOADED_SOURCE_SHA256,
        authMode: config.authMode,
        deviceId: config.deviceId,
        targetBaseUrl: config.targetBaseUrl,
        publicApiTarget: config.targetIsPublicApi || isAglitPublicModelOrigin(config.targetBaseUrl),
        workerId: config.workerId,
        upstreamProtocol: sharedTransport.http2Pools ? 'h2' : 'http/1.1',
        upstreamSessionConnected: connectedHttp2Stats.length > 0,
        upstreamConnectedSessionCount: connectedHttp2Stats.length,
        upstreamSessionCount: http2Stats.length,
        upstreamLastError: http2Stats.find(stats => stats.lastError)?.lastError ?? null,
        upstreamRemoteMaxConcurrentStreams:
          connectedHttp2Stats[0]?.remoteMaxConcurrentStreams ?? null,
        upstreamSessionLoads: http2Stats.map(stats => stats.load),
        upstreamActiveStreams: gateStats.active,
        upstreamQueuedRequests: gateStats.queued,
        upstreamMaxConcurrentStreams: gateStats.maxActive,
        upstreamMaxQueuedRequests: gateStats.maxQueued,
        upstreamIsolatedUploadSessions: sharedTransport.isolatedHttp2Pools?.size || 0,
        responsesBodyCacheEntries: sharedTransport.responsesBodyCache.size,
      })
    );
    return;
  }

  const requestPath = req.url || '/';
  const method = req.method || 'GET';
  // Preflight must follow the same signed upstream path as inference. Only the
  // authenticated gateway can report readiness; a listening local proxy cannot.
  const originalBody = await readBody(req);
  const body = forceResponsesStoreFalse(originalBody, requestPath, method);
  const upstreamRequestPath = rewriteResponsesRequestPathForUpstream(
    requestPath,
    method,
    config.targetBaseUrl,
    config.targetIsPublicApi
  );

  if (sharedTransport.http2Pools && config.authMode !== 'managed-device') {
    const trace = createStreamTrace(req, 'h2', sharedTransport.traceWriter);
    const prepared = prepareResponsesTransport(
      body,
      requestPath,
      method,
      config,
      sharedTransport.responsesBodyCache
    );
    const abortController = new AbortController();
    const abort = () => {
      trace.abort('client_request_aborted');
      abortController.abort();
    };
    req.once('aborted', abort);
    res.once('close', () => {
      if (!res.writableEnded) {
        trace.abort('client_response_closed');
        abortController.abort();
      }
    });
    try {
      await forwardHttp2Request(
        req,
        res,
        config,
        { ...sharedTransport, abortController },
        prepared,
        upstreamRequestPath,
        () =>
          rememberResponsesTransportBody(
            sharedTransport.responsesBodyCache,
            prepared.cacheUpdate,
            config.responsesBodyCacheDir
          ),
        trace
      );
      trace.finish();
    } catch (error) {
      trace.finish(error);
      throw error;
    } finally {
      req.removeListener('aborted', abort);
    }
    return;
  }

  const upstreamUrl = new URL(upstreamRequestPath, config.targetBaseUrl);
  const headers = buildSignedHeaders({ req, config, body, requestPath: upstreamRequestPath });
  const trace = createStreamTrace(req, 'http/1.1', sharedTransport.traceWriter);
  trace.request(headers, body.length);
  const abortController = new AbortController();
  const abort = () => {
    trace.abort('client_request_aborted');
    abortController.abort();
  };
  const onClose = () => {
    if (!res.writableEnded) {
      trace.abort('client_response_closed');
      abortController.abort();
    }
  };
  req.once('aborted', abort);
  res.once('close', onClose);
  let release;
  let idleTimer;
  const resetIdleTimer = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      trace.abort('upstream_idle_timeout');
      abortController.abort(new Error('HTTP/1.1 upstream stream exceeded its idle timeout.'));
    }, config.upstreamIdleTimeoutMs || DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS);
    idleTimer.unref?.();
  };
  try {
    // HTTP/1.1 must share the admission/accounting and cancellation contract with
    // HTTP/2. Otherwise health reports idle while requests are still in flight.
    release = await sharedTransport.gate.acquire(abortController.signal);
    resetIdleTimer();
    const upstream = config.http2ConnectHost
      ? await requestViaConnectHost(config, {
          method,
          url: upstreamUrl,
          headers,
          body: method === 'GET' || method === 'HEAD' ? undefined : body,
          signal: abortController.signal,
        })
      : await fetch(upstreamUrl, {
          body: method === 'GET' || method === 'HEAD' ? undefined : body,
          duplex: 'half',
          headers,
          method,
          signal: abortController.signal,
        });

    resetIdleTimer();
    const responseHeaders = {};
    trace.response(upstream.status, name => upstream.headers.get?.(name) ??
      (() => { let value; upstream.headers.forEach((v, k) => { if (k === name) value = v; }); return value; })());
    upstream.headers.forEach((value, key) => {
      if (['content-encoding', 'content-length'].includes(key.toLowerCase())) {
        return;
      }

      responseHeaders[key] = value;
    });

    res.writeHead(upstream.status, responseHeaders);
    await pipeResponseBody(upstream, res, bytes => {
      trace.chunk(bytes);
      resetIdleTimer();
    });
    trace.finish();
  } catch (error) {
    trace.finish(error);
    throw error;
  } finally {
    clearTimeout(idleTimer);
    abort();
    release?.();
    req.removeListener('aborted', abort);
    res.removeListener('close', onClose);
  }
}

function requestViaConnectHost(config, options) {
  const targetUrl = options.url;
  const connectHost = config.http2ConnectHost;
  const connectPort =
    config.http2ConnectPort ||
    Number(targetUrl.port) ||
    (targetUrl.protocol === 'https:' ? 443 : 80);
  const transport = targetUrl.protocol === 'http:' ? http : https;
  const headers = { ...options.headers, Host: targetUrl.host };
  return new Promise((resolve, reject) => {
    const upstreamReq = transport.request(
      {
        hostname: connectHost,
        port: connectPort,
        servername: targetUrl.hostname,
        method: options.method || 'GET',
        path: `${targetUrl.pathname}${targetUrl.search}`,
        headers,
        signal: options.signal,
      },
      upstreamRes => {
        resolve({
          status: upstreamRes.statusCode || 502,
          headers: {
            forEach(fn) {
              for (const [key, value] of Object.entries(upstreamRes.headers || {})) {
                if (value === undefined) continue;
                if (Array.isArray(value)) {
                  for (const entry of value) fn(entry, key);
                } else {
                  fn(value, key);
                }
              }
            },
          },
          body: upstreamRes,
        });
      }
    );
    upstreamReq.on('error', reject);
    if (options.body && options.body.length) {
      upstreamReq.write(options.body);
    }
    upstreamReq.end();
  });
}

function handleUpgrade(req, socket, head, config) {
  if (config.authMode === 'managed-device') {
    socket.end('HTTP/1.1 501 Not Implemented\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    return;
  }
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

function createTransport(config, gate, responsesBodyCache) {
  const targetUrl = new URL(config.targetBaseUrl);
  const createConfiguredHttp2Pool = () =>
    createHttp2SessionPool(config.targetBaseUrl, {
      connectHost: config.http2ConnectHost,
      connectPort: config.http2ConnectPort,
      connectTimeoutMs: config.connectTimeoutMs,
      upstreamIdleTimeoutMs: config.upstreamIdleTimeoutMs,
    });
  const http2Pools =
    config.authMode !== 'managed-device' && (targetUrl.protocol === 'https:' || config.forceHttp2)
      ? Array.from({ length: config.http2SessionCount }, createConfiguredHttp2Pool)
      : null;
  const isolatedHttp2Pools = new Set();
  let nextHttp2PoolIndex = 0;
  const sharedTransport = {
    gate,
    http2Pools,
    isolatedHttp2Pools,
    responsesBodyCache,
    selectHttp2Pool: bodyByteLength => {
      if (!http2Pools?.length) throw new Error('HTTP/2 upstream pool is unavailable.');
      if (bodyByteLength >= config.http2IsolatedUploadBytes) {
        const pool = createConfiguredHttp2Pool();
        isolatedHttp2Pools.add(pool);
        let released = false;
        return {
          pool,
          release: () => {
            if (released) return;
            released = true;
            isolatedHttp2Pools.delete(pool);
            pool.close();
          },
        };
      }
      let selectedIndex = nextHttp2PoolIndex % http2Pools.length;
      let selectedLoad = Number.POSITIVE_INFINITY;
      for (let offset = 0; offset < http2Pools.length; offset += 1) {
        const candidateIndex = (nextHttp2PoolIndex + offset) % http2Pools.length;
        const candidateLoad = http2Pools[candidateIndex].stats().load;
        if (candidateLoad < selectedLoad) {
          selectedIndex = candidateIndex;
          selectedLoad = candidateLoad;
        }
      }
      nextHttp2PoolIndex = (selectedIndex + 1) % http2Pools.length;
      return { pool: http2Pools[selectedIndex], release: null };
    },
  };
  return sharedTransport;
}

function main() {
  const config = resolveConfig();
  const gate = createConcurrencyGate(config.maxConcurrentStreams, config.maxQueuedRequests);
  const cache = loadResponsesBodyCache(config.responsesBodyCacheDir);
  const generations = new Set();
  const createGeneration = nextConfig => {
    const target = new URL(nextConfig.targetBaseUrl);
    if (
      !['http:', 'https:'].includes(target.protocol) ||
      target.username ||
      target.password ||
      target.search ||
      target.hash
    ) {
      throw new Error('Invalid configured model upstream URL.');
    }
    const generation = {
      config: nextConfig,
      transport: createTransport(nextConfig, gate, cache),
      requests: 0,
      retired: false,
    };
    generations.add(generation);
    return generation;
  };
  const drain = generation => {
    if (!generation.retired || generation.requests !== 0) return;
    generation.transport.http2Pools?.forEach(pool => pool.close());
    generation.transport.isolatedHttp2Pools.forEach(pool => pool.close());
    generations.delete(generation);
  };
  let current = createGeneration(config);
  let stopping = false;
  const reload = () => {
    if (stopping) return;
    try {
      const next = resolveConfig();
      // Only trusted upstream transport settings reload; identity stays fixed.
      const keys = [
        'targetBaseUrl',
        'forceHttp2',
        'http2ConnectHost',
        'http2ConnectPort',
        'http2SessionCount',
        'http2IsolatedUploadBytes',
        'connectTimeoutMs',
        'upstreamIdleTimeoutMs',
      ];
      if (keys.every(key => next[key] === current.config[key])) return;
      const nextConfig = { ...config };
      for (const key of keys) nextConfig[key] = next[key];
      const replacement = createGeneration(nextConfig);
      const previous = current;
      current = replacement;
      previous.retired = true;
      drain(previous);
      process.stdout.write('Upstream configuration reloaded; prior requests draining.\n');
    } catch {
      process.stderr.write('Upstream configuration reload rejected; keeping current route.\n');
    }
  };
  const validRequestTarget = req => {
    const requestPath = req.url || '/';
    return (
      requestPath.startsWith('/') &&
      !requestPath.startsWith('//') &&
      !requestPath.includes('\\') &&
      new URL(requestPath, current.config.targetBaseUrl).origin ===
        new URL(current.config.targetBaseUrl).origin
    );
  };
  const server = http.createServer((req, res) => {
    if (stopping) {
      res.writeHead(503, { Connection: 'close' });
      res.end();
      return;
    }
    if (!validRequestTarget(req)) {
      res.writeHead(400);
      res.end();
      return;
    }
    const generation = current;
    generation.requests += 1;
    handleRequest(req, res, generation.config, generation.transport)
      .catch(error => {
        if (res.headersSent) {
          res.destroy(error);
          return;
        }
        const queueFull = error?.code === 'AGLIT_PROXY_QUEUE_FULL';
        res.writeHead(queueFull ? 503 : 502, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: queueFull ? 'signed_proxy_overloaded' : 'signed_proxy_failed',
            message: error instanceof Error ? error.message : String(error),
          })
        );
      })
      .finally(() => {
        generation.requests -= 1;
        drain(generation);
      });
  });
  server.on('upgrade', (req, socket, head) => {
    if (stopping) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return;
    }
    if (!validRequestTarget(req)) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }
    handleUpgrade(req, socket, head, current.config);
  });
  server.on('close', () => {
    for (const generation of generations) {
      generation.retired = true;
      drain(generation);
    }
  });

  // Watch atomic config replacement without signalling legacy processes, whose
  // default SIGHUP handling would terminate active streams.
  fs.watchFile(CONFIG_FILE, { interval: 1000, persistent: false }, reload);
  process.on('SIGHUP', reload);
  const stop = () => {
    if (stopping) return;
    stopping = true;
    fs.unwatchFile(CONFIG_FILE, reload);
    server.close();
    server.closeIdleConnections?.();
    for (const generation of generations) {
      generation.retired = true;
      drain(generation);
    }
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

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

module.exports = { rewriteResponsesRequestPathForUpstream, createStreamTrace, handleRequest, createConcurrencyGate };
if (require.main === module) main();
