import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import { createAccountModelProxyAuthToken, createModelProxyAuthToken, verifyModelProxyAuthToken } from './model-proxy-auth-token';
import { requireAuth } from './user-management-worker';
import { createModelsWorker } from './models-worker';

const secret = 'fixture-account-model-delegation-secret-material-only';
const account = { userId: 'fixture-owner', company: { id: 'fixture-company' }, tier: 'business',
  enabled: true, modelAccountPoolId: 'local:fixture-owner', localModelAccountRequired: true };
function fixture(record: unknown = account) {
  const app = new Hono();
  app.use('*', async (c, next) => { c.set('authService' as never, {} as never); c.set('userService' as never, {} as never); await next(); });
  app.route('/api/models', createModelsWorker({ requireAuth: requireAuth as any }));
  const env = { AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: secret,
    MODEL_COMPANY_ALLOWLIST: { get: async (key: string) => key === 'model-user:fixture-owner' ? record : null } };
  return (token: string, path = '/v1/preflight', method = 'POST') => app.request('https://console.aglit.ai/api/models' + path,
    { method, headers: { authorization: 'Bearer ' + token } }, env);
}

test('viewer account delegation reaches actual model preflight without asserting a device identity', async () => {
  const token = await createAccountModelProxyAuthToken({ secretMaterial: secret, email: 'owner@example.test', userId: 'fixture-owner' });
  assert.ok(token);
  const identity = await verifyModelProxyAuthToken(token, secret);
  assert.equal(identity?.userId, 'fixture-owner');
  assert.equal(identity?.deviceId, undefined);
  assert.equal((await fixture()(token)).status, 204);
  for (const record of [null, { ...account, enabled: false }, { ...account, userId: 'other-owner' },
    { ...account, modelAccountPoolId: 'local:other-owner' }]) {
    assert.equal((await fixture(record)(token)).status, 403);
  }
});

test('routing IDs never grant device or native browser authority', async () => {
  const legacy = await createModelProxyAuthToken({ secretMaterial: secret, email: 'owner@example.test', userId: 'fixture-owner', deviceId: 'claimed-device' });
  assert.ok(legacy);
  const denied = await fixture()(legacy);
  assert.equal(denied.status, 403);
  assert.equal((await denied.json() as any).error.code, 'verified_computer_required');
  const accountToken = await createAccountModelProxyAuthToken({ secretMaterial: secret, email: 'owner@example.test', userId: 'fixture-owner' });
  assert.ok(accountToken);
  const native = await fixture()(accountToken, '/backend-api/aura/identity', 'GET');
  assert.equal(native.status, 403);
  assert.equal((await native.json() as any).error.code, 'native_browser_device_required');
  assert.equal((await fixture()(accountToken + 'changed')).status, 401);
  assert.equal(await createAccountModelProxyAuthToken({ secretMaterial: secret, email: 'owner@example.test' }), null);
  assert.equal(await createAccountModelProxyAuthToken({ secretMaterial: secret, userId: 'fixture-owner' }), null);
});
