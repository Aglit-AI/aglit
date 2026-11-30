'use strict';
// A peer that keeps presenting a revoked key must not flood the destination:
// the destination answers repeats from memory with one log line per window,
// and the client stops re-presenting a refused key for background calls.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stripTypeScriptTypes } = require('node:module');
const { createHash } = require('node:crypto');

function load(file, startMarker, endMarker, exportNames) {
  const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'helpers present in ' + file);
  const js = stripTypeScriptTypes(source.slice(start, end)).replace(/\bexport\s+/g, '');
  return new Function('createHash', js + '\nreturn {' + exportNames.join(',') + '};')(createHash);
}

const server = load('remote-access-public-auth.ts', 'const REVOKED_KEY_TTL_MS',
  '/** Closed codes for enrollment refusals', ['rememberRevokedEnrollmentKey', 'checkRevokedEnrollmentKey']);
const client = load('../services/provider/remote-model-connection-client.ts', 'const REFUSED_ENROLLMENT_RETRY_MS',
  'let currentScope', ['enrollmentRefusalKey', 'isEnrollmentRefused', 'rememberEnrollmentRefusal']);

test('destination answers a flood of a revoked key from memory with one log per window', () => {
  const t0 = 1_000_000;
  assert.equal(server.checkRevokedEnrollmentKey('abcd', t0), undefined, 'unknown key takes the full path');
  server.rememberRevokedEnrollmentKey('abcd', t0);
  let logged = 0;
  for (let i = 1; i <= 600; i += 1) { // 10 requests/s for a minute
    const result = server.checkRevokedEnrollmentKey('abcd', t0 + i * 100);
    assert.notEqual(result, undefined, 'repeat is refused from memory');
    if (result !== null) logged += 1;
  }
  assert.equal(logged, 0, 'no log lines inside the window');
  assert.equal(server.checkRevokedEnrollmentKey('abcd', t0 + 10 * 60 * 1000 - 1), null);
  assert.equal(server.checkRevokedEnrollmentKey('abcd', t0 + 10 * 60 * 1000 + 1), undefined,
    'after the window the key is checked in full again');
});

test('client stops re-presenting a refused key until the retry window passes', () => {
  const key = client.enrollmentRefusalKey('device-1', Buffer.from('public-key').toString('base64'));
  assert.match(key, /^device-1:[0-9a-f]{16}$/);
  const t0 = 5_000_000;
  assert.equal(client.isEnrollmentRefused(key, t0), false);
  client.rememberEnrollmentRefusal(key, t0);
  assert.equal(client.isEnrollmentRefused(key, t0 + 1000), true);
  assert.equal(client.isEnrollmentRefused(client.enrollmentRefusalKey('device-1',
    Buffer.from('new-key').toString('base64')), t0 + 1000), false, 'a new key is tried at once');
  assert.equal(client.isEnrollmentRefused(key, t0 + 10 * 60 * 1000 + 1), false);
});
