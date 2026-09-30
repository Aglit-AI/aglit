'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { LOCAL_DEV_TLS_HOSTS } = require('./local-aglit-dev-certs');

test('covers the local product route and OAuth callback in one certificate', () => {
  assert.ok(LOCAL_DEV_TLS_HOSTS.includes('app.aglit.dev'));
  assert.ok(LOCAL_DEV_TLS_HOSTS.includes('console.aglit.app'));
});
