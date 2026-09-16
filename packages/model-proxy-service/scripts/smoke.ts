import { constants, createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createModelProxyServer } from '../src/server.js';

const readText = async (response: Response): Promise<string> => {
  const reader = response.body?.getReader();
  if (!reader) {
    return '';
  }
  const decoder = new TextDecoder();
  let output = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      return output;
    }
    output += decoder.decode(value, { stream: true });
  }
};

const readRequestText = async (req: http.IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
};

const listen = (server: http.Server): Promise<number> =>
  new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Unexpected server address.');
      }
      resolve(address.port);
    });
  });

const upstream = http.createServer((req, res) => {
  if (req.url === '/v1/responses' && req.method === 'POST') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
    });
    res.write('data: {"type":"response.output_text.delta","delta":"hel"}\n\n');
    res.write('data: {"type":"response.output_text.delta","delta":"lo"}\n\n');
    res.write(
      'data: {"type":"response.completed","response":{"id":"resp_smoke","usage":{"input_tokens":2,"output_tokens":3,"total_tokens":5}}}\n\n'
    );
    res.end('data: [DONE]\n\n');
    return;
  }
  if (req.url === '/status' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        hourly_limit: 100,
        hourly_remaining: 95,
        weekly_limit: 1000,
        weekly_remaining: 995,
        credits_remaining: 42,
      })
    );
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found', url: req.url, method: req.method }));
});

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const { privateKey: untrustedPrivateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const workerPublicKey = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const body = JSON.stringify({ model: 'codex', input: 'hello', stream: true });
const codexBodyWithTools = JSON.stringify({
  model: 'codex',
  input: 'hello',
  stream: true,
  reasoning: { effort: 'high', summary: 'auto' },
  reasoning_effort: 'high',
  model_reasoning_effort: 'high',
  store: false,
  service_tier: 'priority',
  tools: [
    {
      type: 'function',
      name: 'view_image',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
  ],
});
const bodySha256 = createHash('sha256').update(body).digest('hex');

const fakeJwt = (email: string, expiresAtSeconds: number): string =>
  [
    Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url'),
    Buffer.from(
      JSON.stringify({
        exp: expiresAtSeconds,
        'https://api.openai.com/profile.email': email,
      })
    ).toString('base64url'),
    'signature',
  ].join('.');

const signedHeaders = (
  signingKey: KeyObject,
  options: { method?: string; path?: string; body?: string } = {}
): Record<string, string> => {
  const requestMethod = options.method || 'POST';
  const requestPath = options.path || '/v1/responses';
  const requestBody = options.body ?? body;
  const requestBodySha256 = createHash('sha256').update(requestBody).digest('hex');
  const timestamp = new Date().toISOString();
  const nonce = crypto.randomUUID();
  const canonical = [
    `method=${requestMethod}`,
    `path=${requestPath}`,
    `timestamp=${timestamp}`,
    `nonce=${nonce}`,
    'workerId=mike',
    `bodySha256=${requestBodySha256}`,
  ].join('\n');
  const signature = sign('RSA-SHA256', Buffer.from(canonical), {
    key: signingKey,
    padding: constants.RSA_PKCS1_PADDING,
  }).toString('base64url');

  return {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    'x-aglit-worker-id': 'mike',
    'x-aglit-dispatch-id': crypto.randomUUID(),
    'x-aglit-request-timestamp': timestamp,
    'x-aglit-request-nonce': nonce,
    'x-aglit-body-sha256': requestBodySha256,
    'x-aglit-signature-version': 'v1',
    'x-aglit-signature-algorithm': 'RSA-SHA256',
    'x-aglit-request-signature': signature,
  };
};

const upstreamPort = await listen(upstream);
const proxy = createModelProxyServer({
  host: '127.0.0.1',
  port: 0,
  upstreamBaseUrl: `http://127.0.0.1:${upstreamPort}`,
  upstreamAuthorization: null,
  backend: 'proxy',
  codexCliPath: 'codex',
  codexHome: `${process.env.HOME}/.codex`,
  codexExtraPath: null,
  hourlyTokenLimit: 10,
  weeklyTokenLimit: 20,
  allowUnsignedRequests: false,
  trustedWorkerPublicKey: workerPublicKey,
});
const proxyPort = await listen(proxy);
const codexAuthRoot = mkdtempSync(join(tmpdir(), 'aglit-model-proxy-codex-auth-'));
const quotaAuthRootA = mkdtempSync(join(tmpdir(), 'aglit-model-proxy-codex-quota-a-'));
const quotaAuthRootB = mkdtempSync(join(tmpdir(), 'aglit-model-proxy-codex-quota-b-'));
const allQuotaAuthRootA = mkdtempSync(join(tmpdir(), 'aglit-model-proxy-codex-all-quota-a-'));
const allQuotaAuthRootB = mkdtempSync(join(tmpdir(), 'aglit-model-proxy-codex-all-quota-b-'));
const rateLimitAuthRootA = mkdtempSync(join(tmpdir(), 'aglit-model-proxy-codex-rate-limit-a-'));
const rateLimitAuthRootB = mkdtempSync(join(tmpdir(), 'aglit-model-proxy-codex-rate-limit-b-'));
const authRotationRootA = mkdtempSync(join(tmpdir(), 'aglit-model-proxy-codex-auth-rotation-a-'));
const authRotationRootB = mkdtempSync(join(tmpdir(), 'aglit-model-proxy-codex-auth-rotation-b-'));
const reusedTokenRootA = mkdtempSync(join(tmpdir(), 'aglit-model-proxy-codex-reused-token-a-'));
const reusedTokenRootB = mkdtempSync(join(tmpdir(), 'aglit-model-proxy-codex-reused-token-b-'));
const duplicateAccountRootOld = mkdtempSync(
  join(tmpdir(), 'aglit-model-proxy-codex-duplicate-old-')
);
const duplicateAccountRootNew = mkdtempSync(
  join(tmpdir(), 'aglit-model-proxy-codex-duplicate-new-')
);
const duplicateAccountRootOther = mkdtempSync(
  join(tmpdir(), 'aglit-model-proxy-codex-duplicate-other-')
);
const nowSeconds = Math.floor(Date.now() / 1000);
const duplicateOldAccessToken = fakeJwt('duplicate@example.com', nowSeconds + 3600);
const duplicateNewAccessToken = fakeJwt('duplicate@example.com', nowSeconds + 7200);
const duplicateOtherAccessToken = fakeJwt('other@example.com', nowSeconds + 7200);
const modelCompatibilityRootA = mkdtempSync(
  join(tmpdir(), 'aglit-model-proxy-codex-model-compat-a-')
);
const modelCompatibilityRootB = mkdtempSync(
  join(tmpdir(), 'aglit-model-proxy-codex-model-compat-b-')
);
const disabledGrokHome = join(tmpdir(), `aglit-model-proxy-disabled-grok-${crypto.randomUUID()}`);
let codexBackendAttempts = 0;
let codexModelsUrl = '';
const codexBackendResponseBodies: string[] = [];
const quotaBackendAuthorizations: string[] = [];
const authRotationBackendAuthorizations: string[] = [];
const credentialRoutingBackendAuthorizations: string[] = [];
const modelCompatibilityAuthorizations: string[] = [];
const codexBackend = http.createServer(async (req, res) => {
  if (req.url === '/backend-api/codex/responses' && req.method === 'POST') {
    codexBackendAttempts += 1;
    codexBackendResponseBodies.push(await readRequestText(req));
    if (req.headers.authorization !== 'Bearer refreshed-token') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'expired token' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: {"type":"response.output_text.delta","delta":"refreshed"}\n\n');
    return;
  }
  if (req.url?.startsWith('/backend-api/codex/models') && req.method === 'GET') {
    codexModelsUrl = req.url;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: [] }));
    return;
  }
  if (req.url === '/backend-api/api/codex/usage' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        hourly_limit: 200,
        hourly_remaining: 199,
        weekly_limit: 2000,
        weekly_remaining: 1999,
        credits_remaining: 84,
      })
    );
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found', url: req.url, method: req.method }));
});
const refreshEndpoint = http.createServer((req, res) => {
  if (req.url === '/oauth/token' && req.method === 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        access_token: 'refreshed-token',
        refresh_token: 'next-refresh-token',
      })
    );
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found' }));
});
const quotaBackend = http.createServer((req, res) => {
  if (req.url === '/backend-api/codex/responses' && req.method === 'POST') {
    quotaBackendAuthorizations.push(String(req.headers.authorization || ''));
    if (
      req.headers.authorization === 'Bearer quota-token' ||
      req.headers.authorization === 'Bearer rate-limit-token' ||
      req.headers.authorization === 'Bearer exhausted-token-a' ||
      req.headers.authorization === 'Bearer exhausted-token-b'
    ) {
      if (req.headers.authorization === 'Bearer rate-limit-token') {
        res.writeHead(429, { 'Content-Type': 'text/plain' });
        res.end(
          'exceeded retry limit, last status: 429 Too Many Requests, request id: a038ba5bac32dc3c-SJC'
        );
        return;
      }
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: {
            message: 'You exceeded your current quota.',
            code: 'insufficient_quota',
          },
        })
      );
      return;
    }
    if (req.headers.authorization === 'Bearer healthy-token') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: {"type":"response.output_text.delta","delta":"rotated"}\n\ndata: [DONE]\n\n');
      return;
    }
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found', url: req.url, method: req.method }));
});
const authRotationBackend = http.createServer((req, res) => {
  if (req.url === '/backend-api/codex/responses' && req.method === 'POST') {
    authRotationBackendAuthorizations.push(String(req.headers.authorization || ''));
    if (req.headers.authorization === 'Bearer expired-token') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'expired token' } }));
      return;
    }
    if (req.headers.authorization === 'Bearer fallback-token') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: {"type":"response.output_text.delta","delta":"auth-rotated"}\n\n');
      return;
    }
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found', url: req.url, method: req.method }));
});
const credentialRoutingBackend = http.createServer((req, res) => {
  if (req.url === '/backend-api/codex/responses' && req.method === 'POST') {
    credentialRoutingBackendAuthorizations.push(String(req.headers.authorization || ''));
    if (req.headers.authorization === 'Bearer reused-token') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: {
            code: 'refresh_token_reused',
            message: 'Refresh token has already been used.',
          },
        })
      );
      return;
    }
    if (
      req.headers.authorization === 'Bearer reused-fallback-token' ||
      req.headers.authorization === `Bearer ${duplicateNewAccessToken}`
    ) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(
        `data: {"type":"response.output_text.delta","delta":"${
          req.headers.authorization === 'Bearer reused-fallback-token'
            ? 'reused-rotated'
            : 'dedup-selected'
        }"}\n\ndata: [DONE]\n\n`
      );
      return;
    }
    if (req.headers.authorization === `Bearer ${duplicateOldAccessToken}`) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Older duplicate credential was selected.' } }));
      return;
    }
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found', url: req.url, method: req.method }));
});
const modelCompatibilityBackend = http.createServer((req, res) => {
  if (req.url === '/backend-api/codex/responses' && req.method === 'POST') {
    modelCompatibilityAuthorizations.push(String(req.headers.authorization || ''));
    if (req.headers.authorization === 'Bearer unsupported-model-token') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          detail: `The 'gpt-5.6' model is not supported when using Codex with a ChatGPT account.`,
        })
      );
      return;
    }
    if (req.headers.authorization === 'Bearer supported-model-token') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(
        'data: {"type":"response.output_text.delta","delta":"compat-rotated"}\n\ndata: [DONE]\n\n'
      );
      return;
    }
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found', url: req.url, method: req.method }));
});
const failingRefreshEndpoint = http.createServer((req, res) => {
  if (req.url === '/oauth/token' && req.method === 'POST') {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'invalid_grant' }));
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found' }));
});
const codexBackendPort = await listen(codexBackend);
const refreshEndpointPort = await listen(refreshEndpoint);
const quotaBackendPort = await listen(quotaBackend);
const authRotationBackendPort = await listen(authRotationBackend);
const credentialRoutingBackendPort = await listen(credentialRoutingBackend);
const modelCompatibilityBackendPort = await listen(modelCompatibilityBackend);
const failingRefreshEndpointPort = await listen(failingRefreshEndpoint);
writeFileSync(
  join(codexAuthRoot, 'auth.json'),
  JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'expired-token',
      refresh_token: 'refresh-token',
    },
  }),
  'utf8'
);
writeFileSync(
  join(quotaAuthRootA, 'auth.json'),
  JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'quota-token',
      refresh_token: 'quota-refresh-token',
    },
  }),
  'utf8'
);
writeFileSync(
  join(quotaAuthRootB, 'auth.json'),
  JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'healthy-token',
      refresh_token: 'healthy-refresh-token',
    },
  }),
  'utf8'
);
writeFileSync(
  join(allQuotaAuthRootA, 'auth.json'),
  JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'exhausted-token-a',
      refresh_token: 'exhausted-refresh-token-a',
    },
  }),
  'utf8'
);
writeFileSync(
  join(allQuotaAuthRootB, 'auth.json'),
  JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'exhausted-token-b',
      refresh_token: 'exhausted-refresh-token-b',
    },
  }),
  'utf8'
);
writeFileSync(
  join(rateLimitAuthRootA, 'auth.json'),
  JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'rate-limit-token',
      refresh_token: 'rate-limit-refresh-token',
    },
  }),
  'utf8'
);
writeFileSync(
  join(rateLimitAuthRootB, 'auth.json'),
  JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'healthy-token',
      refresh_token: 'healthy-refresh-token',
    },
  }),
  'utf8'
);
writeFileSync(
  join(authRotationRootA, 'auth.json'),
  JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'expired-token',
      refresh_token: 'expired-refresh-token',
    },
  }),
  'utf8'
);
writeFileSync(
  join(authRotationRootB, 'auth.json'),
  JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'fallback-token',
      refresh_token: 'fallback-refresh-token',
    },
  }),
  'utf8'
);
writeFileSync(
  join(reusedTokenRootA, 'auth.json'),
  JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'reused-token',
      refresh_token: 'used-refresh-token',
    },
  }),
  'utf8'
);
writeFileSync(
  join(reusedTokenRootB, 'auth.json'),
  JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'reused-fallback-token',
      refresh_token: 'fallback-refresh-token',
    },
  }),
  'utf8'
);
writeFileSync(
  join(duplicateAccountRootOld, 'auth.json'),
  JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: duplicateOldAccessToken,
      refresh_token: 'duplicate-old-refresh-token',
    },
  }),
  'utf8'
);
writeFileSync(
  join(duplicateAccountRootNew, 'auth.json'),
  JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: duplicateNewAccessToken,
      refresh_token: 'duplicate-new-refresh-token',
    },
  }),
  'utf8'
);
writeFileSync(
  join(duplicateAccountRootOther, 'auth.json'),
  JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: duplicateOtherAccessToken,
      refresh_token: 'other-refresh-token',
    },
  }),
  'utf8'
);
writeFileSync(
  join(modelCompatibilityRootA, 'auth.json'),
  JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'unsupported-model-token',
      refresh_token: 'unsupported-model-refresh-token',
    },
  }),
  'utf8'
);
writeFileSync(
  join(modelCompatibilityRootB, 'auth.json'),
  JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'supported-model-token',
      refresh_token: 'supported-model-refresh-token',
    },
  }),
  'utf8'
);
const codexProxy = createModelProxyServer({
  host: '127.0.0.1',
  port: 0,
  upstreamBaseUrl: null,
  upstreamAuthorization: null,
  backend: 'codex',
  codexDisableFastPriorityServiceTier: true,
  codexForceReasoningEffort: 'medium',
  responsesStatefulRewriteEnabled: false,
  codexCliPath: 'codex',
  codexHome: codexAuthRoot,
  codexAccountHomes: { 'codex-smoke@example.com': codexAuthRoot },
  codexAccountPools: { 'smoke-pool': ['codex-smoke@example.com'] },
  codexExtraPath: null,
  codexBackendBaseUrl: `http://127.0.0.1:${codexBackendPort}/backend-api/codex`,
  codexClientVersion: '9.8.7-test',
  grokHome: disabledGrokHome,
  codexRefreshTokenUrl: `http://127.0.0.1:${refreshEndpointPort}/oauth/token`,
  codexRefreshTimeoutMs: 5000,
  allowUnsignedRequests: false,
  trustedWorkerPublicKey: workerPublicKey,
});
const codexProxyPort = await listen(codexProxy);
const quotaRotationProxy = createModelProxyServer({
  host: '127.0.0.1',
  port: 0,
  upstreamBaseUrl: null,
  upstreamAuthorization: null,
  backend: 'codex',
  grokHome: disabledGrokHome,
  codexCliPath: 'codex',
  codexHome: quotaAuthRootA,
  codexHomes: [quotaAuthRootA, quotaAuthRootB],
  codexExtraPath: null,
  codexBackendBaseUrl: `http://127.0.0.1:${quotaBackendPort}/backend-api/codex`,
  codexRefreshTokenUrl: `http://127.0.0.1:${refreshEndpointPort}/oauth/token`,
  codexRefreshTimeoutMs: 5000,
  allowUnsignedRequests: false,
  trustedWorkerPublicKey: workerPublicKey,
});
const quotaRotationProxyPort = await listen(quotaRotationProxy);
const allQuotaProxy = createModelProxyServer({
  host: '127.0.0.1',
  port: 0,
  upstreamBaseUrl: null,
  upstreamAuthorization: null,
  backend: 'codex',
  grokHome: disabledGrokHome,
  codexCliPath: 'codex',
  codexHome: allQuotaAuthRootA,
  codexHomes: [allQuotaAuthRootA, allQuotaAuthRootB],
  codexExtraPath: null,
  codexBackendBaseUrl: `http://127.0.0.1:${quotaBackendPort}/backend-api/codex`,
  codexRefreshTokenUrl: `http://127.0.0.1:${refreshEndpointPort}/oauth/token`,
  codexRefreshTimeoutMs: 5000,
  codexHomeFailureCooldownMs: 60_000,
  allowUnsignedRequests: false,
  trustedWorkerPublicKey: workerPublicKey,
});
const allQuotaProxyPort = await listen(allQuotaProxy);
const rateLimitRotationProxy = createModelProxyServer({
  host: '127.0.0.1',
  port: 0,
  upstreamBaseUrl: null,
  upstreamAuthorization: null,
  backend: 'codex',
  grokHome: disabledGrokHome,
  codexCliPath: 'codex',
  codexHome: rateLimitAuthRootA,
  codexHomes: [rateLimitAuthRootA, rateLimitAuthRootB],
  codexExtraPath: null,
  codexBackendBaseUrl: `http://127.0.0.1:${quotaBackendPort}/backend-api/codex`,
  codexRefreshTokenUrl: `http://127.0.0.1:${refreshEndpointPort}/oauth/token`,
  codexRefreshTimeoutMs: 5000,
  allowUnsignedRequests: false,
  trustedWorkerPublicKey: workerPublicKey,
});
const rateLimitRotationProxyPort = await listen(rateLimitRotationProxy);
const authRotationProxy = createModelProxyServer({
  host: '127.0.0.1',
  port: 0,
  upstreamBaseUrl: null,
  upstreamAuthorization: null,
  backend: 'codex',
  grokHome: disabledGrokHome,
  codexCliPath: 'codex',
  codexHome: authRotationRootA,
  codexHomes: [authRotationRootA, authRotationRootB],
  codexExtraPath: null,
  codexBackendBaseUrl: `http://127.0.0.1:${authRotationBackendPort}/backend-api/codex`,
  codexRefreshTokenUrl: `http://127.0.0.1:${failingRefreshEndpointPort}/oauth/token`,
  codexRefreshTimeoutMs: 5000,
  allowUnsignedRequests: false,
  trustedWorkerPublicKey: workerPublicKey,
});
const authRotationProxyPort = await listen(authRotationProxy);
const reusedTokenProxy = createModelProxyServer({
  host: '127.0.0.1',
  port: 0,
  upstreamBaseUrl: null,
  upstreamAuthorization: null,
  backend: 'codex',
  grokHome: disabledGrokHome,
  codexCliPath: 'codex',
  codexHome: reusedTokenRootA,
  codexHomes: [reusedTokenRootA, reusedTokenRootB],
  codexExtraPath: null,
  codexBackendBaseUrl: `http://127.0.0.1:${credentialRoutingBackendPort}/backend-api/codex`,
  codexRefreshTokenUrl: `http://127.0.0.1:${refreshEndpointPort}/oauth/token`,
  codexRefreshTimeoutMs: 5000,
  allowUnsignedRequests: false,
  trustedWorkerPublicKey: workerPublicKey,
});
const reusedTokenProxyPort = await listen(reusedTokenProxy);
const duplicateAccountProxy = createModelProxyServer({
  host: '127.0.0.1',
  port: 0,
  upstreamBaseUrl: null,
  upstreamAuthorization: null,
  backend: 'codex',
  grokHome: disabledGrokHome,
  codexCliPath: 'codex',
  codexHome: duplicateAccountRootOld,
  codexHomes: [duplicateAccountRootOld, duplicateAccountRootNew, duplicateAccountRootOther],
  codexExtraPath: null,
  codexBackendBaseUrl: `http://127.0.0.1:${credentialRoutingBackendPort}/backend-api/codex`,
  codexRefreshTokenUrl: `http://127.0.0.1:${refreshEndpointPort}/oauth/token`,
  codexRefreshTimeoutMs: 5000,
  allowUnsignedRequests: false,
  trustedWorkerPublicKey: workerPublicKey,
});
const duplicateAccountProxyPort = await listen(duplicateAccountProxy);
const modelCompatibilityProxy = createModelProxyServer({
  host: '127.0.0.1',
  port: 0,
  upstreamBaseUrl: null,
  upstreamAuthorization: null,
  backend: 'codex',
  grokHome: disabledGrokHome,
  codexCliPath: 'codex',
  codexHome: modelCompatibilityRootA,
  codexHomes: [modelCompatibilityRootA, modelCompatibilityRootB],
  codexExtraPath: null,
  codexBackendBaseUrl: `http://127.0.0.1:${modelCompatibilityBackendPort}/backend-api/codex`,
  codexRefreshTokenUrl: `http://127.0.0.1:${refreshEndpointPort}/oauth/token`,
  codexRefreshTimeoutMs: 5000,
  allowUnsignedRequests: false,
  trustedWorkerPublicKey: workerPublicKey,
});
const modelCompatibilityProxyPort = await listen(modelCompatibilityProxy);

