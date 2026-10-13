const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const ts = require('typescript');
require.extensions['.ts'] = (m, filename) =>
  m._compile(
    ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText,
    filename
  );
let account = null;
const headers = {
  Authorization: 'Bearer synthetic-public-auth',
  'x-aglit-public-chat-session': 'synthetic-cookie-session',
};
const originalLoad = Module._load;
Module._load = function (id, parent, main) {
  if (parent?.filename.endsWith('/remoteAuthenticatedAccount.ts') && id === '../config/api')
    return {
      getRemotePublicApiAuthHeaders: () => headers,
      getRemoteUserEmail: () => account,
      getRemoteUserAuthHeaders: () => ({ Authorization: headers.Authorization }),
      setRemoteUserEmail: (email) => {
        account = email;
      },
      isRemoteAccessPagePath: (path) => path.startsWith('/remote-access'),
      isRemoteChatPagePath: (path) => path.includes('/chats'),
    };
  return originalLoad.call(this, id, parent, main);
};
const { fetchRemoteAuthenticatedAccountEmail } = require('./remoteAuthenticatedAccount.ts');
Module._load = originalLoad;
function fixture(pathname = '/') {
  account = null;
  global.window = { location: { origin: 'https://console.aglit.ai', pathname } };
}
test('cold remote roots, employee chats and mobile routes establish public account before scoped key lookup', async () => {
  for (const path of ['/', '/employees/device-a/chats/chat-a', '/remote-access/chats', '/chat']) {
    fixture(path);
    let request;
    global.fetch = async (url, init) => {
      request = { url, init };
      return Response.json({
        user: { email: ' USER@EXAMPLE.TEST ' },
        authenticatedEmail: 'relay@example.test',
      });
    };
    assert.equal(await fetchRemoteAuthenticatedAccountEmail(), 'user@example.test');
    assert.equal(account, 'user@example.test');
    assert.equal(request.url, 'https://console.aglit.ai/api/users/me');
    assert.equal(request.init.credentials, 'include');
    assert.equal(request.init.headers['x-aglit-public-chat-session'], 'synthetic-cookie-session');
    assert.equal(request.init.method, 'GET');
    assert.equal(request.init.redirect, 'error');
    assert.ok(request.init.signal instanceof AbortSignal);
  }
});
test('failed, malformed and superseded account reads never adopt device bootstrap claims', async () => {
  for (const response of [
    Response.json({}, { status: 401 }),
    Response.json({ authenticatedEmail: 'relay@example.test' }),
    Response.json({ user: { email: '' } }),
  ]) {
    fixture();
    global.fetch = async () => response;
    assert.equal(await fetchRemoteAuthenticatedAccountEmail(), null);
    assert.equal(account, null);
  }
  fixture();
  let release;
  const read = new Promise((resolve) => {
    release = resolve;
  });
  let current = true;
  global.fetch = async () => read;
  const pending = fetchRemoteAuthenticatedAccountEmail({ isCurrent: () => current });
  current = false;
  release(Response.json({ user: { email: 'old@example.test' } }));
  assert.equal(await pending, null);
  assert.equal(account, null);
});

test('late public identity reads cannot replace an account selected during the request', async () => {
  fixture();
  let release;
  global.fetch = async () => new Promise(resolve => { release = resolve; });
  const pending = fetchRemoteAuthenticatedAccountEmail();
  account = 'new@example.test';
  release(Response.json({ user: { email: 'old@example.test' } }));
  assert.equal(await pending, null);
  assert.equal(account, 'new@example.test');
});
