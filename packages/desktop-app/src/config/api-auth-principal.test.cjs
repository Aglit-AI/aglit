const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const ts = require('typescript');
require.extensions['.ts'] = (m, filename) => m._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, filename);
const load = Module._load;
Module._load = function(id, parent, main) {
  if (parent?.filename.endsWith('/api-auth-storage.ts') && (id === './remote-route-paths' || id === './remote-runtime')) return {};
  return load.call(this, id, parent, main);
};
const { setRemoteUserEmail, getRemoteUserEmail } = require('./api-auth-storage.ts');
Module._load = load;
test('authenticated principal remains available when browser persistence is blocked', () => {
  global.window = { location: { search: '' }, localStorage: {
    getItem() { throw Error('storage blocked'); },
    setItem() { throw Error('storage blocked'); },
    removeItem() { throw Error('storage blocked'); },
  } };
  setRemoteUserEmail(' USER@EXAMPLE.TEST ');
  assert.equal(getRemoteUserEmail(), 'user@example.test');
  setRemoteUserEmail('next@example.test');
  assert.equal(getRemoteUserEmail(), 'next@example.test');
  setRemoteUserEmail(null);
  assert.equal(getRemoteUserEmail(), null);
});

test('sign-out cannot resurrect a stale stored account when persistence fails', () => {
  global.window = { location: { search: '?email=old@example.test' }, localStorage: {
    getItem() { return 'old@example.test'; },
    setItem() { throw Error('storage blocked'); },
    removeItem() { throw Error('storage blocked'); },
  } };
  setRemoteUserEmail('new@example.test');
  assert.equal(getRemoteUserEmail(), 'new@example.test');
  setRemoteUserEmail(null);
  assert.equal(getRemoteUserEmail(), null);
});
