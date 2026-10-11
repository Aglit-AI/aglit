import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import { invitationPublicSurfaces } from './invitation-public-surfaces';

test('only exact invitation documents and OS association assets bypass service auth', async () => {
  const app = new Hono();
  app.route('/', invitationPublicSurfaces);
  app.use('*', c => c.json({ error: 'Unauthorized' }, 401));
  const reads: string[] = [];
  const env = { ASSETS: { fetch: (request: Request) => {
    const path = new URL(request.url).pathname;
    reads.push(path);
    return new Response(path === '/' ? '<html>Invitation shell</html>' : '{}', {
      headers: { 'content-type': path === '/' ? 'text/html' : 'application/json' },
    });
  } } };
  for (const path of ['/.well-known/apple-app-site-association', '/.well-known/assetlinks.json', '/invitations/demo-team']) {
    for (const method of ['GET', 'HEAD']) assert.equal((await app.request('https://console.aglit.ai'+path, { method }, env)).status, 200);
    assert.equal((await app.request('https://console.aglit.ai'+path, { method: 'POST' }, env)).status, 401);
  }
  for (const path of ['/.well-known/private', '/invitations/demo-team/extra', '/api/companies/teams/demo-team/accept'])
    assert.equal((await app.request('https://console.aglit.ai'+path, {}, env)).status, 401);
  assert.ok(reads.includes('/'));
});
test('missing association assets fail with a metadata-free 404 instead of SPA fallback', async () => {
  const result = await invitationPublicSurfaces.request('https://console.aglit.ai/.well-known/apple-app-site-association', {}, {
    ASSETS: { fetch: () => new Response('<html>SPA</html>', { headers: { 'content-type': 'text/html' } }) },
  });
  assert.equal(result.status, 404);
  assert.deepEqual(await result.json(), { error: 'Not Found' });
});
