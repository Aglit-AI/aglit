import http from 'node:http';
import { generateKeyPairSync } from 'node:crypto';

import { createModelProxyServer } from '../../model-proxy-service/src/server.js';
import { createModelsWorker } from '../src/worker/models-worker';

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

let upstreamSawAuthorization = false;
let upstreamSawPath = '';
let upstreamSawModelAccountPoolId = '';

const upstream = http.createServer((req, res) => {
  upstreamSawAuthorization = Boolean(req.headers.authorization);
  upstreamSawPath = req.url || '';
  upstreamSawModelAccountPoolId = String(req.headers['x-aglit-model-account-pool-id'] || '');
  if (req.url === '/v1/responses' && req.method === 'POST') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
    });
    res.write('data: {"delta":"ok"}\n\n');
    res.end('data: [DONE]\n\n');
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found', url: req.url, method: req.method }));
});

const requireAuth = async (c: any, next: () => Promise<void>) => {
  c.set('authenticatedUser', {
    id: 'user_test',
    userId: 'public_user_test',
    email: c.req.header('x-smoke-user-email') || 'mike@example.com',
  });
  await next();
};

const allowlist = {
  async get(key: string) {
    if (key === 'company:example.com') {
      return {
        company: {
          id: 'example.com',
          name: 'Example',
        },
        tier: 'business',
      };
    }
    if (key === 'demo-account:demo-account@example.test') {
      return {
        email: 'demo-account@example.test',
        company: {
          id: 'aglit.ai',
          name: 'Aglit AI',
        },
        tier: 'demo',
        modelAccountPoolId: 'demo-pool',
      };
    }
    return null;
  },
};

const main = async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const { privateKey: staleModelPrivateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const workerPrivateKey = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const workerPublicKey = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const staleModelWorkerPrivateKey = staleModelPrivateKey
    .export({ format: 'der', type: 'pkcs8' })
    .toString('base64');
  const upstreamPort = await listen(upstream);
  const modelProxy = createModelProxyServer({
    host: '127.0.0.1',
    port: 0,
    upstreamBaseUrl: `http://127.0.0.1:${upstreamPort}`,
    upstreamAuthorization: null,
    trustedWorkerPublicKey: workerPublicKey,
  });
  const modelProxyPort = await listen(modelProxy);
  const app = createModelsWorker({ requireAuth });

  try {
    const response = await app.fetch(
      new Request('https://console.aglit.ai/api/models/v1/responses', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer public-api-user-token',
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({ model: 'codex', input: 'hello', stream: true }),
      }),
      {
        MODEL_COMPANY_ALLOWLIST: allowlist,
        MODEL_WORKER_BASE_URL: `http://127.0.0.1:${modelProxyPort}`,
        AGLIT_MODEL_PROXY_WORKER_IDENTITY_PRIVATE_KEY: staleModelWorkerPrivateKey,
        AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: workerPrivateKey,
      } as any
    );
    const text = await readText(response);
    if (!response.ok || !text.includes('[DONE]')) {
      throw new Error(`Unexpected public proxy response: ${response.status} ${text}`);
    }
    if (upstreamSawPath !== '/v1/responses') {
      throw new Error(`Unexpected upstream path: ${upstreamSawPath}`);
    }
    if (upstreamSawAuthorization) {
      throw new Error('Public API caller Authorization header leaked to upstream.');
    }
    if (upstreamSawModelAccountPoolId !== 'default') {
      throw new Error(`Expected default model account pool, got ${upstreamSawModelAccountPoolId}.`);
    }
    const demoResponse = await app.fetch(
      new Request('https://console.aglit.ai/api/models/v1/responses', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer public-api-user-token',
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          'x-smoke-user-email': 'demo-account@example.test',
        },
        body: JSON.stringify({ model: 'codex', input: 'hello from demo', stream: true }),
      }),
      {
        MODEL_COMPANY_ALLOWLIST: allowlist,
        MODEL_WORKER_BASE_URL: `http://127.0.0.1:${modelProxyPort}`,
        AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: workerPrivateKey,
      } as any
    );
    const demoText = await readText(demoResponse);
    if (!demoResponse.ok || !demoText.includes('[DONE]')) {
      throw new Error(`Unexpected demo account proxy response: ${demoResponse.status} ${demoText}`);
    }
    if (upstreamSawModelAccountPoolId !== 'demo-pool') {
      throw new Error(
        `Expected demo-pool model account pool, got ${upstreamSawModelAccountPoolId}.`
      );
    }
    console.log('[public-api model proxy smoke] passed');
  } finally {
    await new Promise<void>(resolve => modelProxy.close(() => resolve()));
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
};

void main();
