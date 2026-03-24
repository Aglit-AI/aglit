import { describe, expect, it } from '@jest/globals';
import type { SubdomainRegistration } from '@aglit-ai/types';
import app from '../subdomain-management-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

const createEnv = () => ({
  SUBDOMAIN_REGISTRY: createInMemoryKV(),
  WORKSPACE_SUBDOMAIN_REGISTRY: createInMemoryKV(),
  USER_REGISTRY: createInMemoryKV(),
  EMAIL_TO_USER_ID: createInMemoryKV(),
  USER_SESSIONS: createInMemoryKV(),
  ENVIRONMENT: 'test',
  CLOUDFLARE_ACCOUNT_ID: 'account',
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

  it('exposes register-workspace as a separate route surface', async () => {
    const response = await app.request(
      '/register-workspace',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
      createEnv()
    );

    expect(response.status).toBe(401);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('Unauthorized');
  });

  it('exposes unregister-workspace as a separate route surface', async () => {
    const response = await app.request(
      '/unregister-workspace/aglref_test_workspace',
      {
        method: 'DELETE',
      },
      createEnv()
    );

    expect(response.status).toBe(401);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('Unauthorized');
  });
});
