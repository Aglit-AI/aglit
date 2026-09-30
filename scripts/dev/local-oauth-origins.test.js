const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const { reconcileLegacyLocalRouting } = require('../../packages/public-api/infra/scripts/local-routing-env');

test('refreshes only explicit canonical migrations of inherited legacy routing', () => {
  const env = { AGLIT_LOCAL_APP_HOSTNAME: 'app.aglit.dev', REMOTE_DEMO_DOMAIN_ROOT: 'aglit.dev', OTHER_SETTING: 'preserved' };
  assert.equal(reconcileLegacyLocalRouting(env, key => ({ AGLIT_LOCAL_APP_HOSTNAME: 'console.aglit.app', REMOTE_DEMO_DOMAIN_ROOT: 'aglit.app' })[key]), true);
  assert.deepEqual(env, { AGLIT_LOCAL_APP_HOSTNAME: 'console.aglit.app', REMOTE_DEMO_DOMAIN_ROOT: 'aglit.app', OTHER_SETTING: 'preserved' });
});

test('preserves custom routing and legacy routing without an explicit file migration', () => {
  const custom = { AGLIT_LOCAL_APP_HOSTNAME: 'custom.example' };
  assert.equal(reconcileLegacyLocalRouting(custom, () => 'console.aglit.app'), false);
  assert.equal(custom.AGLIT_LOCAL_APP_HOSTNAME, 'custom.example');
  const legacy = { AGLIT_LOCAL_APP_HOSTNAME: 'app.aglit.dev' };
  assert.equal(reconcileLegacyLocalRouting(legacy, () => undefined), false);
  assert.equal(legacy.AGLIT_LOCAL_APP_HOSTNAME, 'app.aglit.dev');
});

const root = path.resolve(__dirname, '../..');
const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;

test('local OAuth origins remain valid with inherited legacy hostname', () => {
  const source = fs.readFileSync(path.join(root, 'packages/types/src/local-dev-origins.ts'), 'utf8');
  const context = { exports: {}, process: { env: { AGLIT_LOCAL_APP_HOSTNAME: 'app.aglit.dev', AGLIT_LOCAL_APP_PUBLIC_ORIGIN: 'https://app.aglit.dev/' } }, URL };
  vm.runInNewContext(compile(source), context);
  const origins = context.exports.getAllowedLocalAppOrigins();
  for (const origin of origins) assert.doesNotThrow(() => new URL(origin));
  assert.ok(origins.some(origin => new URL(origin).origin === 'https://console.aglit.app'));
});

