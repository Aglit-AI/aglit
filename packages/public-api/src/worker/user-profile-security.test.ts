import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import type { User } from '@aglit-ai/types';
import { UserInformationService } from '../core/services/user-information-service';
import { InvalidPublicUserProfileUpdate } from '../core/services/public-user-profile';
import userManagementWorker, { requireAuth } from './user-management-worker';
import {
  createModelProxyAuthToken,
  verifyModelProxyAuthToken,
} from './model-proxy-auth-token';

const signingSecret = 'in-memory-test-worker-secret-material-only'.repeat(2);

function memoryKv(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const writes: string[] = [];
  return {
    values,
    writes,
    get: async (key: string, options?: string | { type?: string }) => {
      const value = values.get(key) ?? null;
      const type = typeof options === 'string' ? options : options?.type;
      return value !== null && type === 'json' ? JSON.parse(value) : value;
    },
    put: async (key: string, value: string) => {
      writes.push(key);
      values.set(key, value);
    },
    delete: async (key: string) => {
      writes.push(key);
      values.delete(key);
    },
    list: async () => ({ keys: [], list_complete: true, cursor: '' }),
  };
}

function profileFixture() {
  const user: User = {
    id: 'email_review',
    userId: 'review-public-id',
    email: 'review@example.test',
    provider: 'email',
    firstName: 'Review',
    lastName: 'Account',
    picture: 'https://example.test/profile.png',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    plan: 'Free',
    subscriptionID: 'server-managed-subscription',
    planExpirationDate: 42,
    googleRefreshToken: 'stored-google-refresh',
    googleAccessToken: 'stored-google-access',
    appleRefreshToken: 'stored-apple-refresh',
    microsoftRefreshToken: 'stored-microsoft-refresh',
  };
  const registry = memoryKv({ ['user:' + user.id]: JSON.stringify(user) });
  const emailIndex = memoryKv({ [user.email]: user.id });
  const service = new UserInformationService(registry as any, emailIndex as any);
  const authService = {
    extractSessionFromCookie: (value: string | null) => value === 'session=review' ? 'review' : null,
    validateSession: async (id: string) => id === 'review'
      ? { userId: user.id, email: user.email, csrfToken: 'test-csrf' }
      : null,
    validateCsrfToken: (expected: string, actual: string) => expected === actual,
    getCsrfCookieName: () => 'test-csrf',
    getCsrfCookieOptions: () => 'Secure; SameSite=Lax',
  };
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('userService', service);
    c.set('authService', authService);
    await next();
  });
  app.route('/api/users', userManagementWorker);
  app.route('/', userManagementWorker);
  const env = {
    USER_REGISTRY: registry,
    EMAIL_TO_USER_ID: emailIndex,
    SUBSCRIPTION_REGISTRY: memoryKv(),
    SUBDOMAIN_REGISTRY: memoryKv(),
    STRIPE_SECRET_KEY: 'sk_test_in_memory_placeholder',
    AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: signingSecret,
  };
  const request = (input: unknown, path = '/api/users/me', headers?: Record<string, string>) =>
    app.request('https://console.aglit.ai' + path, {
      method: 'PUT',
      body: typeof input === 'string' ? input : JSON.stringify(input),
      headers: { 'content-type': 'application/json', cookie: 'session=review',
        'x-aglit-csrf': 'test-csrf', ...headers },
    }, env);
  return { user, registry, emailIndex, service, app, env, request };
}

test('actual profile routes reject identity, billing, credential and unknown fields before writes', async () => {
  const f = profileFixture();
  const blocked = {
    email: 'admin@example.test', id: 'other', userId: 'other', provider: 'google',
    plan: 'EnterprisePro', subscriptionID: 'forged', planExpirationDate: 9999999999999,
    isAutomaticRenewalDisabled: true, enableAnywhereAccess: true,
    anywhereAccessShareUnlockExpiresAt: 9999999999999,
    anywhereAccessShareUnlockClaimedAt: 1, anywhereAccessShareUnlockPlatform: 'share_link',
    runInVirtualMachine: true, picture: 'https://example.test/forged.png',
    googleRefreshToken: 'forged', googleAccessToken: 'forged', googleAccessTokenExpiresAt: 'future',
    appleRefreshToken: 'forged', appleAccessToken: 'forged', appleAccessTokenExpiresAt: 'future',
    appleSignInClientId: 'forged', facebookAccessToken: 'forged',
    facebookAccessTokenExpiresAt: 'future', xRefreshToken: 'forged', xAccessToken: 'forged',
    xAccessTokenExpiresAt: 'future', xUsername: 'forged', microsoftRefreshToken: 'forged',
    microsoftAccessToken: 'forged', microsoftAccessTokenExpiresAt: 'future', role: 'admin',
  };
  for (const path of ['/api/users/me', '/me']) {
    for (const [field, value] of Object.entries(blocked)) {
      const response = await f.request({ firstName: 'Should not persist', [field]: value }, path);
      assert.equal(response.status, 400, field + ' at ' + path);
    }
    assert.equal((await f.request('{"firstName":"bad","__proto__":{"plan":"Pro"}}', path)).status, 400);
  }
  assert.deepEqual(f.registry.writes, []);
  assert.deepEqual(f.emailIndex.writes, []);
  assert.deepEqual(JSON.parse(f.registry.values.get('user:' + f.user.id)!), f.user);
});

test('profile field types, lengths, non-object payloads and malformed JSON fail without writes', async () => {
  const f = profileFixture();
  for (const input of [null, [], false, 1, '{"', { firstName: null }, { lastName: {} },
    { firstName: 1 }, { lastName: 'x'.repeat(129) }, { firstName: ['name'] }]) {
    assert.equal((await f.request(input)).status, 400);
  }
  assert.deepEqual(f.registry.writes, []);
});

