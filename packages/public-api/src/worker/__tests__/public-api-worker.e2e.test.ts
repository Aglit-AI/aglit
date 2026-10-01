import { describe, expect, it, jest } from '@jest/globals';
import * as nodeCrypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AuthorizationService } from '../../services/authorization-service';
import app from '../public-api-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

const managedDeviceId = '6ff440cb793a8849';
const managedWorkspaceId = '5c380cb04542b8c3a1d56ae108cd7c7d';

const createSignedManagedDeviceHeaders = (
  requestUrl: string,
  options: { method?: string; body?: string } = {}
): Record<string, string> => {
  const privateKey = fs.readFileSync(
    path.resolve(
      __dirname,
      '../../../../managed-devices/secrets/identities',
      managedDeviceId,
      'app-rsa-key.pem'
    ),
    'utf8'
  );
  const url = new URL(requestUrl);
  const timestamp = new Date().toISOString();
  const nonce = nodeCrypto.randomUUID();
  const method = (options.method ?? 'GET').toUpperCase();
  const body = options.body ?? '';
  const bodySha256 = nodeCrypto.createHash('sha256').update(body).digest('hex');
  const canonical = [
    `method=${method}`,
    `path=${url.pathname}`,
    `timestamp=${timestamp}`,
    `nonce=${nonce}`,
    `deviceId=${managedDeviceId}`,
    `bodySha256=${bodySha256}`,
  ].join('\n');
  const signature = nodeCrypto
    .sign('RSA-SHA256', Buffer.from(canonical, 'utf8'), {
      key: privateKey,
      padding: nodeCrypto.constants.RSA_PKCS1_PADDING,
    })
    .toString('base64url');
  return {
    'x-aglit-device-id': managedDeviceId,
    'x-aglit-request-timestamp': timestamp,
    'x-aglit-request-nonce': nonce,
    'x-aglit-signed-path': url.pathname,
    'x-aglit-body-sha256': bodySha256,
    'x-aglit-signature-version': 'v1',
    'x-aglit-signature-algorithm': 'RSA-SHA256',
    'x-aglit-request-signature': signature,
  };
};

const exportTestPrivateKeyPem = async (): Promise<string> => {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const exported = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
  const base64 = Buffer.from(exported).toString('base64');
  const lines = base64.match(/.{1,64}/g)?.join('\n') ?? base64;
  return `REDACTED PRIVATE KEY`;
};

const decodeBase64Url = (value: string): string => {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  return Buffer.from(padded, 'base64').toString('utf8');
};

const createEnv = () => ({
  USER_REGISTRY: createInMemoryKV(),
  EMAIL_TO_USER_ID: createInMemoryKV(),
  USER_SESSIONS: createInMemoryKV(),
  USER_TUNNELS: createInMemoryKV(),
  PUSH_DEVICES: createInMemoryKV(),
  SCOPED_REMOTE_DEVICES: createInMemoryKV(),
  SUBDOMAIN_REGISTRY: createInMemoryKV(),
  SUBSCRIPTION_REGISTRY: createInMemoryKV(),
  DEMO_REQUESTS: createInMemoryKV(),
  ENVIRONMENT: 'test',
  GOOGLE_CLIENT_ID: 'client',
  GOOGLE_CLIENT_SECRET: 'secret',
  CLOUDFLARE_ACCOUNT_ID: 'account',
  STRIPE_SECRET_KEY: 'sk_test',
  STRIPE_PRO_PRICE_ID: 'price_pro',
  STRIPE_BUSINESS_PRICE_ID: 'price_business',
  STRIPE_ENTERPRISE_PRICE_ID: 'price_enterprise',
  STRIPE_WEBHOOK_SECRET: 'whsec_test',
  DOMAIN_NAME: 'example.aglit.ai',
  SESSION_HMAC_SECRET: 'test-session-hmac-key',
});

