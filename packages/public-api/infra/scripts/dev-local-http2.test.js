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
  assert.match(source, /DEFAULT_LOCAL_APP_HOST\.endsWith\('\.aglit\.dev'\)/);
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

test('routes chat document navigation to app Vite before desktop chat APIs', () => {
  const source = fs.readFileSync(path.join(__dirname, 'dev-local.js'), 'utf8');
  const chatPageRule = source.indexOf('/^\\/chats(?:\\/[^/]+)?\\/?$/.test(normalizedPathname)');
  const desktopApiRule = source.indexOf(
    'LOCAL_DESKTOP_RUNTIME_EXACT_PATHS.has(normalizedPathname)'
  );

  assert.ok(chatPageRule > 0 && chatPageRule < desktopApiRule);
  assert.match(source.slice(chatPageRule - 130, chatPageRule + 110), /isDocumentNavigation/);
  assert.match(source.slice(chatPageRule, desktopApiRule), /return appViteTarget\(\)/);
});

test('keeps the stable local host proxy alive when one worker exits', () => {
  const source = fs.readFileSync(path.join(__dirname, 'dev-local.js'), 'utf8');

  assert.match(source, /A worker restart must not tear down the stable app\.aglit\.dev host proxy/);
  assert.match(source, /const restartDelayMs = 2_000/);
  assert.doesNotMatch(source, /Exhausted local recovery attempts/);
  assert.doesNotMatch(source, /workerRestartAttempts/);
});

test('startup cleanup is limited to owned processes and known local ports', () => {
  const source = fs.readFileSync(path.join(__dirname, 'dev-local.js'), 'utf8');

  assert.match(source, /function releaseDevPorts\(\)/);
  assert.doesNotMatch(source, /pkill/);
  assert.doesNotMatch(source, /kill -9/);
  assert.doesNotMatch(source, /SIGKILL/);
  assert.doesNotMatch(source, /CommandLine -match ['"]wrangler\|workerd/);
});
