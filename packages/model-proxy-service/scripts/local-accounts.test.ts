import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createModelProxyServer } from '../src/server';
import { buildLocalModelDispatchSigningInput } from '../src/local-model-dispatch-contract';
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
  const { privateKey: fleetPrivateKey, publicKey: fleetPublicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const grants = new Map<string, {
    ownerId: string; sessionId: string; provider: 'codex'; accountId: string;
    model: string; expiresAt: number;
  }>();
  grants.set('grant', { ownerId: 'owner', sessionId: 'session', provider: 'codex',
    accountId: 'first', model: 'gpt-6-astra', expiresAt: Date.now() + 60_000 });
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
    trustedWorkerPublicKey: fleetPublicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    localSignerPublicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    resolveLocalSessionGrant: grantId => grants.get(grantId) || null,
    codexBackendBaseUrl: `http://127.0.0.1:${upstreamPort}/backend-api/codex`,
    localAccountOwners: { owner: { codex: { first: home }, grok: {} } },
    localCodexModels: ['gpt-6-astra', 'gpt-5.6-sol'],
  });
  const port = await listen(proxy);
  let nonceCounter = 0;
  const dispatch = async (
    ownerId: string,
    poolId: string,
    model: string,
    version = 'v3',
    headerOwnerId = ownerId,
    transport = '',
    grantId = 'grant',
    nonce = `local-test-nonce-${++nonceCounter}`,
    signingKey = privateKey
  ) => {
    const path = '/v1/responses';
    const body = JSON.stringify({ model, input: 'hello', stream: true });
    const timestamp = new Date().toISOString();
    const bodySha256 = createHash('sha256').update(body).digest('hex');
    const signing = buildLocalModelDispatchSigningInput({ method: 'POST', path, timestamp,
      nonce, workerId: 'mike', body: Buffer.from(body), ownerId, sessionId: 'session', grantId });
    const canonical = version === 'v3' ? signing.canonical : [
      'method=POST',
      `path=${path}`,
      `timestamp=${timestamp}`,
      `nonce=${nonce}`,
      'workerId=mike',
      `bodySha256=${bodySha256}`,
      ...(version === 'v2' || version === 'v3'
        ? [`localOwnerId=${JSON.stringify(ownerId)}`, `localPoolId=${JSON.stringify(poolId)}`]
        : []),
    ].join('\n');
    return fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(version === 'v3' ? signing.headers : {}),
        'x-aglit-worker-id': 'mike',
        'x-aglit-request-timestamp': timestamp,
        'x-aglit-request-nonce': nonce,
        'x-aglit-signed-path': path,
        'x-aglit-body-sha256': bodySha256,
        'x-aglit-signature-version': version,
        'x-aglit-signature-algorithm': 'RSA-SHA256',
        'x-aglit-authenticated-user-id': headerOwnerId,
        'x-aglit-session-id': 'session',
        'x-aglit-local-grant-id': grantId,
        'x-aglit-model-account-pool-id': poolId,
        ...(transport ? { 'x-aglit-responses-transport': transport } : {}),
        'x-aglit-request-signature': sign('sha256', Buffer.from(canonical), signingKey).toString(
          'base64'
        ),
      },
      body,
    });
  };

  try {
    assert.equal((await dispatch('owner', 'local:owner', 'gpt-6-astra', 'v1')).status, 401);
    assert.equal((await dispatch('owner', 'local:owner', 'gpt-6-astra', 'v2')).status, 401);
    assert.equal(
      (await dispatch('owner', 'local:owner', 'gpt-6-astra', 'v3', 'other')).status,
      401
    );
    assert.equal(
      (await dispatch('owner', 'local:owner', 'gpt-6-astra', 'v3', 'owner', 'delta-v1')).status,
      403
    );
    assert.equal((await dispatch('owner', 'local:owner', 'gpt-6-astra', 'v3', 'owner', '', 'grant',
      'fleet-key-nonce', fleetPrivateKey)).status, 401);
    assert.equal((await dispatch('owner', 'local:owner', 'gpt-6-astra', 'v3', 'owner', '', 'unknown')).status, 403);
    assert.equal((await dispatch('other', 'local:other', 'gpt-6-astra')).status, 403);
    assert.equal((await dispatch('owner', 'local:other', 'gpt-6-astra')).status, 401);
    assert.equal((await dispatch('owner', 'local:owner', 'unlisted-model')).status, 403);
    grants.set('forged-session', { ...grants.get('grant')!, sessionId: 'another-session' });
    assert.equal((await dispatch('owner', 'local:owner', 'gpt-6-astra', 'v3', 'owner', '', 'forged-session')).status, 403);
    grants.set('forged-account', { ...grants.get('grant')!, accountId: 'unknown' });
    assert.equal((await dispatch('owner', 'local:owner', 'gpt-6-astra', 'v3', 'owner', '', 'forged-account')).status, 403);
    grants.set('forged-model', { ...grants.get('grant')!, model: 'gpt-5.6-sol' });
    assert.equal((await dispatch('owner', 'local:owner', 'gpt-6-astra', 'v3', 'owner', '', 'forged-model')).status, 403);
    grants.set('expired', { ...grants.get('grant')!, expiresAt: Date.now() - 1 });
    assert.equal((await dispatch('owner', 'local:owner', 'gpt-6-astra', 'v3', 'owner', '', 'expired')).status, 403);
    grants.delete('expired');
    const replayNonce = 'replay-nonce';
    const first = await dispatch('owner', 'local:owner', 'gpt-6-astra', 'v3', 'owner', '', 'grant', replayNonce);
    assert.equal(first.status, process.platform === 'win32' ? 403 : 200);
    await first.text();
    if (process.platform !== 'win32') {
      assert.equal((await dispatch('owner', 'local:owner', 'gpt-6-astra', 'v3', 'owner', '', 'grant', replayNonce)).status, 403);
    }
    grants.delete('grant');
    assert.equal((await dispatch('owner', 'local:owner', 'gpt-6-astra')).status, 403);
    grants.set('grant', { ownerId: 'owner', sessionId: 'session', provider: 'codex',
      accountId: 'first', model: 'gpt-6-astra', expiresAt: Date.now() + 60_000 });
    assert.ok(createModelsWorker);
    const app = createModelsWorker({
      requireAuth: async (context: any, next: () => Promise<void>) => {
        const userId = context.req.header('x-local-test-user-id') || 'owner';
        context.set('authenticatedUser', {
          id: userId,
          userId,
          email: context.req.header('x-local-test-email') || 'owner@example.com',
        });
        await next();
      },
    } as Parameters<typeof modelsWorkerModule.createModelsWorker>[0]);
    const gatewayRequest = (email?: string, userId?: string) =>
      new Request('https://console.aglit.ai/api/models/v1/responses', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(email ? { 'x-local-test-email': email } : {}),
          ...(userId ? { 'x-local-test-user-id': userId } : {}),
        },
        body: JSON.stringify({ model: 'gpt-6-astra', input: 'signed stream', stream: true }),
      });
    const gatewayEnv = (poolId: string) => ({
      MODEL_COMPANY_ALLOWLIST: {
        get: async (key: string) => {
          if (key === 'model-user:owner' || key === 'model-user:bad-owner') {
            return {
              userId: key.slice('model-user:'.length),
              email: key === 'model-user:owner' ? 'owner@example.com' : 'wrong@example.com',
              company: { id: 'example.com', name: 'Example' },
              tier: 'business',
              modelAccountPoolId: poolId,
              localModelAccountRequired: true,
            };
          }
          return key === 'company:example.com' || key === 'company:bad.example.com'
            ? {
                company: { id: 'example.com', name: 'Example' },
                tier: 'business',
                modelAccountPoolId: 'default',
              }
            : null;
        },
      },
      MODEL_WORKER_BASE_URL: `http://127.0.0.1:${port}`,
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: fleetPrivateKey
        .export({ format: 'der', type: 'pkcs8' })
        .toString('base64'),
    });
    const malformedPool = await app.fetch(
      gatewayRequest('owner@bad.example.com', 'bad-owner'),
      gatewayEnv('local:owner') as any
    );
    assert.equal(malformedPool.status, 403);
    const signedResponse = await app.fetch(gatewayRequest(), gatewayEnv('local:owner') as any);
    assert.equal(signedResponse.status, 401);
    assert.deepEqual(upstreamModels, process.platform === 'win32' ? [] : ['gpt-6-sol']);
  } finally {
    await close(proxy);
    await close(upstream);
    rmSync(home, { recursive: true, force: true });
  }
});
