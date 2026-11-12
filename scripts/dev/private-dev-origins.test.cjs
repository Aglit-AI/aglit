'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {privateDevOrigins, privateDevHealthHeaders} = require('./private-dev-origins.cjs');
const {resolveComputerUseDevelopmentPublicOrigin} = require('../../packages/desktop-app/shared/computer-use-development.cjs');

test('Dev defaults and dependent endpoints use the configured Dev domain', () => {
  const origins = privateDevOrigins({});
  assert.equal(origins.appOrigin, 'https://dev.aglit.ai');
  assert.equal(origins.metroHost, 'metro.dev.aglit.ai');
  assert.ok(origins.allowedOrigins.every(origin => new URL(origin).hostname.endsWith('dev.aglit.ai')));
});

test('retained legacy domain overrides cannot select the retired service', () => {
  assert.throws(() => privateDevOrigins({AGLIT_PRIVATE_DEV_DOMAIN_ROOT: 'aglit.app'}), /retired/);
  for (const origin of ['https://console.aglit.app', 'https://console.aglit.app/api', 'https://aglit.app']) {
    assert.throws(() => resolveComputerUseDevelopmentPublicOrigin({AGLIT_DEV_PUBLIC_API_BASE_URL: origin}), /retired/);
  }
});

test('health never probes the legacy origin when account registration is missing', () => {
  assert.deepEqual(privateDevHealthHeaders('dev.aglit.ai', false), {Host: 'dev.aglit.ai', 'X-Forwarded-Host': 'dev.aglit.ai'});
  assert.throws(() => privateDevHealthHeaders('console.aglit.app', true), /Dev health/);
});

test('source runtime preserves supported explicit origins', () => {
  assert.equal(resolveComputerUseDevelopmentPublicOrigin({}), 'https://dev.aglit.ai');
  assert.equal(resolveComputerUseDevelopmentPublicOrigin({AGLIT_DEV_PUBLIC_API_BASE_URL: 'http://127.0.0.1:58887/api'}), 'http://127.0.0.1:58887');
});
