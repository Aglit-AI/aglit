'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const environments = require('../src/environment.cjs');

const source = fs.readFileSync(path.join(__dirname, '../src/installation.cjs'), 'utf8');
const end = source.indexOf('  const log = fs.openSync', source.indexOf('  // Do not let an operator'));
const start = source.lastIndexOf('  const env = { ...process.env };', end);
assert.ok(start >= 0 && end > start);
const launch = new Function('process', 'environment', 'environments', 'profile', 'miniComputer',
  source.slice(start, end) + '\nreturn env;');

test('Production launch from a scoped terminal drops inherited test endpoints', () => {
  for (const name of ['staging', 'dev']) {
    const origin = environments.current(name).identity.appOrigin;
    const env = { PUBLIC_API_URL: origin + '/api', AGLIT_PUBLIC_API_URL: origin, PATH: '/test' };
    const child = launch({ env }, environments.current('production'), environments, '/original', null);
    assert.equal(child.PUBLIC_API_URL, undefined);
    assert.equal(child.AGLIT_PUBLIC_API_URL, undefined);
    assert.equal(child.AGLIT_USER_DATA_PATH, '/original');
    assert.equal(child.PATH, env.PATH);
    assert.equal(env.PUBLIC_API_URL, origin + '/api');
  }
});

test('custom server configuration and scoped launches retain their previous behavior', () => {
  const env = { PUBLIC_API_URL: 'https://custom.example/api' };
  for (const name of ['production', 'staging', 'dev']) {
    const child = launch({ env }, environments.current(name), environments, '/original', null);
    assert.equal(child.PUBLIC_API_URL, name === 'production' ? env.PUBLIC_API_URL : undefined);
  }
});
