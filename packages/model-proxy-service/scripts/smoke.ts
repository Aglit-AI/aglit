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
    res.end('data: [DONE]\n\n');
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found', url: req.url, method: req.method }));
});

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const { privateKey: untrustedPrivateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const workerPublicKey = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const body = JSON.stringify({ model: 'codex', input: 'hello', stream: true });
const bodySha256 = createHash('sha256').update(body).digest('hex');

const signedHeaders = (signingKey: KeyObject): Record<string, string> => {
  const timestamp = new Date().toISOString();
  const nonce = crypto.randomUUID();
  const canonical = [
    'method=POST',
    'path=/v1/responses',
    `timestamp=${timestamp}`,
    `nonce=${nonce}`,
    'workerId=mike',
    `bodySha256=${bodySha256}`,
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
    'x-aglit-body-sha256': bodySha256,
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
  allowUnsignedRequests: false,
  trustedWorkerPublicKey: workerPublicKey,
});
const proxyPort = await listen(proxy);
const codexAuthRoot = mkdtempSync(join(tmpdir(), 'aglit-model-proxy-codex-auth-'));
let codexBackendAttempts = 0;
const codexBackend = http.createServer((req, res) => {
  if (req.url === '/backend-api/codex/responses' && req.method === 'POST') {
    codexBackendAttempts += 1;
    if (req.headers.authorization !== 'Bearer refreshed-token') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'expired token' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: {"type":"response.output_text.delta","delta":"refreshed"}\n\n');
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
const codexBackendPort = await listen(codexBackend);
const refreshEndpointPort = await listen(refreshEndpoint);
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
const codexProxy = createModelProxyServer({
  host: '127.0.0.1',
  port: 0,
  upstreamBaseUrl: null,
  upstreamAuthorization: null,
  backend: 'codex',
  codexCliPath: 'codex',
  codexHome: codexAuthRoot,
  codexExtraPath: null,
  codexBackendBaseUrl: `http://127.0.0.1:${codexBackendPort}/backend-api/codex`,
  codexRefreshTokenUrl: `http://127.0.0.1:${refreshEndpointPort}/oauth/token`,
  codexRefreshTimeoutMs: 5000,
  allowUnsignedRequests: false,
  trustedWorkerPublicKey: workerPublicKey,
});
const codexProxyPort = await listen(codexProxy);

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
    headers: signedHeaders(privateKey),
    body,
  });
  const codexText = await readText(codexResponse);
  if (!codexResponse.ok || !codexText.includes('refreshed')) {
    throw new Error(`Unexpected Codex refresh retry response: ${codexResponse.status} ${codexText}`);
  }
  if (codexBackendAttempts !== 2) {
    throw new Error(`Expected Codex backend to be tried twice, got ${codexBackendAttempts}.`);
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
  await new Promise<void>(resolve => refreshEndpoint.close(() => resolve()));
  rmSync(codexAuthRoot, { recursive: true, force: true });
}
