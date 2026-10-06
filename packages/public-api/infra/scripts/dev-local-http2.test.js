'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const routing = require('./local-vite-worktree-routing');
const { LocalViteImporterTracker } = require('./local-vite-importer-tracker');
const source = fs.readFileSync(path.join(__dirname, 'dev-local.js'), 'utf8');
const context = vm.createContext({
  URL, ...routing, LocalViteImporterTracker, LOCAL_APP_PUBLIC_PROTOCOL: 'https',
  LOCAL_APP_VITE_PORT: 6173, LOCAL_DESKTOP_VITE_PORT: 5174,
  LOCAL_PUBLIC_API_PORT: 8787, LOCAL_DESKTOP_RUNTIME_PORT: 55218,
  LOCAL_SUBDOMAIN_UPSTREAM_PORT: 8789,
  rememberLocalDesktopViteImporter() {}, forgetLocalDesktopViteImporter() {},
});
// Execute the production routing/header boundaries without launching the dev stack.
function loadBetween(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, 'Production boundary must be available');
  vm.runInContext(source.slice(from, to), context);
}
loadBetween('const LOCAL_PUBLIC_API_PREFIXES =', 'function getLocalRemoteAccessStaticFilePath(');
loadBetween('function pathMatchesPrefix(', 'function rememberLocalDesktopViteImporter(');
loadBetween('function isWebAppViteDepPath(', 'function resolveLocalAppHostUpstream(');
loadBetween('function resolveLocalAppHostUpstream(', 'function isExplicitRemoteViteRequest(');
loadBetween('function isExplicitDesktopViteRequest(', 'function getLatestMtimeMs(');
loadBetween('function applyLocalProxyForwardedProto(', 'function startLocalSubdomainHostProxy(');

test('HTTP/2 pseudo headers do not reach HTTP/1 upstreams; secure forwarding is preserved', () => {
  const input = { ':authority': 'console.aglit.app', ':method': 'GET', host: 'console.aglit.app', accept: 'text/html' };
  const result = context.applyLocalProxyForwardedProto(input);
  assert.equal(result[':authority'], undefined);
  assert.equal(result[':method'], undefined);
  assert.equal(result.host, input.host);
  assert.equal(result.accept, input.accept);
  assert.equal(result['x-forwarded-proto'], 'https');
  assert.equal(result['x-forwarded-ssl'], 'on');
  assert.equal(input[':authority'], 'console.aglit.app');
});

test('HTTP/2 responses discard hop headers while preserving cookies and content metadata', () => {
  const input = { Connection: 'keep-alive', 'transfer-encoding': 'chunked', upgrade: 'websocket',
    'content-type': 'application/javascript', 'set-cookie': ['session=value'], etag: 'module-version' };
  const result = context.sanitizeLocalProxyResponseHeaders(input);
  assert.equal(result.Connection, undefined);
  assert.equal(result['transfer-encoding'], undefined);
  assert.equal(result.upgrade, undefined);
  assert.equal(result['content-type'], input['content-type']);
  assert.deepEqual(result['set-cookie'], input['set-cookie']);
  assert.equal(result.etag, input.etag);
  assert.equal(input.Connection, 'keep-alive');
});

test('worktree optimized modules reach their surface and preserve the import query', () => {
  for (const [surface, port] of [['desktop', 5174], ['app', 6173], ['web', 6173]]) {
    const url = '/remote-access/.cache/vite/' + surface + '/deps/react.js?v=version';
    assert.equal(context.resolveLocalAppHostUpstream(url.split('?')[0], {}, url).port, port);
    assert.equal(context.resolveLocalProxyRequestPath(url), '/.cache/vite/' + surface + '/deps/react.js?v=version');
  }
  assert.equal(context.getRemotePrefixedViteAssetPath('/remote-access/assets/built.js'), null);
  assert.equal(context.getRemotePrefixedViteAssetPath('/remote-access/api/chats'), null);
});

test('chat documents use the authenticated shell; JSON and writes stay on the runtime', () => {
  for (const method of ['GET', 'HEAD']) {
    assert.equal(context.resolveLocalAppHostUpstream('/chats/session', { accept: 'text/html' }, '/chats/session?agentId=mike', method).port, 8787);
  }
  assert.equal(context.resolveLocalAppHostUpstream('/chats/session', { accept: 'application/json' }).port, 55218);
  assert.equal(context.resolveLocalAppHostUpstream('/chats/session', { accept: 'text/html' }, '/chats/session', 'POST').port, 55218);
  assert.equal(context.resolveLocalAppHostUpstream('/remote-access', { accept: 'text/html' }).port, 8787);
});
