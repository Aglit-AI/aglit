const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { transformSync } = require('esbuild');

const { code } = transformSync(readFileSync(join(__dirname, 'browserAccountServer.ts'), 'utf8'), {
  loader: 'ts', format: 'cjs', define: { 'import.meta.env.DEV': 'false' },
});
const { code: publicAccountOriginCode } = transformSync(readFileSync(join(__dirname, 'publicAccountOrigin.ts'), 'utf8'), {
  loader: 'ts', format: 'cjs', define: { 'import.meta.env.DEV': 'false' },
});

function hostedAccountOrigin(page, fallback, { selected = null, native = false } = {}) {
  const module = { exports: {} };
  runInNewContext(publicAccountOriginCode, {
    module,
    window: { location: { origin: page }, __AGLIT_BROWSER_NATIVE_SCOPE__: native },
    require: () => ({ browserAccountServerOrigin: () => selected }),
  });
  return module.exports.resolvePublicAccountOrigin(fallback);
}

function freshTab(page, selected, cookieHost = page) {
  const module = { exports: {} };
  const requests = [];
  const storage = new Map();
  const session = {
    sessionId: 'test-session', csrfToken: 'test-csrf',
    expiresAt: new Date(Date.now() + 60_000).toISOString(), user: { email: 'owner@example.test' },
  };
  runInNewContext(code, {
    module, URL, AbortSignal, window: { location: { origin: page } },
    require: specifier => specifier === './standaloneServer'
      ? { isStandaloneServer: () => false }
      : { accountServerOrigin: origin => origin, createAccountServerController: adapter => adapter },
    localStorage: { getItem: () => JSON.stringify({ origin: selected, revision: 'test' }) },
    sessionStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    fetch: async (url, options) => {
      requests.push(url.href);
      const ok = url.origin === cookieHost && options.credentials === 'include' && options.redirect === 'error';
      return { ok, status: ok ? 200 : 401, json: async () => session };
    },
  });
  return { account: module.exports, requests };
}

for (const environment of ['dev', 'staging']) {
  test(`fresh ${environment} Console tab restores the account with its Console-host cookie`, async () => {
    const selected = `https://${environment}.aglit.ai`;
    const page = `https://console.${environment}.aglit.ai`;
    const { account, requests } = freshTab(page, selected);
    assert.equal(account.browserAccountServerController().allowBrowserSession(selected), true);
    assert.equal(await account.restoreCurrentBrowserAccountServerSession(), 'owner@example.test');
    assert.deepEqual(requests, [`${page}/auth/native/browser-session`]);
    assert.equal(account.browserAccountServerOrigin(), selected);
    assert.equal(account.browserAccountServerHeaders(selected)['x-aglit-public-chat-session'], 'test-session');
  });
}

test('an unrelated or different-environment origin cannot restore the selected session', async () => {
  for (const page of ['https://console.staging.aglit.ai', 'https://other.example.test']) {
    const { account, requests } = freshTab(page, 'https://dev.aglit.ai');
    assert.equal(account.browserAccountServerController().allowBrowserSession('https://dev.aglit.ai'), false);
    assert.equal(await account.restoreCurrentBrowserAccountServerSession(), null);
    assert.deepEqual(requests, []);
  }
});

test('a Console tab whose own cookie is gone restores the account from the account host', async () => {
  const selected = 'https://staging.aglit.ai';
  const page = 'https://console.staging.aglit.ai';
  const { account, requests } = freshTab(page, selected, selected);
  assert.equal(await account.restoreCurrentBrowserAccountServerSession(), 'owner@example.test');
  assert.deepEqual(requests, [`${page}/auth/native/browser-session`, `${selected}/auth/native/browser-session`]);
  assert.equal(account.browserAccountServerHeaders(selected)['x-aglit-public-chat-session'], 'test-session');
});

test('a signed-out account stays signed out after both hosts refuse', async () => {
  const selected = 'https://staging.aglit.ai';
  const page = 'https://console.staging.aglit.ai';
  const { account, requests } = freshTab(page, selected, 'https://nowhere.example.test');
  assert.equal(await account.restoreCurrentBrowserAccountServerSession(), null);
  assert.equal(requests.length, 2);
});

test('a fresh hosted Console tab checks the account on the cookie host without a saved selection', () => {
  for (const environment of ['dev', 'staging']) {
    const page = `https://console.${environment}.aglit.ai`;
    const fallback = `https://${environment}.aglit.ai`;
    assert.equal(hostedAccountOrigin(page, fallback), page);
    assert.equal(hostedAccountOrigin(fallback, fallback), fallback);
    assert.equal(hostedAccountOrigin(page, fallback, { native: true }), fallback);
    assert.equal(hostedAccountOrigin(page, fallback, { selected: 'https://account.example.test' }), 'https://account.example.test');
  }
  assert.equal(hostedAccountOrigin('https://console.staging.aglit.ai', 'https://dev.aglit.ai'), 'https://dev.aglit.ai');
  assert.equal(hostedAccountOrigin('https://other.example.test', 'https://dev.aglit.ai'), 'https://dev.aglit.ai');
});
