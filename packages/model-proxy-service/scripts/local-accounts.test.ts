import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createModelProxyServer } from '../src/server';
import * as modelsWorkerModule from '../../public-api/src/worker/models-worker';

const createModelsWorker =
  modelsWorkerModule.createModelsWorker ||
  (modelsWorkerModule as typeof modelsWorkerModule & { default?: typeof modelsWorkerModule })
    .default?.createModelsWorker;

const listen = (server: http.Server): Promise<number> =>
  new Promise(resolve =>
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP address.');
      resolve(address.port);
    })
  );

const close = (server: http.Server): Promise<void> =>
  new Promise((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));

test('local accounts require signed owner and pool, reject other owners and unsupported models', async () => {
  const home = mkdtempSync(join(tmpdir(), 'aglit-local-codex-'));
  const authFile = join(home, 'auth.json');
  writeFileSync(authFile, JSON.stringify({ tokens: { access_token: 'local-test-access-token' } }));
  chmodSync(home, 0o700);
  chmodSync(authFile, 0o600);
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const upstreamModels: string[] = [];
  const upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      upstreamModels.push(JSON.parse(Buffer.concat(chunks).toString()).model);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: {"type":"response.completed","response":{"id":"resp_local","output":[]}}\n\n');
    });
  });
  const upstreamPort = await listen(upstream);
  const proxy = createModelProxyServer({
    host: '127.0.0.1',
    port: 0,
    backend: 'codex',
    upstreamBaseUrl: null,
    upstreamAuthorization: null,
    trustedWorkerPublicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    codexBackendBaseUrl: `http://127.0.0.1:${upstreamPort}/backend-api/codex`,
    localAccountOwners: { owner: { codex: { first: home }, grok: {} } },
    localCodexModels: ['gpt-6-astra', 'gpt-5.6-sol'],
  });
  const port = await listen(proxy);
  const dispatch = async (
    ownerId: string,
    poolId: string,
    model: string,
    version = 'v2',
    headerOwnerId = ownerId,
    transport = ''
  ) => {
    const path = '/v1/responses';
    const body = JSON.stringify({ model, input: 'hello', stream: true });
    const timestamp = new Date().toISOString();
    const nonce = 'local-test-nonce';
    const bodySha256 = createHash('sha256').update(body).digest('hex');
    const canonical = [
      'method=POST',
      `path=${path}`,
      `timestamp=${timestamp}`,
      `nonce=${nonce}`,
      'workerId=mike',
      `bodySha256=${bodySha256}`,
      ...(version === 'v2'
        ? [`localOwnerId=${JSON.stringify(ownerId)}`, `localPoolId=${JSON.stringify(poolId)}`]
        : []),
    ].join('\n');
    return fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-aglit-worker-id': 'mike',
        'x-aglit-request-timestamp': timestamp,
        'x-aglit-request-nonce': nonce,
        'x-aglit-signed-path': path,
        'x-aglit-body-sha256': bodySha256,
        'x-aglit-signature-version': version,
        'x-aglit-signature-algorithm': 'RSA-SHA256',
        'x-aglit-authenticated-user-id': headerOwnerId,
        'x-aglit-model-account-pool-id': poolId,
        ...(transport ? { 'x-aglit-responses-transport': transport } : {}),
        'x-aglit-request-signature': sign('sha256', Buffer.from(canonical), privateKey).toString(
          'base64'
        ),
      },
      body,
    });
  };

  try {
    assert.equal((await dispatch('owner', 'local:owner', 'gpt-6-astra', 'v1')).status, 403);
    assert.equal(
      (await dispatch('owner', 'local:owner', 'gpt-6-astra', 'v2', 'other')).status,
      401
    );
    assert.equal(
      (await dispatch('owner', 'local:owner', 'gpt-6-astra', 'v2', 'owner', 'delta-v1')).status,
      403
    );
    assert.equal((await dispatch('other', 'local:other', 'gpt-6-astra')).status, 403);
    assert.equal((await dispatch('owner', 'local:other', 'gpt-6-astra')).status, 403);
    assert.equal((await dispatch('owner', 'local:owner', 'unlisted-model')).status, 403);
    assert.ok(createModelsWorker);
    const app = createModelsWorker({
      requireAuth: async (context: any, next: () => Promise<void>) => {
        context.set('authenticatedUser', {
          id: 'owner',
          userId: 'owner',
          email: 'owner@example.com',
        });
        await next();
      },
    } as Parameters<typeof modelsWorkerModule.createModelsWorker>[0]);
    const signedResponse = await app.fetch(
      new Request('https://console.aglit.ai/api/models/v1/responses', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'gpt-6-astra', input: 'signed stream', stream: true }),
      }),
      {
        MODEL_COMPANY_ALLOWLIST: {
          get: async (key: string) =>
            key === 'company:example.com'
              ? {
                  company: { id: 'example.com', name: 'Example' },
                  tier: 'business',
                  modelAccountPoolId: 'local:owner',
                }
              : null,
        },
        MODEL_WORKER_BASE_URL: `http://127.0.0.1:${port}`,
        AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: privateKey
          .export({ format: 'der', type: 'pkcs8' })
          .toString('base64'),
      } as any
    );
    if (process.platform !== 'win32') {
      assert.equal(signedResponse.status, 200);
      assert.match(await signedResponse.text(), /response.completed/);
      const response = await dispatch('owner', 'local:owner', 'gpt-5.6-sol');
      assert.equal(response.status, 200);
      await response.text();
      assert.deepEqual(upstreamModels, ['gpt-6-sol', 'gpt-5.6-sol']);
    } else {
      assert.equal(signedResponse.status, 403);
      assert.deepEqual(upstreamModels, []);
    }
  } finally {
    await close(proxy);
    await close(upstream);
    rmSync(home, { recursive: true, force: true });
  }
});
