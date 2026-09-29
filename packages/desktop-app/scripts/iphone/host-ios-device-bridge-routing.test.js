'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const bridgeSource = fs.readFileSync(path.join(__dirname, 'host-ios-device-bridge.js'), 'utf8');

test('live frames stay in memory while explicit screenshot artifacts are persisted', async () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iphone-frame-storage-'));
  const png = Buffer.from('frame bytes');
  const screenshotCacheByUdid = new Map();
  const context = vm.createContext({
    fs,
    path,
    os: { tmpdir: () => dir },
    Buffer,
    screenshotCacheByUdid,
    activeMobileActionUdids: new Set(),
    runDeviceOperation: async (_udid, operation) => operation(),
    appiumIphoneBackend: { execute: async () => ({ ok: true, pngBase64: png.toString('base64') }) },
  });
  const start = bridgeSource.indexOf('async function screenshot(payload)');
  const end = bridgeSource.indexOf('\nasync function streamMjpeg', start);
  const capture = vm.runInContext(`${bridgeSource.slice(start, end)}; screenshot`, context);
  try {
    for (let i = 0; i < 5; i++) {
      const frame = await capture({ udid: 'phone' });
      assert.equal(frame.pngBase64, png.toString('base64'));
      assert.equal(frame.outputPath, undefined);
    }
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.equal(screenshotCacheByUdid.size, 1);
    const outputPath = path.join(dir, 'proof.png');
    assert.equal((await capture({ udid: 'phone', outputPath })).outputPath, outputPath);
    assert.deepEqual(fs.readFileSync(outputPath), png);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a completed frame clears its timeout instead of retaining a pending timer', async () => {
  const cleared = [];
  const start = bridgeSource.indexOf('async function withTimeout(');
  const end = bridgeSource.indexOf('\nfunction refreshScreenshotCache', start);
  const context = vm.createContext({ setTimeout: () => 123, clearTimeout: id => cleared.push(id) });
  const withTimeout = vm.runInContext(`${bridgeSource.slice(start, end)}; withTimeout`, context);
  assert.equal(await withTimeout(Promise.resolve('frame'), 25000, 'capture'), 'frame');
  assert.deepEqual(cleared, [123]);
});

test('pointer mapping reuses panel geometry across packets and respects rotated frames', async () => {
  let reads = 0;
  const geometryStart = bridgeSource.indexOf('const inputDisplayInfoByUdid');
  const geometryEnd = bridgeSource.indexOf('\nasync function pressHidButton', geometryStart);
  const mappingStart = bridgeSource.indexOf('async function toWdaPointCoordinates(');
  const mappingEnd = bridgeSource.indexOf('\nasync function runWdaPythonAction', mappingStart);
  const context = vm.createContext({
    getDisplayInfo: async () => {
      reads++;
      return {
        ok: true,
        info: { displays: [{ primary: true, nativeSize: [1179, 2556], pointScale: 3 }] },
      };
    },
  });
  const map = vm.runInContext(
    `${bridgeSource.slice(geometryStart, geometryEnd)}\n${bridgeSource.slice(mappingStart, mappingEnd)}; toWdaPointCoordinates`,
    context
  );
  const points = await Promise.all([
    map('phone', 589.5, 1278, 1179, 2556),
    map('phone', 1278, 589.5, 2556, 1179),
    map('phone', 300, 600, 1179, 2556),
  ]);
  assert.equal(reads, 1);
  assert.equal(points[0].x, 197);
  assert.equal(points[0].y, 426);
  assert.equal(points[1].x, 426);
  assert.equal(points[1].y, 197);
  await map('second-phone', 10, 10, 1179, 2556);
  assert.equal(reads, 2);
});

test('failed display discovery is not retained for subsequent input', async () => {
  let reads = 0;
  const start = bridgeSource.indexOf('const inputDisplayInfoByUdid');
  const end = bridgeSource.indexOf('\nasync function pressHidButton', start);
  const context = vm.createContext({
    getDisplayInfo: async () => {
      reads++;
      return { ok: false };
    },
  });
  const get = vm.runInContext(`${bridgeSource.slice(start, end)}; getInputDisplayInfo`, context);
  await get('phone');
  await get('phone');
  assert.equal(reads, 2);
});

test('a short WDA startup budget never becomes an XCTest lifetime limit', async () => {
  const start = bridgeSource.indexOf('function startWdaRunner(');
  const end = bridgeSource.indexOf('\nasync function withWdaRunner', start);
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  let launchedArgs;
  let readinessCalls = 0;
  let cleanupScheduled = false;
  const context = {
    path,
    os: { tmpdir: () => '/tmp' },
    fs,
    process: { platform: 'darwin' },
    pymobiledevice3Bin: 'pymobiledevice3',
    WDA_XCTRUNNER_BUNDLE_ID: 'test.runner',
    WDA_RUNNER_TIMEOUT_MS: 60000,
    wdaRunnerByUdid: new Map(),
    spawn: (_command, args) => {
      launchedArgs = args;
      return child;
    },
    waitForWda: async () => {
      readinessCalls++;
      return { ok: true };
    },
    scheduleWdaRunnerIdleStop: () => {
      cleanupScheduled = true;
    },
    clearTimeout,
  };
  vm.createContext(context);
  const runner = vm.runInContext(
    `${bridgeSource.slice(start, end)}; startWdaRunner('phone')`,
    context
  );
  await runner.readyPromise;
  assert.equal(launchedArgs.includes('--timeout'), false);
  assert.equal(readinessCalls, 1);
  assert.equal(cleanupScheduled, true);
  assert.equal(context.wdaRunnerByUdid.get('phone'), runner);
});

