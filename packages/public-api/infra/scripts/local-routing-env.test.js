const assert = require('node:assert/strict');
const { test } = require('node:test');
const { reconcileLegacyLocalRouting } = require('./local-routing-env');

test('migrates inherited worker origin alongside the selected local public origin', () => {
  const env = {
    AGLIT_APP_ORIGIN: 'https://app.aglit.dev/',
    AGLIT_LOCAL_APP_PUBLIC_ORIGIN: 'https://app.aglit.dev/',
  };
  const read = key =>
    key === 'AGLIT_LOCAL_APP_PUBLIC_ORIGIN' ? 'https://console.aglit.app/' : undefined;
  assert.equal(reconcileLegacyLocalRouting(env, read), true);
  assert.equal(env.AGLIT_APP_ORIGIN, 'https://console.aglit.app/');
  assert.equal(env.AGLIT_LOCAL_APP_PUBLIC_ORIGIN, 'https://console.aglit.app/');
  assert.equal(reconcileLegacyLocalRouting(env, read), false);
});

test('honors an explicit custom development app origin over the canonical local alias', () => {
  const env = { AGLIT_APP_ORIGIN: 'https://app.aglit.dev/' };
  const read = key =>
    ({
      AGLIT_APP_ORIGIN: 'https://custom.example/',
      AGLIT_LOCAL_APP_PUBLIC_ORIGIN: 'https://console.aglit.app/',
    })[key];
  assert.equal(reconcileLegacyLocalRouting(env, read), false);
  assert.equal(env.AGLIT_APP_ORIGIN, 'https://app.aglit.dev/');
});

test('migrates the inherited worker origin without a trailing slash', () => {
  const env = { AGLIT_APP_ORIGIN: 'https://' + 'app.aglit.dev' };
  const read = key =>
    key === 'AGLIT_LOCAL_APP_PUBLIC_ORIGIN' ? 'https://console.aglit.app/' : undefined;
  assert.equal(reconcileLegacyLocalRouting(env, read), true);
  assert.equal(env.AGLIT_APP_ORIGIN, 'https://console.aglit.app/');
});

test('migrates the slashless inherited local origin used as the worker fallback', () => {
  const env = { AGLIT_LOCAL_APP_PUBLIC_ORIGIN: ['https:', '', 'app.aglit.dev'].join('/') };
  const read = key =>
    key === 'AGLIT_LOCAL_APP_PUBLIC_ORIGIN' ? 'https://console.aglit.app/' : undefined;
  assert.equal(reconcileLegacyLocalRouting(env, read), true);
  assert.equal(env.AGLIT_LOCAL_APP_PUBLIC_ORIGIN, 'https://console.aglit.app/');
  assert.equal(env.AGLIT_APP_ORIGIN, undefined);
});

test('preserves a custom inherited app origin and unrelated settings', () => {
  const env = { AGLIT_APP_ORIGIN: 'https://custom.example/', PORT: '9000', SECRET: 'unchanged' };
  const original = { ...env };
  assert.equal(reconcileLegacyLocalRouting(env, () => 'https://console.aglit.app/'), false);
  assert.deepEqual(env, original);
});

test('does not migrate without an explicit canonical development selection', () => {
  const env = { AGLIT_APP_ORIGIN: 'https://app.aglit.dev/' };
  assert.equal(reconcileLegacyLocalRouting(env, () => undefined), false);
  assert.equal(env.AGLIT_APP_ORIGIN, 'https://app.aglit.dev/');
});