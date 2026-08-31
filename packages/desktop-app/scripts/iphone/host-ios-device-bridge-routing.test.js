'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const bridgeSource = fs.readFileSync(path.join(__dirname, 'host-ios-device-bridge.js'), 'utf8');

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
  assert.equal(
    bridgeSource.match(/const forwardedPort = String\(req\.socket\.localPort \|\| targetPort\);/g)
      ?.length,
    2
  );
  assert.equal(bridgeSource.match(/'x-forwarded-port': forwardedPort/g)?.length, 2);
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
