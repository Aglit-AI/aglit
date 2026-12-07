const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { transformSync } = require('esbuild');

const { code } = transformSync(readFileSync(join(__dirname, 'browserAccountServer.ts'), 'utf8'), {
  loader: 'ts', format: 'cjs', define: { 'import.meta.env.DEV': 'false' },
});

function freshTab(page, selected) {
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
      : { accountServerOrigin: origin => origin },
    localStorage: { getItem: () => JSON.stringify({ origin: selected, revision: 'test' }) },
    sessionStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    fetch: async (url, options) => {
      requests.push(url.href);
      const ok = url.origin === page && options.credentials === 'include' && options.redirect === 'error';
      return { ok, json: async () => session };
    },
  });
  return { account: module.exports, requests };
}

for (const environment of ['dev', 'staging']) {
  test(`fresh ${environment} Console tab restores the account with its Console-host cookie`, async () => {
    const selected = `https://${environment}.aglit.ai`;
    const page = `https://console.${environment}.aglit.ai`;
    const { account, requests } = freshTab(page, selected);
    assert.equal(await account.restoreCurrentBrowserAccountServerSession(), 'owner@example.test');
    assert.deepEqual(requests, [`${page}/auth/native/browser-session`]);
    assert.equal(account.browserAccountServerOrigin(), selected);
    assert.equal(account.browserAccountServerHeaders(selected)['x-aglit-public-chat-session'], 'test-session');
  });
}

test('an unrelated or different-environment origin cannot restore the selected session', async () => {
  for (const page of ['https://console.staging.aglit.ai', 'https://other.example.test']) {
    const { account, requests } = freshTab(page, 'https://dev.aglit.ai');
    assert.equal(await account.restoreCurrentBrowserAccountServerSession(), null);
    assert.deepEqual(requests, []);
  }
});