test('profile updates preserve trusted fields and return only public profile data', async () => {
  const f = profileFixture();
  const response = await f.request({ firstName: 'Updated', lastName: '' });
  assert.equal(response.status, 200);
  const result = await response.json() as any;
  assert.deepEqual(result.user, {
    id: f.user.id, userId: f.user.userId, email: f.user.email,
    firstName: 'Updated', lastName: '', picture: f.user.picture,
    profilePicture: f.user.picture, plan: f.user.plan,
  });
  const stored = JSON.parse(f.registry.values.get('user:' + f.user.id)!);
  for (const field of ['email', 'plan', 'subscriptionID', 'planExpirationDate',
    'googleRefreshToken', 'googleAccessToken', 'appleRefreshToken', 'microsoftRefreshToken']) {
    assert.equal(stored[field], (f.user as any)[field]);
    if (field.endsWith('Token') || field === 'subscriptionID') assert.equal(field in result.user, false);
  }
  assert.equal(stored.firstName, 'Updated');
  assert.equal(stored.lastName, '');
  assert.deepEqual(f.emailIndex.writes, []);
});

test('authenticated profile GET returns names and picture without stored credentials', async () => {
  const f = profileFixture();
  const response = await f.app.request('https://console.aglit.ai/api/users/me',
    { headers: { cookie: 'session=review' } }, f.env);
  assert.equal(response.status, 200);
  const result = await response.json() as any;
  assert.equal(result.user.firstName, f.user.firstName);
  assert.equal(result.user.picture, f.user.picture);
  for (const field of ['googleRefreshToken', 'googleAccessToken', 'appleRefreshToken',
    'microsoftRefreshToken', 'subscriptionID']) assert.equal(field in result.user, false);
});

test('profile route requires authentication and session CSRF validation', async () => {
  const f = profileFixture();
  assert.equal((await f.request({ firstName: 'Denied' }, '/api/users/me', { cookie: '' })).status, 401);
  assert.equal((await f.request({ firstName: 'Denied' }, '/api/users/me', { 'x-aglit-csrf': '' })).status, 403);
  assert.deepEqual(f.registry.writes, []);
});

test('public service validates before even a missing public ID migration; trusted updates still work', async () => {
  const f = profileFixture();
  const legacy = { ...f.user, userId: undefined };
  f.registry.values.set('user:' + f.user.id, JSON.stringify(legacy));
  await assert.rejects(f.service.updatePublicProfile(f.user.id, { plan: 'Pro' }),
    InvalidPublicUserProfileUpdate);
  assert.deepEqual(f.registry.writes, []);
  f.registry.values.set('user:' + f.user.id, JSON.stringify(f.user));
  const result = await f.service.updateUser(f.user.id, {
    email: 'verified@example.test', plan: 'Pro', subscriptionID: 'trusted-subscription',
    googleRefreshToken: 'trusted-refreshed-token',
  });
  assert.equal(result.user.plan, 'Pro');
  assert.equal(result.user.googleRefreshToken, 'trusted-refreshed-token');
  assert.equal(f.emailIndex.values.get('verified@example.test'), f.user.id);
});

test('signed model token authenticates model routes and cannot reach account or device handlers', async () => {
  const token = await createModelProxyAuthToken({
    secretMaterial: signingSecret, email: 'review@example.test', userId: 'review-public-id',
  });
  assert.ok(token);
  const app = new Hono();
  let hits = 0;
  app.use('*', async (c, next) => {
    c.set('authService', {});
    c.set('userService', {});
    await next();
  });
  app.use('*', requireAuth as any);
  app.all('*', c => { hits += 1; return c.json({ ok: true }); });
  const env = { AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: signingSecret };
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.equal((await app.request('https://console.aglit.ai/api/models/v1/responses',
      { method, headers: { authorization: 'Bearer ' + token } }, env)).status, 200);
  }
  const expectedHits = hits;
  for (const path of ['/api/users/me', '/me', '/api/users/me/devices', '/api/subscriptions/me',
    '/api/companies/roles', '/api/push/send', '/api/models-admin/v1/responses',
    '/api/models/../users/me']) {
    for (const method of ['GET', 'PUT', 'POST', 'DELETE']) {
      assert.equal((await app.request('https://console.aglit.ai' + path,
        { method, headers: { authorization: 'Bearer ' + token } }, env)).status, 403, path);
    }
  }
  assert.equal(hits, expectedHits);
  const f = profileFixture();
  assert.equal((await f.request({ firstName: 'Denied' }, '/api/users/me',
    { authorization: 'Bearer ' + token })).status, 403);
  assert.deepEqual(f.registry.writes, []);
});

test('cached model identity remains confined and malformed model tokens deny rather than throw', async () => {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('authenticatedUser', { id: 'model-user' });
    c.set('authContext', { source: 'model-proxy-token' });
    await next();
  });
  app.use('*', requireAuth as any);
  app.all('*', c => c.json({ ok: true }));
  assert.equal((await app.request('https://console.aglit.ai/api/users/me')).status, 403);
  assert.equal((await app.request('https://console.aglit.ai/api/models/v1/models')).status, 200);
  for (const token of ['aglit_model_proxy_v1.x.!!', 'aglit_model_proxy_v1.a.a',
    'aglit_model_proxy_v1..', 'aglit_model_proxy_v1.a.a.extra']) {
    assert.equal(await verifyModelProxyAuthToken(token, signingSecret), null);
  }
});
