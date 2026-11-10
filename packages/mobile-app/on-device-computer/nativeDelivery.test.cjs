'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '../../..');
function load(file, imports = {}, globals = {}) {
  const module = { exports: {} };
  vm.runInNewContext(esbuild.transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs' }).code,
    { module, exports: module.exports, require: name => imports[name] ?? {}, console, AbortController,
      TextEncoder, Uint8Array, setTimeout, clearTimeout, ...globals }, { filename: file });
  return module.exports;
}
const defs = load(path.join(root, 'packages/types/src/generated/runtime-api-types.ts'));
const { validateNativeInput } = load(path.join(__dirname, 'schemaValidation.ts'), {
  '@aglit-ai/types/generated/runtime-api-types': defs,
  '@aglit-ai/runtime-api/provider/input-schema': require(path.join(root, 'packages/runtime-api/provider/input-schema.cjs')),
});
const { createMobileNativeRuntime } = load(path.join(__dirname, 'nativeRuntime.ts'), {
  '@aglit-ai/types/generated/runtime-api-types': defs,
  '@aglit-ai/types': { DEFAULT_AGENT_EXAMPLE_PHRASES: [] },
});
function fixture(streamOverride) {
  const reports = []; let runs = 0;
  const bridge = createMobileNativeRuntime({
    sessions: { employeeId: 'phone-agent', deviceId: 'phone-device',
      conversation(id) { assert.equal(id, 'existing-chat'); return { messages: [{ role: 'user', content: 'Earlier turn' }] }; },
      run() { runs++; throw Error('Rejected submission must never run'); } },
    state: () => ({ configured: true, assistant_name: 'Phone', model: 'test', provider: 'codex' }),
    validate: validateNativeInput, report: event => reports.push(event),
  });
  if (streamOverride) bridge.openStream = streamOverride;
  const renderer = load(path.join(root, 'packages/runtime-ui/src/api/private-native-runtime.ts'), {
    '@aglit-ai/types': { ...defs, privateAssetRequest: (method, path, body) => ({ method, path, body }),
      matchRoute: (method, pathname) => ({ operationId: pathname === '/agents' ? 'listAgents' : 'providerStreamPublic', params: {} }) },
  }, { window: { aglitNativeRuntime: bridge }, URL, Response, Headers, ReadableStream, DOMException, atob });
  return { bridge, renderer, reports, get runs() { return runs; } };
}
const body = { employeeId: 'phone-agent', sessionId: 'existing-chat', query: 'Look at this image', queuedMessageId: 'follow-up-image-1',
  attachments: [{ name: 'pixel.png', mimeType: 'image/png', size: 1, base64: 'AA==' }] };
test('rejected image follow-up is an explicit HTTP rejection through the real renderer bridge, without running or accepting it', async () => {
  const f = fixture();
  assert.equal(await f.renderer.readPrivateNativeRuntimeState(), 'ready');
  const response = await f.renderer.privateNativeRuntimeResponse('POST', '/chats/stream', body, { stream: true });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /attachments.*not.*supported/i);
  assert.equal(f.runs, 0);
  assert.equal(f.reports.at(-1).status, 400);
  console.log('Image follow-up: HTTP 400, exact error returned, zero session runs or durable acceptance');
});
test('foreign mobile scope stays rejected before any session mutation', async () => {
  const f = fixture(); await f.renderer.readPrivateNativeRuntimeState();
  const response = await f.renderer.privateNativeRuntimeResponse('POST', '/chats/stream', { ...body, employeeId: 'foreign' }, { stream: true });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /Foreign mobile provider scope denied/);
  assert.equal(f.runs, 0);
});

test('shared provider invocation classifies native image rejection as a definitive HTTP failure', async () => {
  const f = fixture(); await f.renderer.readPrivateNativeRuntimeState();
  const invocation = load(path.join(root, 'packages/runtime-ui/src/hooks/useProviderInvocationStream.ts'), {
    '../api/private-native-runtime': f.renderer,
    '../config/api': { getPublicChatAuthSessionId: () => null },
    '../api/runtime-api': { runtimeAPI: { getContext: () => 'native', fetchRaw: (method, pathname, input) => f.renderer.privateNativeRuntimeResponse(method, pathname, input, { stream: true }) } },
  }, { window: {}, crypto: require('node:crypto').webcrypto });
  await assert.rejects(invocation.streamProviderInvocation({ employeeId: body.employeeId, body, onEvent() {} }), error =>
    error instanceof invocation.ProviderInvocationHttpError && error.status === 400 && /Attachments are not supported/.test(error.message));
  assert.equal(f.runs, 0);
});
test('uncertain transport errors remain errors rather than fabricated HTTP rejection receipts', async () => {
  const f = fixture(async () => { throw Error('transport disconnected'); });
  await f.renderer.readPrivateNativeRuntimeState();
  await assert.rejects(f.renderer.privateNativeRuntimeResponse('POST', '/chats/stream', body, { stream: true }), /transport disconnected/);
  assert.equal(f.runs, 0);
});
test('successful JSON is still forbidden on a native event stream', async () => {
  const f = fixture(async (_request, listener) => {
    listener({ type: 'open', status: 200, headers: { 'content-type': 'application/json' } });
    return () => {};
  });
  await f.renderer.readPrivateNativeRuntimeState();
  await assert.rejects(f.renderer.privateNativeRuntimeResponse('POST', '/chats/stream', body, { stream: true }), /Native event stream required/);
});
