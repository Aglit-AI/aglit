const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { transformSync } = require('esbuild');

function fixture() {
  const published = [], captures = [], admissions = [];
  const device = { deviceId: 'pixel-registration', displayName: 'Pixel XL', platform: 'android' };
  const connection = { transport: 'adb', host: '127.0.0.1', port: 5037, serial: 'pixel-serial' };
  let revoked = false;
  const module = { exports: {} };
  const mocks = {
    '@aglit-ai/runtime-api/node/identity/installed-employee-identity': { employeeStoragePath: path.join },
    './android-video-installation': {},
    '../../../../devices/device-control-events': {},
    '../../base-tool': { BaseTool: class {
      createSuccessResult(result, windowId, message) { return { isError: false, content: [{ type: 'text', text: message }], _meta: { result, windowId } }; }
      createErrorResult(error) { return { isError: true, error: String(error) }; }
    } },
    '../../common/tart-guest-gateway': {},
    './android-video-source': {},
    '../../../../devices/registered-device-admission': { admitRegisteredDevice: async (employee, selector, capability) => {
      admissions.push({ employee, selector, capability });
      if (revoked || selector.androidSerial !== connection.serial) throw Error('Select one assigned registered native device');
      return { device, connection };
    } },
    tsyringe: { container: { resolve: () => ({ publishEvent: async (...args) => published.push(args) }) } },
    '../../../../live-stream/live-stream-controller-service': { LiveStreamControllerService: class {} },
  };
  const source = transformSync(fs.readFileSync(path.join(__dirname, 'android-tool.ts'), 'utf8'), { loader: 'ts', format: 'cjs', target: 'node22' }).code;
  vm.runInNewContext(source, { module, exports: module.exports, require: name => mocks[name] ?? require(name), process, Buffer, console, setTimeout, clearTimeout });
  const { AndroidTool } = module.exports;
  AndroidTool.prototype.assertRegisteredRuntime = async target => assert.equal(target, connection);
  AndroidTool.prototype.executeControlAction = async function(action, args) {
    captures.push({ action, args, adbPrefix: this.hostAdbPrefix });
    return { serial: connection.serial, sessionAssetUri: '/session-assets/employee/chat/android/frame.png' };
  };
  return { tool: new AndroidTool(), AndroidTool, published, captures, admissions, revoke: () => { revoked = true; } };
}
const context = { employeeId: 'employee', sessionId: 'chat' };

test('stream publishes one assigned screen and routes capture to its admitted ADB host', async () => {
  const f = fixture();
  const result = await f.tool.execute({ action: 'stream', serial: 'pixel-serial' }, context);
  assert.equal(result.isError, false);
  assert.equal(f.captures.length, 1);
  assert.equal(f.captures[0].action, 'screenshot');
  assert.deepEqual(Array.from(f.captures[0].adbPrefix), ['-H', '127.0.0.1', '-P', '5037']);
  assert.equal(f.published.length, 1);
  const [employee, session, event] = f.published[0];
  assert.equal(employee, context.employeeId);
  assert.equal(session, context.sessionId);
  assert.equal(event.registeredDeviceId, 'pixel-registration');
  assert.equal(event.status, 'running');
  assert.equal(event.frames[0].path, '/session-assets/employee/chat/android/frame.png');
  assert.equal(result._meta.streamId, event.streamId);
  assert.equal(result._meta.windowId, event.streamId);
  assert.equal(f.admissions.every(call => call.capability === 'screen_view'), true);
});

test('unassigned serial and missing chat cannot create a stream or capture', async () => {
  for (const [args, scope] of [[{ action: 'stream', serial: 'other-device' }, context], [{ action: 'stream', serial: 'pixel-serial' }, undefined]]) {
    const f = fixture();
    assert.equal((await f.tool.execute(args, scope)).isError, true);
    assert.equal(f.captures.length, 0);
    assert.equal(f.published.length, 0);
  }
});

test('revocation during capture prevents stream publication', async () => {
  const f = fixture();
  const capture = f.AndroidTool.prototype.executeControlAction;
  f.AndroidTool.prototype.executeControlAction = async function(...args) { const result = await capture.apply(this, args); f.revoke(); return result; };
  assert.equal((await f.tool.execute({ action: 'stream', serial: 'pixel-serial' }, context)).isError, true);
  assert.equal(f.published.length, 0);
});

test('cancelled capture and install retain their lifecycle guards', async () => {
  const f = fixture();
  const abort = new AbortController(); abort.abort();
  assert.equal((await f.tool.execute({ action: 'stream', serial: 'pixel-serial' }, { ...context, abortSignal: abort.signal })).isError, true);
  assert.equal(f.published.length, 0);
  assert.equal((await f.tool.execute({ action: 'install', serial: 'pixel-serial', appPath: '/tmp/app.apk' }, context)).isError, true);
});