try {
  const response = await fetch(`http://127.0.0.1:${proxyPort}/v1/responses`, {
    method: 'POST',
    headers: signedHeaders(privateKey),
    body,
  });
  const text = await readText(response);
  if (!response.ok || !text.includes('hel') || !text.includes('[DONE]')) {
    throw new Error(`Unexpected smoke response: ${response.status} ${text}`);
  }
  const statusResponse = await fetch(`http://127.0.0.1:${proxyPort}/status`, {
    method: 'GET',
    headers: signedHeaders(privateKey, {
      method: 'GET',
      path: '/status',
      body: '',
    }),
  });
  const statusJson = (await statusResponse.json()) as {
    account?: { normalized?: { credits?: { remaining?: number } } };
    observedUsage?: {
      hourly?: { totalTokens?: number; limit?: number; remaining?: number };
      weekly?: { totalTokens?: number; limit?: number; remaining?: number };
    };
  };
  if (!statusResponse.ok) {
    throw new Error(`Unexpected status response: ${statusResponse.status}`);
  }
  if (statusJson.account?.normalized?.credits?.remaining !== 42) {
    throw new Error(`Expected upstream credits in status, got ${JSON.stringify(statusJson)}`);
  }
  if (
    statusJson.observedUsage?.hourly?.totalTokens !== 5 ||
    statusJson.observedUsage.hourly.limit !== 10 ||
    statusJson.observedUsage.hourly.remaining !== 5 ||
    statusJson.observedUsage?.weekly?.totalTokens !== 5 ||
    statusJson.observedUsage.weekly.limit !== 20 ||
    statusJson.observedUsage.weekly.remaining !== 15
  ) {
    throw new Error(`Expected observed usage limits in status, got ${JSON.stringify(statusJson)}`);
  }

  const rejected = await fetch(`http://127.0.0.1:${proxyPort}/v1/responses`, {
    method: 'POST',
    headers: signedHeaders(untrustedPrivateKey),
    body,
  });
  if (rejected.status !== 401) {
    throw new Error(`Expected untrusted worker key to be rejected, got ${rejected.status}.`);
  }

  const codexResponse = await fetch(`http://127.0.0.1:${codexProxyPort}/v1/responses`, {
    method: 'POST',
    headers: signedHeaders(privateKey, { body: codexBodyWithTools }),
    body: codexBodyWithTools,
  });
  const codexText = await readText(codexResponse);
  if (!codexResponse.ok || !codexText.includes('refreshed')) {
    throw new Error(
      `Unexpected Codex refresh retry response: ${codexResponse.status} ${codexText}`
    );
  }
  if (codexBackendAttempts !== 2) {
    throw new Error(`Expected Codex backend to be tried twice, got ${codexBackendAttempts}.`);
  }
  const forwardedCodexBody = JSON.parse(codexBackendResponseBodies[0] || '{}') as {
    previous_response_id?: unknown;
    service_tier?: unknown;
    store?: unknown;
    reasoning?: { effort?: unknown; summary?: unknown };
    reasoning_effort?: unknown;
    model_reasoning_effort?: unknown;
    tools?: Array<{ type?: string; name?: string }>;
  };
  if (
    !forwardedCodexBody.tools?.some(tool => tool.type === 'function' && tool.name === 'view_image')
  ) {
    throw new Error(
      `Expected Codex backend request to include the view_image function tool, got ${JSON.stringify(
        forwardedCodexBody.tools
      )}`
    );
  }
  if (forwardedCodexBody.service_tier !== undefined) {
    throw new Error(
      `Expected Codex backend request to strip service_tier, got ${JSON.stringify(
        forwardedCodexBody
      )}`
    );
  }
  if (forwardedCodexBody.store !== false) {
    throw new Error(
      `Expected Codex backend request to preserve store:false, got ${JSON.stringify(
        forwardedCodexBody
      )}`
    );
  }
  if (forwardedCodexBody.reasoning?.effort !== 'medium') {
    throw new Error(
      `Expected Codex backend request to force reasoning.effort medium, got ${JSON.stringify(
        forwardedCodexBody
      )}`
    );
  }
  if (forwardedCodexBody.reasoning_effort !== 'medium') {
    throw new Error(
      `Expected Codex backend request to force reasoning_effort medium, got ${JSON.stringify(
        forwardedCodexBody
      )}`
    );
  }
  if (forwardedCodexBody.model_reasoning_effort !== 'medium') {
    throw new Error(
      `Expected Codex backend request to force model_reasoning_effort medium, got ${JSON.stringify(
        forwardedCodexBody
      )}`
    );
  }
  if (forwardedCodexBody.previous_response_id !== undefined) {
    throw new Error(
      `Expected Codex backend request not to inject previous_response_id, got ${JSON.stringify(
        forwardedCodexBody
      )}`
    );
  }

  const nativeRelayBody = JSON.stringify({
    model: 'codex',
    input: 'native-relay-smoke',
    store: false,
    service_tier: 'priority',
    reasoning: { effort: 'high' },
  });
  const nativeRelayResponse = await fetch(
    `http://127.0.0.1:${codexProxyPort}/backend-api/codex/responses`,
    {
      method: 'POST',
      headers: signedHeaders(privateKey, {
        path: '/backend-api/codex/responses',
        body: nativeRelayBody,
      }),
      body: nativeRelayBody,
    }
  );
  const nativeRelayText = await readText(nativeRelayResponse);
  if (!nativeRelayResponse.ok || !nativeRelayText.includes('refreshed')) {
    throw new Error(
      `Unexpected native Codex relay response: ${nativeRelayResponse.status} ${nativeRelayText}`
    );
  }
  const nativeForwardedBody = JSON.parse(codexBackendResponseBodies.at(-1) || '{}') as {
    previous_response_id?: unknown;
    service_tier?: unknown;
    store?: unknown;
    reasoning?: { effort?: unknown };
  };
  if (nativeForwardedBody.service_tier !== undefined) {
    throw new Error(
      `Expected native Codex relay to strip service_tier, got ${JSON.stringify(nativeForwardedBody)}`
    );
  }
  if (nativeForwardedBody.store !== false) {
    throw new Error(
      `Expected native Codex relay to preserve store:false, got ${JSON.stringify(nativeForwardedBody)}`
    );
  }
  if (nativeForwardedBody.reasoning?.effort !== 'medium') {
    throw new Error(
      `Expected native Codex relay to force reasoning.effort medium, got ${JSON.stringify(
        nativeForwardedBody
      )}`
    );
  }
  if (nativeForwardedBody.previous_response_id !== undefined) {
    throw new Error(
      `Expected native Codex relay not to inject previous_response_id, got ${JSON.stringify(
        nativeForwardedBody
      )}`
    );
  }

  const backendBodiesBeforeLargeRequest = codexBackendResponseBodies.length;
  const largeBody = JSON.stringify({
    model: 'codex',
    input: 'x'.repeat(1500),
    store: false,
    service_tier: 'priority',
  });
  const largeResponse = await fetch(
    `http://127.0.0.1:${codexProxyPort}/backend-api/codex/responses`,
    {
      method: 'POST',
      headers: signedHeaders(privateKey, {
        path: '/backend-api/codex/responses',
        body: largeBody,
      }),
      body: largeBody,
    }
  );
  const largeResponseText = await readText(largeResponse);
  if (!largeResponse.ok || !largeResponseText.includes('refreshed')) {
    throw new Error(
      `Expected large Codex request to be forwarded, got ${largeResponse.status} ${largeResponseText}`
    );
  }
  if (codexBackendResponseBodies.length !== backendBodiesBeforeLargeRequest + 1) {
    throw new Error('Expected large Codex request to reach the backend without a size cap.');
  }
  const codexModelsResponse = await fetch(`http://127.0.0.1:${codexProxyPort}/v1/models`, {
    method: 'GET',
    headers: signedHeaders(privateKey, {
      method: 'GET',
      path: '/v1/models',
      body: '',
    }),
  });
  if (!codexModelsResponse.ok) {
    throw new Error(`Unexpected Codex models response: ${codexModelsResponse.status}`);
  }
  if (!codexModelsUrl.includes('client_version=9.8.7-test')) {
    throw new Error(`Expected dynamic Codex client_version, got ${codexModelsUrl}`);
  }
  const codexStatusResponse = await fetch(`http://127.0.0.1:${codexProxyPort}/status`, {
    method: 'GET',
    headers: signedHeaders(privateKey, {
      method: 'GET',
      path: '/status',
      body: '',
    }),
  });
  const codexHealthResponse = await fetch(`http://127.0.0.1:${codexProxyPort}/health`);
  const codexHealthJson = (await codexHealthResponse.json()) as {
    codexDisableFastPriorityServiceTier?: boolean;
    codexForceReasoningEffort?: string | null;
    responsesStatefulRewriteEnabled?: boolean;
  };
  if (
    !codexHealthResponse.ok ||
    codexHealthJson.codexDisableFastPriorityServiceTier !== true ||
    codexHealthJson.codexForceReasoningEffort !== 'medium' ||
    codexHealthJson.responsesStatefulRewriteEnabled !== false
  ) {
    throw new Error(
      `Unexpected Codex health mitigation state: ${codexHealthResponse.status} ${JSON.stringify(
        codexHealthJson
      )}`
    );
  }

  const codexStatusJson = (await codexStatusResponse.json()) as {
    pool?: {
      id?: string;
      requestedId?: string | null;
      fallbackApplied?: boolean;
      accountIds?: string[];
      accountCount?: number;
      aggregate?: { credits?: { remaining?: number | null } };
    };
    account?: { normalized?: { credits?: { remaining?: number } } };
  };
  if (!codexStatusResponse.ok || codexStatusJson.account?.normalized?.credits?.remaining !== 84) {
    throw new Error(
      `Unexpected Codex status response: ${codexStatusResponse.status} ${JSON.stringify(
        codexStatusJson
      )}`
    );
  }
  if (
    codexStatusJson.pool?.id !== 'default' ||
    codexStatusJson.pool.accountCount !== 1 ||
    codexStatusJson.pool.aggregate?.credits?.remaining !== 84
  ) {
    throw new Error(`Unexpected default Codex pool status: ${JSON.stringify(codexStatusJson)}`);
  }
  const namedPoolStatusPath = '/status?poolId=smoke-pool';
  const namedPoolStatusResponse = await fetch(
    `http://127.0.0.1:${codexProxyPort}${namedPoolStatusPath}`,
    {
      method: 'GET',
      headers: signedHeaders(privateKey, {
        method: 'GET',
        path: namedPoolStatusPath,
        body: '',
      }),
    }
  );
  const namedPoolStatusJson = (await namedPoolStatusResponse.json()) as {
    pool?: {
      id?: string;
      requestedId?: string | null;
      fallbackApplied?: boolean;
      accountIds?: string[];
      accountCount?: number;
      aggregate?: { credits?: { remaining?: number | null } };
    };
    account?: { normalized?: { credits?: { remaining?: number } }; poolAccounts?: unknown[] };
  };
  if (
    !namedPoolStatusResponse.ok ||
    namedPoolStatusJson.pool?.id !== 'smoke-pool' ||
    namedPoolStatusJson.pool.requestedId !== 'smoke-pool' ||
    namedPoolStatusJson.pool.fallbackApplied !== false ||
    namedPoolStatusJson.pool.accountCount !== 1 ||
    namedPoolStatusJson.pool.accountIds?.[0] !== 'codex-smoke@example.com' ||
    namedPoolStatusJson.account?.normalized?.credits?.remaining !== 84 ||
    namedPoolStatusJson.pool.aggregate?.credits?.remaining !== 84
  ) {
    throw new Error(
      `Unexpected named Codex pool status: ${namedPoolStatusResponse.status} ${JSON.stringify(
        namedPoolStatusJson
      )}`
    );
  }
  const refreshedAuth = JSON.parse(readFileSync(join(codexAuthRoot, 'auth.json'), 'utf8')) as {
    tokens?: { access_token?: string; refresh_token?: string };
  };
  if (
    refreshedAuth.tokens?.access_token !== 'refreshed-token' ||
    refreshedAuth.tokens?.refresh_token !== 'next-refresh-token'
  ) {
    throw new Error('Expected Codex auth.json to be updated with refreshed tokens.');
  }

  const quotaRotationResponse = await fetch(
    `http://127.0.0.1:${quotaRotationProxyPort}/v1/responses`,
    {
      method: 'POST',
      headers: signedHeaders(privateKey),
      body,
    }
  );
  const quotaRotationText = await readText(quotaRotationResponse);
  if (!quotaRotationResponse.ok || !quotaRotationText.includes('rotated')) {
    throw new Error(
      `Unexpected quota rotation response: ${quotaRotationResponse.status} ${quotaRotationText}`
    );
  }
  if (
    quotaBackendAuthorizations.length < 2 ||
    quotaBackendAuthorizations[0] !== 'Bearer quota-token' ||
    quotaBackendAuthorizations[1] !== 'Bearer healthy-token'
  ) {
    throw new Error(
      `Expected quota rotation to try quota-token then healthy-token, got ${JSON.stringify(
        quotaBackendAuthorizations
      )}`
    );
  }

  quotaBackendAuthorizations.length = 0;
  const postRotationResponse = await fetch(
    `http://127.0.0.1:${quotaRotationProxyPort}/v1/responses`,
    {
      method: 'POST',
      headers: signedHeaders(privateKey),
      body,
    }
  );
  const postRotationText = await readText(postRotationResponse);
  if (!postRotationResponse.ok || !postRotationText.includes('rotated')) {
    throw new Error(
      `Unexpected post-rotation response: ${postRotationResponse.status} ${postRotationText}`
    );
  }
  if (!quotaBackendAuthorizations.includes('Bearer healthy-token')) {
    throw new Error(
      `Expected rotated home to remain active, got ${JSON.stringify(quotaBackendAuthorizations)}`
    );
  }

  quotaBackendAuthorizations.length = 0;
  const allQuotaResponse = await fetch(`http://127.0.0.1:${allQuotaProxyPort}/v1/responses`, {
    method: 'POST',
    headers: signedHeaders(privateKey),
    body,
  });
  if (allQuotaResponse.status !== 429) {
    throw new Error(`Expected all-quota proxy to return 429, got ${allQuotaResponse.status}.`);
  }
  const expectedAllQuotaAuthorizations = ['Bearer exhausted-token-a', 'Bearer exhausted-token-b'];
  if (
    JSON.stringify(quotaBackendAuthorizations) !== JSON.stringify(expectedAllQuotaAuthorizations)
  ) {
    throw new Error(
      `Expected all-quota proxy to probe each exhausted home once, got ${JSON.stringify(
        quotaBackendAuthorizations
      )}`
    );
  }

  quotaBackendAuthorizations.length = 0;
  const cachedAllQuotaResponse = await fetch(`http://127.0.0.1:${allQuotaProxyPort}/v1/responses`, {
    method: 'POST',
    headers: signedHeaders(privateKey),
    body,
  });
  if (cachedAllQuotaResponse.status !== 429) {
    throw new Error(
      `Expected cached all-quota proxy to return 429, got ${cachedAllQuotaResponse.status}.`
    );
  }
  if (quotaBackendAuthorizations.length !== 0) {
    throw new Error(
      `Expected exhausted Codex homes to stay on cooldown, got ${JSON.stringify(
        quotaBackendAuthorizations
      )}`
    );
  }

  quotaBackendAuthorizations.length = 0;
  const rateLimitRotationResponse = await fetch(
    `http://127.0.0.1:${rateLimitRotationProxyPort}/v1/responses`,
    {
      method: 'POST',
      headers: signedHeaders(privateKey),
      body,
    }
  );
  const rateLimitRotationText = await readText(rateLimitRotationResponse);
  if (!rateLimitRotationResponse.ok || !rateLimitRotationText.includes('rotated')) {
    throw new Error(
      `Unexpected rate-limit rotation response: ${rateLimitRotationResponse.status} ${rateLimitRotationText}`
    );
  }
  const expectedRateLimitAuthorizations = ['Bearer rate-limit-token', 'Bearer healthy-token'];
  if (
    JSON.stringify(quotaBackendAuthorizations.slice(0, 2)) !==
    JSON.stringify(expectedRateLimitAuthorizations)
  ) {
    throw new Error(
      `Expected rate-limit rotation to try rate-limit-token then healthy-token, got ${JSON.stringify(
        quotaBackendAuthorizations
      )}`
    );
  }

  const authRotationResponse = await fetch(
    `http://127.0.0.1:${authRotationProxyPort}/v1/responses`,
    {
      method: 'POST',
      headers: signedHeaders(privateKey),
      body,
    }
  );
  const authRotationText = await readText(authRotationResponse);
  if (!authRotationResponse.ok || !authRotationText.includes('auth-rotated')) {
    throw new Error(
      `Unexpected auth rotation response: ${authRotationResponse.status} ${authRotationText}`
    );
  }
  if (
    authRotationBackendAuthorizations.length < 2 ||
    authRotationBackendAuthorizations[0] !== 'Bearer expired-token' ||
    authRotationBackendAuthorizations[1] !== 'Bearer fallback-token'
  ) {
    throw new Error(
      `Expected auth rotation to try expired-token then fallback-token, got ${JSON.stringify(
        authRotationBackendAuthorizations
      )}`
    );
  }

  credentialRoutingBackendAuthorizations.length = 0;
  const reusedTokenResponse = await fetch(`http://127.0.0.1:${reusedTokenProxyPort}/v1/responses`, {
    method: 'POST',
    headers: signedHeaders(privateKey),
    body,
  });
  const reusedTokenText = await readText(reusedTokenResponse);
  if (!reusedTokenResponse.ok || !reusedTokenText.includes('reused-rotated')) {
    throw new Error(
      `Unexpected reused-token rotation response: ${reusedTokenResponse.status} ${reusedTokenText}`
    );
  }
  if (
    JSON.stringify(credentialRoutingBackendAuthorizations) !==
    JSON.stringify(['Bearer reused-token', 'Bearer reused-fallback-token'])
  ) {
    throw new Error(
      `Expected refresh_token_reused to rotate accounts once, got ${JSON.stringify(
        credentialRoutingBackendAuthorizations
      )}`
    );
  }

  credentialRoutingBackendAuthorizations.length = 0;
  const duplicateAccountResponse = await fetch(
    `http://127.0.0.1:${duplicateAccountProxyPort}/v1/responses`,
    {
      method: 'POST',
      headers: signedHeaders(privateKey),
      body,
    }
  );
  const duplicateAccountText = await readText(duplicateAccountResponse);
  if (!duplicateAccountResponse.ok || !duplicateAccountText.includes('dedup-selected')) {
    throw new Error(
      `Unexpected duplicate-account response: ${duplicateAccountResponse.status} ${duplicateAccountText}`
    );
  }
  if (
    JSON.stringify(credentialRoutingBackendAuthorizations) !==
    JSON.stringify([`Bearer ${duplicateNewAccessToken}`])
  ) {
    throw new Error(
      `Expected duplicate account homes to select only the freshest credential, got ${JSON.stringify(
        credentialRoutingBackendAuthorizations
      )}`
    );
  }

  const modelCompatibilityResponse = await fetch(
    `http://127.0.0.1:${modelCompatibilityProxyPort}/v1/responses`,
    {
      method: 'POST',
      headers: signedHeaders(privateKey),
      body,
    }
  );
  const modelCompatibilityText = await readText(modelCompatibilityResponse);
  if (!modelCompatibilityResponse.ok || !modelCompatibilityText.includes('compat-rotated')) {
    throw new Error(
      `Unexpected model compatibility rotation response: ${modelCompatibilityResponse.status} ${modelCompatibilityText}`
    );
  }
  const expectedModelCompatibilityAuthorizations = [
    'Bearer unsupported-model-token',
    'Bearer supported-model-token',
  ];
  if (
    JSON.stringify(modelCompatibilityAuthorizations.slice(0, 2)) !==
    JSON.stringify(expectedModelCompatibilityAuthorizations)
  ) {
    throw new Error(
      `Expected model compatibility rotation to try unsupported-model-token then supported-model-token, got ${JSON.stringify(
        modelCompatibilityAuthorizations
      )}`
    );
  }

  const health = await fetch(`http://127.0.0.1:${proxyPort}/health`);
  const healthJson = (await health.json()) as { trustedWorkerPublicKeyFingerprint?: string };
  const expectedFingerprint = createHash('sha256')
    .update(Buffer.from(workerPublicKey, 'base64'))
    .digest('hex');
  if (healthJson.trustedWorkerPublicKeyFingerprint !== expectedFingerprint) {
    throw new Error('Health endpoint reported the wrong trusted worker key fingerprint.');
  }

  console.log('[model-proxy-service smoke] passed');
} finally {
  await new Promise<void>(resolve => proxy.close(() => resolve()));
  await new Promise<void>(resolve => upstream.close(() => resolve()));
  await new Promise<void>(resolve => codexProxy.close(() => resolve()));
  await new Promise<void>(resolve => codexBackend.close(() => resolve()));
  await new Promise<void>(resolve => quotaRotationProxy.close(() => resolve()));
  await new Promise<void>(resolve => allQuotaProxy.close(() => resolve()));
  await new Promise<void>(resolve => rateLimitRotationProxy.close(() => resolve()));
  await new Promise<void>(resolve => quotaBackend.close(() => resolve()));
  await new Promise<void>(resolve => authRotationProxy.close(() => resolve()));
  await new Promise<void>(resolve => authRotationBackend.close(() => resolve()));
  await new Promise<void>(resolve => reusedTokenProxy.close(() => resolve()));
  await new Promise<void>(resolve => duplicateAccountProxy.close(() => resolve()));
  await new Promise<void>(resolve => credentialRoutingBackend.close(() => resolve()));
  await new Promise<void>(resolve => modelCompatibilityProxy.close(() => resolve()));
  await new Promise<void>(resolve => modelCompatibilityBackend.close(() => resolve()));
  await new Promise<void>(resolve => refreshEndpoint.close(() => resolve()));
  await new Promise<void>(resolve => failingRefreshEndpoint.close(() => resolve()));
  rmSync(codexAuthRoot, { recursive: true, force: true });
  rmSync(quotaAuthRootA, { recursive: true, force: true });
  rmSync(quotaAuthRootB, { recursive: true, force: true });
  rmSync(allQuotaAuthRootA, { recursive: true, force: true });
  rmSync(allQuotaAuthRootB, { recursive: true, force: true });
  rmSync(rateLimitAuthRootA, { recursive: true, force: true });
  rmSync(rateLimitAuthRootB, { recursive: true, force: true });
  rmSync(authRotationRootA, { recursive: true, force: true });
  rmSync(authRotationRootB, { recursive: true, force: true });
  rmSync(reusedTokenRootA, { recursive: true, force: true });
  rmSync(reusedTokenRootB, { recursive: true, force: true });
  rmSync(duplicateAccountRootOld, { recursive: true, force: true });
  rmSync(duplicateAccountRootNew, { recursive: true, force: true });
  rmSync(duplicateAccountRootOther, { recursive: true, force: true });
  rmSync(modelCompatibilityRootA, { recursive: true, force: true });
  rmSync(modelCompatibilityRootB, { recursive: true, force: true });
}