describe('Public API worker security and CORS', () => {
  it('authenticates managed-device Realtime orchestration at the parent boundary', async () => {
    const env = createEnv();
    const requestUrl =
      `https://console.aglit.ai/remote-access/api/devices/${managedDeviceId}` +
      `/workspaces/${managedWorkspaceId}/chats/chat-1/remote-desktop/realtime` +
      '/agents/agent-1/orchestration?streamId=display-1';

    const response = await app.request(
      requestUrl,
      { headers: createSignedManagedDeviceHeaders(requestUrl) },
      env
    );

    const responseBody = await response.clone().text();
    if (response.status !== 200) {
      throw new Error(
        `Expected managed-device orchestration success, received ${response.status}: ${responseBody}`
      );
    }
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      deviceId: managedDeviceId,
      workspaceId: managedWorkspaceId,
      sessionId: 'chat-1',
      agentId: 'agent-1',
      sessions: [],
    });
  });

  it('rejects an invalid managed-device Realtime signature before route dispatch', async () => {
    const env = createEnv();
    const requestUrl =
      `https://console.aglit.ai/remote-access/api/devices/${managedDeviceId}` +
      `/workspaces/${managedWorkspaceId}/chats/chat-1/remote-desktop/realtime` +
      '/agents/agent-1/orchestration';
    const headers = createSignedManagedDeviceHeaders(requestUrl);
    headers['x-aglit-request-signature'] = 'invalid';

    const response = await app.request(requestUrl, { headers }, env);

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ error: 'invalid_signature' });
  });

  it('does not ask device-signed agent requests for a human HMAC session cookie', async () => {
    const env = createEnv();
    const requestUrl =
      'https://console.aglit.ai/remote-access/api/agents/aglit-agle-agent/tools/execute';
    const body = JSON.stringify({ method: 'tools/call', params: { name: 'p1_task' } });
    const response = await app.request(
      requestUrl,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...createSignedManagedDeviceHeaders(requestUrl, { method: 'POST', body }),
        },
        body,
      },
      env
    );

    const payload = (await response.json()) as { error?: string; message?: string };
    expect(response.status).not.toBe(200);
    expect(JSON.stringify(payload)).not.toMatch(/session cookie/i);
    expect(payload.error).not.toBe('Unauthorized');
  });

  it('preserves managed-device authentication through the mounted model router', async () => {
    const artifacts = createInMemoryKV();
    const env = {
      ...createEnv(),
      AGLIT_ARTIFACTS: {
        ...artifacts,
        put: jest.fn(async (...args: Parameters<typeof artifacts.put>) => {
          await artifacts.put(...args);
          return { etag: 'stored' };
        }),
      },
    };
    const requestUrl = 'https://console.aglit.ai/api/models/v1/responses';
    const body = JSON.stringify({ model: 'gpt-5', input: 'test' });
    const response = await app.request(
      requestUrl,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...createSignedManagedDeviceHeaders(requestUrl, { method: 'POST', body }),
        },
        body,
      },
      env
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'device_not_allowed' },
    });
  });

  it('routes the production app root through authenticated remote bootstrap', async () => {
    const env = {
      ...createEnv(),
      ENVIRONMENT: 'production',
      ASSETS: {
        fetch: jest.fn(async () => {
          return new Response(
            '<!doctype html><html><head></head><body>workspace-page</body></html>',
            {
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            }
          );
        }),
      },
    };

    const response = await app.request('https://console.aglit.ai/', { method: 'GET' }, env);

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://console.aglit.ai/remote-access');
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  it('canonicalizes trailing-slash employee pages before parent authentication', async () => {
    const env = { ...createEnv(), ENVIRONMENT: 'production' };
    const response = await app.request(
      'https://console.aglit.ai/employees/device-shared/chats/session-1/?from=browser',
      {
        method: 'GET',
        headers: { Accept: 'text/html', 'Sec-Fetch-Dest': 'document' },
      },
      env
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(
      'https://console.aglit.ai/employees/device-shared/chats/session-1?from=browser'
    );
  });

  it('serves the browser OAuth callback shell before a session exists', async () => {
    const assetFetch = jest.fn(
      async (_request: Request) =>
        new Response('<!doctype html><html><body>oauth-callback-shell</body></html>', {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        })
    );
    const env = {
      ...createEnv(),
      ENVIRONMENT: 'production',
      ASSETS: { fetch: assetFetch },
    };

    const response = await app.request(
      'https://console.aglit.ai/oauth/callback?code=google-code&state=oauth-state',
      {
        headers: {
          Accept: 'text/html',
          'Sec-Fetch-Dest': 'document',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toContain('oauth-callback-shell');
    expect(assetFetch).toHaveBeenCalledTimes(1);
    expect(assetFetch.mock.calls[0]?.[0].url).toBe('https://console.aglit.ai/');
  });

  it('keeps non-document OAuth requests behind authentication', async () => {
    const env = {
      ...createEnv(),
      ENVIRONMENT: 'production',
      ASSETS: { fetch: jest.fn(async () => new Response('unexpected asset')) },
    };

    const [callbackApiResponse, oauthApiResponse] = await Promise.all([
      app.request(
        'https://console.aglit.ai/oauth/callback?code=google-code&state=oauth-state',
        { headers: { Accept: 'application/json' } },
        env
      ),
      app.request('https://console.aglit.ai/oauth/google/auth-url', {}, env),
    ]);

    expect(callbackApiResponse.status).toBe(401);
    expect(oauthApiResponse.status).toBe(401);
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  it('rejects the unauthenticated devices root before remote bootstrap', async () => {
    const env = {
      ...createEnv(),
      ENVIRONMENT: 'production',
      ASSETS: {
        fetch: jest.fn(async () => new Response('unexpected raw asset')),
      },
    };

    const response = await app.request('https://console.aglit.ai/devices', { method: 'GET' }, env);

    expect(response.status).toBe(401);
    expect(response.headers.get('location')).toBeNull();
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });
  it.each([
    'https://console.aglit.ai/api/users/create-with-oauth',
    'https://console.aglit.ai/api/users/create-with-oauth/',
  ])('allows the mounted OAuth bootstrap through the parent boundary at %s', async url => {
    const env = createEnv();
    const response = await app.request(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
      env
    );
    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).not.toEqual(expect.objectContaining({ error: 'Unauthorized' }));
  });

  it.each(['', '?deviceId=17c125cde5b5f413'])(
    'validates session-sync credentials before viewer scoping (%s)',
    async query => {
      const response = await app.request(
        `https://console.aglit.ai/remote-access/api/session/sync${query}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Origin: 'https://console.aglit.ai',
          },
          body: new URLSearchParams({
            sessionId: 'missing-session',
            csrfToken: 'submitted-csrf-token',
          }).toString(),
        },
        createEnv()
      );

      expect(response.status).toBe(401);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(await response.json()).toEqual(
        expect.objectContaining({
          error: 'session_invalid',
        })
      );
    }
  );

  it('syncs HMAC-signed login session ids without a session KV record', async () => {
    const env = createEnv();
    const authService = new AuthorizationService(env.USER_SESSIONS as any, {
      sessionSigningKey: env.SESSION_HMAC_SECRET,
    });
    const session = await authService.createSession({
      id: 'user-session-sync',
      email: 'sync@example.com',
    } as any);
    const signedSessionId = authService.toSessionCookieValue(session);
    expect(signedSessionId.startsWith('s1.')).toBe(true);
    expect(await env.USER_SESSIONS.get(`session:${session.sessionId}`, 'text')).toBeNull();

    const response = await app.request(
      'https://console.aglit.ai/remote-access/api/session/sync',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: 'https://console.aglit.ai',
        },
        body: new URLSearchParams({
          sessionId: signedSessionId,
          csrfToken: session.csrfToken,
        }).toString(),
      },
      env
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(response.headers.get('set-cookie') ?? '').toContain('aglit_session_id=s1.');
  });

  it('syncs an opaque login session id when the signed cookie is already present', async () => {
    const env = createEnv();
    const authService = new AuthorizationService(env.USER_SESSIONS as any, {
      sessionSigningKey: env.SESSION_HMAC_SECRET,
    });
    const session = await authService.createSession({
      id: 'user-session-sync-cookie',
      email: 'sync-cookie@example.com',
    } as any);
    const signedSessionId = authService.toSessionCookieValue(session);

    const response = await app.request(
      'https://console.aglit.ai/remote-access/api/session/sync',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://console.aglit.ai',
          Cookie: `aglit_session_id=${signedSessionId}`,
        },
        body: JSON.stringify({
          sessionId: session.sessionId,
          csrfToken: session.csrfToken,
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
  });

  it('returns a transferable HMAC session from /me/session-transfer', async () => {
    const env = createEnv();
    const authService = new AuthorizationService(env.USER_SESSIONS as any, {
      sessionSigningKey: env.SESSION_HMAC_SECRET,
    });
    const session = await authService.createSession({
      id: 'user-session-transfer',
      email: 'transfer@example.com',
    } as any);
    const signedSessionId = authService.toSessionCookieValue(session);

    const response = await app.request(
      'https://console.aglit.ai/me/session-transfer',
      {
        method: 'GET',
        headers: {
          Cookie: `aglit_session_id=${signedSessionId}`,
        },
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { sessionId?: string; csrfToken?: string };
    expect(payload.sessionId?.startsWith('s1.')).toBe(true);
    expect(payload.csrfToken).toBe(session.csrfToken);
    await expect(authService.validateSession(payload.sessionId ?? '')).resolves.toMatchObject({
      userId: 'user-session-transfer',
      email: 'transfer@example.com',
    });
  });

  it.each([
    ['/api/companies/me/roles', 'mounted company route'],
    ['/api/companies/me/roles/', 'mounted company route with trailing slash'],
    ['/api/unknown-auth-boundary-probe', 'unknown API route'],
    ['/api/users/me/devices', 'user-global device route'],
    ['/api/users/me/session-transfer', 'mounted user-global session transfer route'],
    ['/me/session-transfer', 'top-level session transfer route'],
    [
      '/remote-access/api/workspaces/workspace-1/devices/device-1/system/health',
      'device-scoped route',
    ],
    ['/remote-access/user/api/agents', 'user-scoped remote API route'],
    [
      '/remote-access/public/api/unknown-auth-boundary-probe',
      'unknown public-prefix remote API route',
    ],
  ])('denies unauthenticated %s before mounted workers or fallbacks (%s)', async path => {
    const assetFetch = jest.fn(
      async () =>
        new Response('<!doctype html><title>unexpected shell</title>', {
          headers: { 'Content-Type': 'text/html' },
        })
    );
    const notificationFetch = jest.fn(async () => new Response('unexpected capability worker'));
    const subscriptionInitializerAccess = jest.fn(() => 'sk_test');
    const env = {
      ...createEnv(),
      ENVIRONMENT: 'production',
      ASSETS: { fetch: assetFetch },
      NOTIFICATION_CAPABILITIES: { fetch: notificationFetch },
    };
    Object.defineProperty(env, 'STRIPE_SECRET_KEY', {
      configurable: true,
      enumerable: true,
      get: subscriptionInitializerAccess,
    });

    const response = await app.request(path, { method: 'GET' }, env);

    expect(response.status).toBe(401);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual(
      expect.objectContaining({
        error: 'Unauthorized',
      })
    );
    expect(subscriptionInitializerAccess).not.toHaveBeenCalled();
    expect(notificationFetch).not.toHaveBeenCalled();
    expect(assetFetch).not.toHaveBeenCalled();
  });

  it('keeps unknown authenticated API fallthrough metadata-free and outside ASSETS', async () => {
    const env = {
      ...createEnv(),
      ENVIRONMENT: 'production',
      ASSETS: {
        fetch: jest.fn(
          async () =>
            new Response('<!doctype html><title>unexpected shell</title>', {
              headers: { 'Content-Type': 'text/html' },
            })
        ),
      },
    };
    const authService = new AuthorizationService(env.USER_SESSIONS as any, {
      sessionSigningKey: env.SESSION_HMAC_SECRET,
    });
    const session = await authService.createSession({
      id: 'user-boundary-test',
      email: 'boundary@example.com',
    } as any);
    await env.USER_REGISTRY.put(
      'user:user-boundary-test',
      JSON.stringify({
        id: 'user-boundary-test',
        email: 'boundary@example.com',
        firstName: 'Boundary',
        lastName: 'Test',
      })
    );

    const response = await app.request(
      '/api/unknown-authenticated-boundary-probe',
      {
        method: 'GET',
        headers: { Cookie: `aglit_session_id=${authService.toSessionCookieValue(session)}` },
      },
      env
    );

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ error: 'Not Found' });
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  it('adds security headers on health responses', async () => {
    const response = await app.request('/health', { method: 'GET' }, createEnv());

    expect(response.status).toBe(200);
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Strict-Transport-Security')).toBe(
      'max-age=31536000; includeSubDomains; preload'
    );
  });

  it('returns CORS headers for allowed preflight origins', async () => {
    const origin = 'http://localhost:5173';
    const response = await app.request(
      '/health',
      {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'GET',
        },
      },
      createEnv()
    );

    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(response.headers.get('Access-Control-Allow-Methods')).toContain('GET');
    expect(response.headers.get('Access-Control-Allow-Credentials')).toBe('true');
  });

  it('omits CORS headers for disallowed origins', async () => {
    const response = await app.request(
      '/health',
      {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://evil.example.com',
          'Access-Control-Request-Method': 'GET',
        },
      },
      createEnv()
    );

    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('denies unauthenticated unknown routes with security headers', async () => {
    const response = await app.request('/missing', { method: 'GET' }, createEnv());

    expect(response.status).toBe(401);
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'self'");
  });

  it('stores demo requests by normalized email', async () => {
    const env = createEnv();
    const response = await app.request(
      '/api/demo-requests',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: ' Demo.User@Example.COM ',
          requestType: 'whitelist',
          maxAnnualCommitUsd: 25000,
          computerCount: 50,
        }),
      },
      env
    );

    expect(response.status).toBe(201);
    const payload = (await response.json()) as {
      ok: boolean;
      email: string;
      requestedAt: string;
      requestType: string;
    };
    expect(payload.ok).toBe(true);
    expect(payload.email).toBe('demo.user@example.com');
    expect(payload.requestedAt).toBeTruthy();
    expect(payload.requestType).toBe('whitelist');

    const record = (await env.DEMO_REQUESTS.get(
      'demo-request:whitelist:demo.user@example.com',
      'json'
    )) as {
      email: string;
      requestType: string;
      requestCount: number;
      firstRequestedAt: string;
      lastRequestedAt: string;
      maxAnnualCommitUsd?: number;
      computerCount?: number;
    } | null;
    expect(record?.email).toBe('demo.user@example.com');
    expect(record?.requestType).toBe('whitelist');
    expect(record?.requestCount).toBe(1);
    expect(record?.firstRequestedAt).toBeTruthy();
    expect(record?.lastRequestedAt).toBeTruthy();
    expect(record?.maxAnnualCommitUsd).toBe(25000);
    expect(record?.computerCount).toBe(50);
  });

  it('accepts a summary-only hire inquiry without inventing budget or frequency', async () => {
    const env = createEnv();
    const response = await app.request(
      '/api/demo-requests',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'buyer@example.com',
          requestType: 'hire_employee',
          workflowDescription: 'Try reconciling my monthly expenses with the demo team.',
        }),
      },
      env
    );

    expect(response.status).toBe(201);
    const record = (await env.DEMO_REQUESTS.get(
      'demo-request:hire_employee:buyer@example.com',
      'json'
    )) as Record<string, unknown> | null;
    expect(record).toMatchObject({
      email: 'buyer@example.com',
      requestType: 'hire_employee',
      workflowDescription: 'Try reconciling my monthly expenses with the demo team.',
    });
    expect(record).not.toHaveProperty('maxAnnualCommitUsd');
    expect(record).not.toHaveProperty('workflowFrequency');
  });

  it('sends hire employee request notifications through Gmail when configured', async () => {
    const privateKey = await exportTestPrivateKeyPem();
    const env = {
      ...createEnv(),
      GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_CLIENT_EMAIL: 'allen@aglit.ai',
      GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_PRIVATE_KEY: privateKey,
      GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL: 'no-reply@aglit.ai',
    };
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'token' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
        return new Response(JSON.stringify({ id: 'message-1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    });

    try {
      const response = await app.request(
        '/api/demo-requests',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: 'buyer@example.com',
            requestType: 'hire_employee',
            maxAnnualCommitUsd: 75000,
            workflowDescription: 'Run weekly customer reporting.',
            workflowFrequency: 'Weekly',
          }),
        },
        env
      );

      expect(response.status).toBe(201);
      const gmailCall = fetchSpy.mock.calls.find(([input]) => {
        const url =
          typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
        return url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
      });
      expect(gmailCall).toBeTruthy();
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            authorization: 'Bearer token',
          }),
        })
      );
      const gmailInit = gmailCall?.[1] as RequestInit | undefined;
      const gmailBody = JSON.parse(String(gmailInit?.body ?? '{}')) as { raw?: string };
      const decodedMessage = decodeBase64Url(gmailBody.raw ?? '');
      expect(decodedMessage).toContain('To: allen@aglit.ai');
      expect(decodedMessage).toContain('Subject: Aglit Hire employee request: buyer@example.com');
      expect(decodedMessage).toContain('Annual budget: $75,000');
      expect(decodedMessage).toContain('Workflow frequency: Weekly');
      expect(decodedMessage).toContain('Workflows: Run weekly customer reporting.');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('persists demo requests even when notification email delivery fails', async () => {
    const privateKey = await exportTestPrivateKeyPem();
    const env = {
      ...createEnv(),
      GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_CLIENT_EMAIL: 'allen@aglit.ai',
      GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_PRIVATE_KEY: privateKey,
      GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL: 'no-reply@aglit.ai',
    };
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'token' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
        return new Response(JSON.stringify({ error: 'temporary failure' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    });
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const response = await app.request(
        '/api/demo-requests',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: 'persisted@example.com',
            requestType: 'whitelist',
          }),
        },
        env
      );

      expect(response.status).toBe(201);
      const record = (await env.DEMO_REQUESTS.get(
        'demo-request:whitelist:persisted@example.com',
        'json'
      )) as { email?: string } | null;
      expect(record?.email).toBe('persisted@example.com');
    } finally {
      errorSpy.mockRestore();
      fetchSpy.mockRestore();
    }
  });

  it('rejects invalid demo request emails', async () => {
    const response = await app.request(
      '/api/demo-requests',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'not-an-email' }),
      },
      createEnv()
    );

    expect(response.status).toBe(400);
    const payload = (await response.json()) as { message: string };
    expect(payload.message).toContain('valid email');
  });

  it('rejects invalid demo request qualifiers', async () => {
    const response = await app.request(
      '/api/demo-requests',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'demo.user@example.com',
          maxAnnualCommitUsd: 0,
          computerCount: 'abc',
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(400);
    const payload = (await response.json()) as { message: string };
    expect(payload.message).toContain('maxAnnualCommitUsd');
  });

  it('does not expose a public email send route', async () => {
    const response = await app.request('/api/emails/send', { method: 'POST' }, createEnv());
    expect(response.status).toBe(401);
  });

  it('does not expose an internal email send route', async () => {
    const response = await app.request('/api/internal/email/send', { method: 'POST' }, createEnv());
    expect(response.status).toBe(401);
  });
});
