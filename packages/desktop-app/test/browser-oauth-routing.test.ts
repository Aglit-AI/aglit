// Run from the repository root with node --import tsx --test packages/desktop-app/test/browser-oauth-routing.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createDesktopOAuthState, desktopOAuthCallbackTarget } from '../../host-setup-shared/src/contracts/desktop-oauth-callback.cjs';
import { getLocalRequestRefusal, shouldServeRendererDocument } from '../api/src/middleware/local-api-guard';

const navigation = {
  method: 'GET',
  headers: {
    host: 'localhost:59517',
    accept: 'text/html,application/xhtml+xml',
    'sec-fetch-dest': 'document',
    'sec-fetch-mode': 'navigate',
    'sec-fetch-site': 'cross-site',
  },
};

for (const provider of ['google', 'facebook'] as const) {
  test(`${provider} returns to the local handler even on clients that render /oauth as HTML`, () => {
    const state = createDesktopOAuthState(provider, '59517', 'a'.repeat(43));
    for (const result of ['code=example', 'error=access_denied']) {
      const callback = new URL('https://aglit.ai/oauth/callback?' + result);
      callback.searchParams.set('state', state);
      const target = desktopOAuthCallbackTarget(callback.href);
      assert.ok(target);
      const local = new URL(target);
      assert.equal(local.origin, 'http://localhost:59517');
      assert.equal(local.pathname, `/api/${provider}/callback`);
      assert.equal(local.searchParams.get('state'), state);
      const [name, value] = result.split('=');
      assert.equal(local.searchParams.get(name), value);
      assert.equal(getLocalRequestRefusal(navigation, local.pathname), null);
      assert.equal(shouldServeRendererDocument(navigation, local.pathname), false);
    }
  });
}

test('existing browser callbacks reach OAuth even with document headers', () => {
  for (const path of ['/oauth/google/callback', '/oauth/facebook/callback', '/oauth/microsoft/callback',
    '/oauth/x/callback', '/user/oauth/example/callback']) {
    assert.equal(getLocalRequestRefusal(navigation, path), null, path);
    assert.equal(shouldServeRendererDocument(navigation, path), false, path);
  }
  assert.equal(getLocalRequestRefusal(navigation, '/oauth/google/other'), 'cross_site_request');
});

test('a chat reload renders HTML while a chat API request stays with the API', () => {
  const headers = { ...navigation.headers, 'sec-fetch-site': 'same-origin' };
  assert.equal(shouldServeRendererDocument({ method: 'GET', headers }, '/chats'), true);
  assert.equal(shouldServeRendererDocument({
    method: 'GET', headers: { ...headers, 'sec-fetch-dest': 'empty' },
  }, '/chats'), false);
});
