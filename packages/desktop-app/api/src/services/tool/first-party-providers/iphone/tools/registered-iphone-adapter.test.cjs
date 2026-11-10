'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), Module = require('node:module'), ts = require('typescript');
const sourcePath = require.resolve('./registered-iphone-adapter.ts');
function load(request, local = null, fetchImpl = globalThis.fetch) {
  const loaded = new Module(sourcePath, module);
  loaded.filename = sourcePath; loaded.paths = module.paths;
  loaded.require = id => {
    if (id === 'test-fetch') return fetchImpl;
    if (id.endsWith('/local-ios-simulators')) return { localSimulatorAdapter: () => local };
    if (id.endsWith('/device-control-events')) return {
      dispatchNativeDeviceAction: (_platform, action, args, dispatch) => dispatch(action, args),
    };
    if (id.endsWith('/tart-guest-gateway')) return { rewriteTartGuestBridgeUrl: url => url };
    if (id.includes('host-ios-bridge-client')) return {
      buildHostIphoneVideoUrl: (url, udid) => url + '/video/' + udid,
      hostIphoneVideoOperation: { contentType: 'video/mp4' },
    };
    if (id === './iphone-bridge-request') return {
      requestIphoneBridge: request, normalizeBridgeUrl: url => url, getBridgeToken: () => null,
    };
    return module.require(id);
  };
  const compiled = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  loaded._compile("const fetch = require('test-fetch');\n" + compiled, sourcePath);
  const adapter = new loaded.exports.RegisteredIphoneAdapter();
  return adapter;
}
const connection = { bridgeUrl: 'http://original-bridge', udid: 'exact-phone' };
test('registered typing preserves text and exact identity without device discovery or app launch', async () => {
  const calls = [];
  const adapter = load(async (...args) => { calls.push(args); return { ok: true }; });
  assert.equal(adapter.id, undefined);
  assert.equal(adapter.execute, undefined);
  await adapter.executeRegisteredAction('type', { text: 'Hello world!\n', udid: 'wrong-phone' }, connection);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2], '/mobile-action');
  assert.deepEqual(calls[0][3], { text: 'Hello world!\n', udid: 'exact-phone', action: 'type' });
});
test('failed native input is surfaced once without replay', async () => {
  let calls = 0;
  const adapter = load(async () => { calls++; return { ok: false }; });
  await assert.rejects(adapter.executeRegisteredAction('tap', { x: 3, y: 4 }, connection), /rejected/);
  assert.equal(calls, 1);
});
test('capture stays passive and rejects malformed frames', async () => {
  const calls = [];
  const adapter = load(async (...args) => { calls.push(args); return {
    ok: true, pngBase64: Buffer.from([137,80,78,71,13,10,26,10]).toString('base64'),
  }; });
  assert.equal((await adapter.captureRegisteredScreen(connection)).length, 8);
  assert.deepEqual(calls[0][3], { udid: 'exact-phone', allowWda: false, systemUi: false });
  const broken = load(async () => ({ ok: true, pngBase64: 'bm90LXBuZw==' }));
  await assert.rejects(broken.captureRegisteredScreen(connection), /invalid PNG/);
});
test('registered simulators retain their exact local adapter', async () => {
  const calls = [];
  const adapter = load(() => { throw Error('Unexpected bridge fallback'); }, {
    action: async (...args) => { calls.push(args); return { ok: true }; },
  });
  await adapter.executeRegisteredAction('type', { text: 'spaces !' }, {
    ...connection, simulatorRuntimeId: 'exact-runtime',
  });
  assert.deepEqual(calls, [['type', { text: 'spaces !' }]]);
});


test('video binds the exact phone and remains cancellable by its signaling lease', async () => {
  let call;
  const body = new ReadableStream();
  const adapter = load(null, null, async (...args) => {
    call = args; return { ok: true, body, headers: new Headers({ 'content-type': 'video/mp4' }) };
  });
  const controller = new AbortController();
  assert.equal(await adapter.openRegisteredVideo(connection, controller.signal), body);
  assert.equal(call[0], 'http://original-bridge/video/exact-phone');
  controller.abort();
  assert.equal(call[1].signal.aborted, true);
});
test('unexpected video formats cancel their body and fail instead of substituting a frame', async () => {
  let cancelled = false;
  const adapter = load(null, null, async () => ({
    ok: true, body: { cancel: async () => { cancelled = true; } },
    headers: new Headers({ 'content-type': 'image/png' }),
  }));
  await assert.rejects(adapter.openRegisteredVideo(connection, new AbortController().signal), /unexpected stream/);
  assert.equal(cancelled, true);
});