test('unlock tries a verified no-passcode swipe before requiring credentials', () => {
  const unlockStart = bridgeSource.indexOf('async function unlockWithPasscode');
  const unlockEnd = bridgeSource.indexOf('\nasync function typeWithHidKeyboard', unlockStart);
  const unlockSource = bridgeSource.slice(unlockStart, unlockEnd);

  assert.match(
    unlockSource,
    /const noPasscodeUnlock = await unlockWithoutPasscode\(udid, bundleId\)/
  );
  assert.match(unlockSource, /if \(noPasscodeUnlock\.ok\)/);
  assert.match(unlockSource, /if \(!effectivePasscode\)/);
  assert.ok(
    unlockSource.indexOf('await unlockWithoutPasscode(udid, bundleId)') <
      unlockSource.indexOf('if (!effectivePasscode)')
  );
});

test('Metro proxy preserves the phone-visible port for HTTP and WebSocket URLs', () => {
  const transportSource = fs.readFileSync(
    path.join(__dirname, 'iphone-bridge-reliability.js'),
    'utf8'
  );
  assert.equal(
    transportSource.match(
      /const forwardedPort = String\(req\.socket\.localPort \|\| targetPort\);/g
    )?.length,
    2
  );
  assert.equal(transportSource.match(/'x-forwarded-port': forwardedPort/g)?.length, 2);
});

test('Metro proxy uses and validates the device-specific USB developer tunnel', () => {
  assert.match(bridgeSource, /async function getUsbTunnelHostAddress\(udid, attempts = 3\)/);
  assert.match(bridgeSource, /refusing an implicit unvalidated network fallback/);
  assert.match(bridgeSource, /validateMetroProxyFromHost\(url\)/);
  assert.match(bridgeSource, /validateMetroProxyState\(state\)/);
  assert.match(
    bridgeSource,
    /validateMetroUpstreamFromHost\(state\.targetHost, state\.targetPort\)/
  );
});

test('Metro proxy replaces listeners for an incompatible transport or device', () => {
  assert.match(
    bridgeSource,
    /function isMetroProxyStateCompatible\(state, \{ transport, udid \}\)/
  );
  assert.match(bridgeSource, /await closeMetroProxyState\(proxyKey, existingState\)/);
  assert.match(bridgeSource, /selectSupersededMetroProxyKeys\(metroProxyStates/);
  assert.match(bridgeSource, /runMetroProxyOperation\('metro-proxy'/);
});

test('interactive control and screenshots are Appium-only', () => {
  const screenshotStart = bridgeSource.indexOf('async function screenshot(payload)');
  const screenshotEnd = bridgeSource.indexOf('\nasync function streamMjpeg', screenshotStart);
  const screenshotSource = bridgeSource.slice(screenshotStart, screenshotEnd);
  assert.match(screenshotSource, /appiumIphoneBackend\.execute/);
  assert.match(screenshotSource, /backend: 'appium-mcp'/);
  assert.doesNotMatch(
    screenshotSource,
    /idevicescreenshot|developer', 'dvt'|runWdaAction|pymobiledevice3-wda/
  );

  const interactiveStart = bridgeSource.indexOf('async function executeAppiumInteractiveAction');
  const interactiveEnd = bridgeSource.indexOf(
    '\nasync function mobileActionUnlocked',
    interactiveStart
  );
  const interactiveSource = bridgeSource.slice(interactiveStart, interactiveEnd);
  assert.match(interactiveSource, /appiumIphoneBackend\.execute/);
  assert.doesNotMatch(interactiveSource, /runWdaAction|typeWithHidKeyboard|pymobiledevice3-wda/);

  const actionStart = bridgeSource.indexOf('async function mobileActionUnlocked');
  const actionEnd = bridgeSource.indexOf('\nasync function mobileAction\(', actionStart);
  const actionSource = bridgeSource.slice(actionStart, actionEnd);
  assert.doesNotMatch(
    actionSource,
    /action === 'tap'|action === 'type'|action === 'swipe'|action === 'source'|action === 'pinch'/
  );
});

test('warm input skips developer image mounting while cold WDA startup mounts first', async () => {
  const calls = [];
  let backendOptions;
  const context = vm.createContext({
    AppiumIphoneBackend: class {
      constructor(options) {
        backendOptions = options;
      }
    },
    WDA_TIMEOUT_MS: 30000,
    hasPymobiledevice3: () => true,
    mountDeveloperImage: async udid => {
      calls.push(`mount:${udid}`);
    },
    runWdaAction: async udid => {
      calls.push(`start:${udid}`);
      return { ok: true };
    },
    executeAppiumInteractiveAction: async payload => {
      calls.push(payload.action);
      return { ok: true };
    },
  });
  const setupStart = bridgeSource.indexOf('const appiumIphoneBackend = new AppiumIphoneBackend(');
  const setupEnd = bridgeSource.indexOf('\nconst isLoopbackBind', setupStart);
  vm.runInContext(bridgeSource.slice(setupStart, setupEnd), context);
  const start = bridgeSource.indexOf('async function mobileActionUnlocked(payload)');
  const end = bridgeSource.indexOf('\nasync function mobileAction(payload)', start);
  const input = vm.runInContext(`${bridgeSource.slice(start, end)}; mobileActionUnlocked`, context);
  await backendOptions.bootstrapWda('phone');
  await input({ udid: 'phone', action: 'tap', x: 1, y: 2 });
  await input({ udid: 'phone', action: 'tap', x: 3, y: 4 });
  assert.deepEqual(calls, ['mount:phone', 'start:phone', 'tap', 'tap']);
});
