import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createPublicApiClient } from './index';

test('invitation acceptance sends a bodyless POST for its authenticated recipient', async () => {
  const client = createPublicApiClient({
    baseUrl: 'https://console.aglit.ai',
    fetch: async (url, init) => {
      assert.equal(String(url), 'https://console.aglit.ai/api/companies/teams/demo-team/accept');
      assert.equal(init?.method, 'POST');
      assert.equal(init?.body, undefined);
      assert.equal(new Headers(init?.headers).has('Content-Type'), false);
      return Response.json({ teamId: 'demo-team', status: 'accepted' });
    },
  });
  const result = await client.invoke('/companies/teams/:teamId/accept', { teamId: 'demo-team' });
  assert.equal(result.status, 'accepted');
});

test('team access mutations preserve JSON fields and omit the path parameter', async () => {
  const client = createPublicApiClient({
    baseUrl: 'https://console.aglit.ai',
    fetch: async (_url, init) => {
      assert.equal(init?.method, 'POST');
      assert.deepEqual(JSON.parse(String(init?.body)), {
        action: 'invite', value: 'recipient@example.com',
      });
      assert.equal(new Headers(init?.headers).get('Content-Type'), 'application/json');
      return Response.json({});
    },
  });
  await client.invoke('/companies/teams/:teamId/access', {
    teamId: 'demo-team', action: 'invite', value: 'recipient@example.com',
  });
});
