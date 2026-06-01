import { afterEach, describe, expect, it, jest } from '@jest/globals';
import crypto from 'node:crypto';
import type { SubdomainRegistration } from '@aglit-ai/types';
import app from '../subdomain-management-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

const createEnv = () => ({
  SUBDOMAIN_REGISTRY: createInMemoryKV(),
  ENVIRONMENT: 'test',
  CLOUDFLARE_ACCOUNT_ID: 'account',
  CLOUDFLARE_ZONE_ID: 'zone',
  CLOUDFLARE_TUNNEL_MANAGEMENT_API_TOKEN: 'management-token',
  DOMAIN_NAME: 'aglit.ai',
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('Subdomain management worker', () => {
  it('rejects requests outside aglit.ai domains', async () => {
    const response = await app.request('https://example.com/', { method: 'GET' }, createEnv());

    expect(response.status).toBe(400);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('Invalid domain');
  });

  it('serves an access page for active subdomains', async () => {
    const env = createEnv();
    const registration: SubdomainRegistration = {
      subdomainHash: 'agent123',
      publicKey: '-----BEGIN PUBLIC KEY-----\nKEY\n-----END PUBLIC KEY-----',
      publicKeyFingerprint: 'fingerprint',
      allowedAgents: [],
      registeredAt: new Date().toISOString(),
      lastVerified: new Date().toISOString(),
      accessCount: 0,
      status: 'active',
      verificationMethod: 'rsa-sha256',
      mcpServerInfo: {
        localPort: 8081,
        tunnelUrl: 'https://example.trycloudflare.com',
        tunnelStartedAt: new Date().toISOString(),
        lastHeartbeat: new Date().toISOString(),
        tunnelStatus: 'active',
      },
    };

    await env.SUBDOMAIN_REGISTRY.put('agent123', JSON.stringify(registration));

    const response = await app.request('https://agent123.aglit.ai/', { method: 'GET' }, env);

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('text/html');
    const html = await response.text();
    expect(html).toContain('Agent Access Portal');
    expect(html).toContain('agent123.aglit.ai');
  });

  it('returns a 400 when registration payload is missing required fields', async () => {
    const response = await app.request(
      '/register-chat',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
      createEnv()
    );

    expect(response.status).toBe(400);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBeDefined();
  });

  it('returns a scoped connector token for a signed device tunnel request', async () => {
    const env = createEnv();
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const deviceId = 'dev123';
    const timestamp = Date.now();
    const signature = crypto
      .sign(
        'RSA-SHA256',
        Buffer.from(publicKey.replace(/\r\n/g, '\n').trim() + timestamp.toString(), 'utf8'),
        {
          key: privateKey,
          padding: crypto.constants.RSA_PKCS1_PADDING,
        }
      )
      .toString('hex');
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, result: [] }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ success: true, result: { id: 'tunnel-id', name: 'dev123-api' } }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, result: { id: 'config-id' } }), {
          status: 200,
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, result: [] }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            result: {
              id: 'record-id',
              name: 'dev123-api.aglit.ai',
              content: 'tunnel-id.cfargotunnel.com',
              proxied: true,
            },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, result: 'connector-token' }), { status: 200 })
      );

    const response = await app.request(
      '/register-device',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          publicKey,
          fingerprint: 'fingerprint',
          allowedAgents: [],
          signature,
          timestamp,
          deviceTunnel: {
            deviceId,
            localPort: 49118,
            runtimeMode: 'production',
            isPackaged: true,
            managedDevice: true,
            runtimeInstanceId: 'runtime-test-1',
            appVersion: '5.0.81',
          },
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      success: boolean;
      hostname: string;
      tunnelName: string;
      connectorToken?: string;
    };
    expect(payload).toMatchObject({
      success: true,
      hostname: 'dev123-api.aglit.ai',
      tunnelName: 'dev123-api',
      connectorToken: 'connector-token',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.cloudflare.com/client/v4/accounts/account/cfd_tunnel/tunnel-id/configurations',
      expect.objectContaining({
        method: 'PUT',
        body: expect.stringContaining('"service":"http://localhost:49118"'),
      })
    );
    const binding = await env.SUBDOMAIN_REGISTRY.get('device-tunnel-binding:dev123', 'json');
    expect(binding).toMatchObject({
      deviceId: 'dev123',
      publicKeyFingerprint: 'fingerprint',
      runtimeMode: 'production',
      isPackaged: true,
      managedDevice: true,
      runtimeInstanceId: 'runtime-test-1',
      appVersion: '5.0.81',
    });
  });

  it('allows small future clock skew for signed device tunnel requests', async () => {
    const env = createEnv();
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const deviceId = 'skewed-dev123';
    const timestamp = Date.now() + 2_000;
    const signature = crypto
      .sign(
        'RSA-SHA256',
        Buffer.from(publicKey.replace(/\r\n/g, '\n').trim() + timestamp.toString(), 'utf8'),
        {
          key: privateKey,
          padding: crypto.constants.RSA_PKCS1_PADDING,
        }
      )
      .toString('hex');
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, result: [] }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ success: true, result: { id: 'tunnel-id', name: 'skewed-dev123-api' } }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, result: { id: 'config-id' } }), {
          status: 200,
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, result: [] }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            result: {
              id: 'record-id',
              name: 'skewed-dev123-api.aglit.ai',
              content: 'tunnel-id.cfargotunnel.com',
              proxied: true,
            },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, result: 'connector-token' }), { status: 200 })
      );

    const response = await app.request(
      '/register-device',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          publicKey,
          fingerprint: 'fingerprint',
          allowedAgents: [],
          signature,
          timestamp,
          deviceTunnel: {
            deviceId,
            localPort: 49118,
          },
        }),
      },
      env
    );

    expect(response.status).toBe(200);
  });
});
