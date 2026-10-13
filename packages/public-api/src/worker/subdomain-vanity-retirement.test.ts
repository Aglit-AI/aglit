import assert from 'node:assert/strict';
import test from 'node:test';
import app from './subdomain-proxy-worker';
import generatedWorkspaces from './generated-enterprise-workspaces.json';

function fixture(records: Record<string, unknown> = {}, environment = 'production') {
  const calls = { publicApi: 0, writes: 0 };
  return {
    calls,
    env: {
      ENVIRONMENT: environment,
      CLOUDFLARE_ACCOUNT_ID: 'synthetic-account',
      SUBDOMAIN_REGISTRY: {
        async get(key: string) { return records[key] ?? null; },
        async put() { calls.writes++; throw new Error('Unexpected registry mutation'); },
        async delete() { calls.writes++; throw new Error('Unexpected registry mutation'); },
      },
      PUBLIC_API: { async fetch() { calls.publicApi++; throw new Error('Retired vanity dispatch'); } },
    } as any,
  };
}

test('persisted workspace vanity records never dispatch to API, device or dev transports', async t => {
  let networkCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    networkCalls++;
    return new Response('unexpected transport');
  });
  for (const environment of ['production', 'development']) {
    for (const name of ['retired-workspace', 'retired-workspace-api']) {
      for (const status of ['active', 'revoked']) {
        const f = fixture({
          [name]: { subdomainHash: name, routeKind: 'workspace-vanity', status,
            workspaceId: 'private-workspace-marker', companyId: 'private-company-marker',
            mcpServerInfo: { tunnelUrl: 'https://retired-tunnel.example.test', tunnelStatus: 'active' } },
        }, environment);
        for (const [method, path] of [
          ['GET', '/'], ['GET', '/health'], ['GET', '/remote-access/api/auth'],
          ['GET', '/assets/app.js'], ['POST', '/remote-access/api/agents/test/tools/execute'],
          ['OPTIONS', '/remote-access/api/auth'],
        ]) {
          const response = await app.request(`https://${name}.aglit.ai${path}`, { method }, f.env);
          assert.equal(response.status, 404, `${environment} ${name} ${method} ${path}`);
          assert.equal(response.headers.get('cache-control'), 'no-store');
          assert.deepEqual(await response.json(), { error: 'Not Found' });
        }
        assert.equal(f.calls.publicApi, 0);
        assert.equal(f.calls.writes, 0);
      }
    }
  }
  assert.equal(networkCalls, 0);
});

test('generated workspace vanity names no longer create implicit forwarding routes', async t => {
  let networkCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    networkCalls++;
    return new Response('unexpected transport');
  });
  const name = generatedWorkspaces.workspaces.flatMap(workspace => workspace.vanitySubdomains)[0];
  assert.ok(name, 'fixture requires one previously generated workspace vanity name');
  const f = fixture();
  const response = await app.request(`https://${name}.aglit.ai/`, {}, f.env);
  assert.equal(response.status, 404);
  assert.equal(f.calls.publicApi, 0);
  assert.equal(f.calls.writes, 0);
  assert.equal(networkCalls, 0);
});

test('production retired URL cannot escape through forged host hints', async t => {
  let networkCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    networkCalls++;
    return new Response('unexpected transport');
  });
  const f = fixture({ 'retired-workspace': { routeKind: 'workspace-vanity', status: 'active',
    workspaceId: 'private-workspace-marker',
    mcpServerInfo: { tunnelUrl: 'https://retired-tunnel.example.test' } } });
  f.env.MODELS_PROXY_TUNNEL_URL = 'https://models-tunnel.example.test';
  for (const header of ['x-aglit-proxy-target-host', 'x-forwarded-host', 'host']) {
    for (const hint of ['models.aglit.ai', 'synthetic-device-api.aglit.ai', 'console.aglit.ai', 'www.aglit.ai']) {
      for (const path of ['/remote-access/api/auth', '/health']) {
        const response = await app.request(`https://retired-workspace.aglit.ai${path}`,
          { headers: { [header]: hint } }, f.env);
        assert.equal(response.status, 404, `${header}: ${hint} at ${path}`);
        assert.deepEqual(await response.json(), { error: 'Not Found' });
      }
    }
  }
  assert.equal(networkCalls, 0);
  assert.equal(f.calls.publicApi, 0);
  assert.equal(f.calls.writes, 0);
});

test('explicit development proxy retains supported host hints', async t => {
  const targets: Request[] = [];
  t.mock.method(globalThis, 'fetch', async (input: Request) => {
    targets.push(input);
    return new Response('synthetic model response');
  });
  const f = fixture({}, 'development');
  f.env.MODELS_PROXY_TUNNEL_URL = 'https://models-tunnel.example.test';
  for (const header of ['x-aglit-proxy-target-host', 'x-forwarded-host']) {
    const response = await app.request('http://127.0.0.1:12345/v1/models',
      { headers: { [header]: 'models.aglit.ai' } }, f.env);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'synthetic model response');
  }
  assert.equal(targets.length, 2);
  assert.ok(targets.every(request => request.url === 'https://models-tunnel.example.test/v1/models'));
  assert.equal(f.calls.publicApi, 0);
});

test('registered device tunnel preserves target path, query and response', async t => {
  const targets: Array<{ url: string; headers: Headers }> = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    targets.push({ url: String(input), headers: new Headers(init?.headers) });
    return new Response('synthetic device response', { headers: { 'content-type': 'text/plain' } });
  });
  const name = 'synthetic-device-tunnel';
  const f = fixture({ [name]: { subdomainHash: name, routeKind: 'tunnel', status: 'active',
    mcpServerInfo: { tunnelUrl: 'https://device-tunnel.example.test', tunnelStatus: 'active' } } });
  const response = await app.request(`https://${name}.aglit.ai/remote-access/api/auth?probe=synthetic`, {}, f.env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'synthetic device response');
  assert.equal(targets.length, 1);
  assert.equal(targets[0].url, 'https://device-tunnel.example.test/remote-access/api/auth?probe=synthetic');
  assert.equal(targets[0].headers.get('x-forwarded-host'), `${name}.aglit.ai`);
  assert.equal(targets[0].headers.has('x-aglit-vanity-subdomain'), false);
  assert.equal(targets[0].headers.has('x-aglit-resolved-workspace-id'), false);
  assert.equal(f.calls.publicApi, 0);
  assert.equal(f.calls.writes, 0);
});

test('managed device API host retains its direct tunnel transport', async t => {
  const targets: Request[] = [];
  t.mock.method(globalThis, 'fetch', async (input: Request) => {
    targets.push(input);
    return new Response('synthetic managed response', { headers: { 'content-type': 'text/plain' } });
  });
  const f = fixture();
  const response = await app.request('https://synthetic-device-api.aglit.ai/remote-access/api/auth?probe=synthetic', {}, f.env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'synthetic managed response');
  assert.equal(targets.length, 1);
  assert.equal(targets[0].url, 'https://synthetic-device-api.aglit.ai/remote-access/api/auth?probe=synthetic');
  assert.equal(targets[0].headers.get('x-forwarded-host'), 'synthetic-device-api.aglit.ai');
  assert.equal(targets[0].headers.has('x-aglit-vanity-subdomain'), false);
  assert.equal(f.calls.publicApi, 0);
  assert.equal(f.calls.writes, 0);
});
