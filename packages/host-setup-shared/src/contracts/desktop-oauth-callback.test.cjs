const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs');
const fixture = {exports:{}};
vm.runInNewContext(require('esbuild').transformSync(fs.readFileSync(require('node:path').join(__dirname,'desktop-oauth-callback.ts'),'utf8'),{loader:'ts',format:'cjs'}).code,{module:fixture,exports:fixture.exports,URL});
const { createDesktopOAuthState, desktopOAuthCallbackTarget } = fixture.exports;
const nonce = 'a'.repeat(43);
const callback = state => 'https://console.aglit.ai/oauth/callback?code=fixture&state=' + encodeURIComponent(state);

test('hosted callback returns each desktop grant only to its original loopback path and port', () => {
  for (const provider of ['google', 'facebook']) {
    const state = createDesktopOAuthState(provider, '57407', nonce);
    const target = new URL(desktopOAuthCallbackTarget(callback(state) + '&access_token=never-forward&redirect=https://evil.invalid'));
    assert.equal(target.origin, 'http://localhost:57407');
    assert.equal(target.pathname, '/oauth/' + provider + '/callback');
    assert.deepEqual([...target.searchParams.keys()].sort(), ['code', 'state']);
    const denied = desktopOAuthCallbackTarget(callback(state).replace('code=fixture', 'error=access_denied'));
    assert.equal(new URL(denied).searchParams.get('error'), 'access_denied');
  }
});

test('browser OAuth and unrelated routes remain with their existing owner', () => {
  assert.equal(desktopOAuthCallbackTarget(callback('browser-state')), null);
  assert.equal(desktopOAuthCallbackTarget(callback(createDesktopOAuthState('google', '57407', nonce)).replace('/oauth/callback?', '/chats?')), null);
});

test('invalid routing, credentials, duplicate callback values and unsupported providers fail closed', () => {
  for (const port of ['0', '80', '65536', '57407@evil.invalid', '57407/path', '057407']) {
    assert.throws(() => createDesktopOAuthState('google', port, nonce));
    assert.throws(() => desktopOAuthCallbackTarget(callback(nonce + '::desktop-oauth::google::' + port)));
  }
  assert.throws(() => createDesktopOAuthState('unknown', '57407', nonce));
  assert.throws(() => createDesktopOAuthState('google', '57407', 'short'));
  const url = callback(createDesktopOAuthState('google', '57407', nonce));
  for (const suffix of ['&state=other', '&code=other', '&error=access_denied']) {
    assert.throws(() => desktopOAuthCallbackTarget(url + suffix));
  }
});
