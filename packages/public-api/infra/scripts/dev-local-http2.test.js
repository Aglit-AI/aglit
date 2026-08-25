'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('multiplexes the canonical local HTTPS app origin while preserving WebSockets', () => {
  const source = fs.readFileSync(path.join(__dirname, 'dev-local.js'), 'utf8');

  assert.match(source, /require\('http2'\)/);
  assert.match(source, /http2\.createSecureServer\(/);
  assert.match(source, /allowHTTP1: true/);
  assert.match(source, /!name\.startsWith\(':'\)/);
  assert.match(source, /req\.headers\[':authority'\]/);
  assert.match(source, /sanitizeLocalProxyResponseHeaders\(upstreamResponse\.headers\)/);
  assert.match(source, /server\.on\('upgrade'/);
});

test('routes device UI requests to desktop Vite while keeping remote API requests on the worker', () => {
  const source = fs.readFileSync(path.join(__dirname, 'dev-local.js'), 'utf8');

  assert.match(source, /normalizedPathname === '\/devices'/);
  assert.match(source, /normalizedPathname\.startsWith\('\/devices\/'\)/);
  assert.match(
    source,
    /return isRemoteUiRoute &&\s*\(isDocumentNavigation \|\| normalizedMethod === 'GET' \|\| normalizedMethod === 'HEAD'\)/
  );
  assert.doesNotMatch(source, /return isDocumentNavigation \|\|\s*\(isRemoteUiRoute/);
});
