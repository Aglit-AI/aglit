import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicApiClient } from '../../packages/public-api-client/src/index';
import { musicApiInput } from '../../packages/desktop-app/api/src/services/tool/first-party-providers/music/music-api-input';
import { parseMusicInput } from '../../packages/public-api/src/worker/music-input';

test('tool execution envelope becomes a valid generated HTTP request', async () => {
  const body = musicApiInput({ action: 'capabilities', x_aglit_ai_tool_reason: 'Check worker', __userInitiated: true });
  const client = createPublicApiClient({ baseUrl: 'https://console.aglit.ai/api', fetch: async (_url, init) => {
    const wire = JSON.parse(String(init?.body));
    assert.deepEqual(wire, { action: 'capabilities' });
    assert.ok(parseMusicInput(wire, false));
    return Response.json({ actions: [] });
  }});
  await client.invoke('/users/me/music', body as any);
});

test('generated client retains union branch fields for music jobs and compute claims', async () => {
  for (const worker of [false, true]) {
    const body = worker ? { action: 'claim' } : { action: 'replace_lyrics', asset_id: 'input', idempotency_key: 'test', original_text: 'Charlie Kirk', replacement_text: 'Brian Laws', start_seconds: 1.75, end_seconds: 4.35, seed: 123 };
    const client = createPublicApiClient({ baseUrl: 'https://console.aglit.ai/api', fetch: async (_url, init) => {
      const wire = JSON.parse(String(init?.body));
      assert.deepEqual(wire, body);
      assert.ok(parseMusicInput(wire, worker));
      return Response.json({});
    }});
    await client.invoke(worker ? '/users/me/music/worker' : '/users/me/music', body as any);
  }
});

test('existing OAuth union request retains its declared branch fields without a network call', async () => {
  const body = { provider: 'google', authorizationCode: 'test-code', redirectUri: 'https://example.test/callback' };
  const client = createPublicApiClient({ baseUrl: 'https://console.aglit.ai/api', fetch: async (_url, init) => {
    assert.deepEqual(JSON.parse(String(init?.body)), body);
    return Response.json({});
  }});
  await client.invoke('/users/create-with-oauth', body as any);
});
