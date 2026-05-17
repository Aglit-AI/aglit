import { constants, createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import http from 'node:http';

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
const body = Buffer.from(JSON.stringify({ model: 'codex', input: 'hello', stream: true }));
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
}
