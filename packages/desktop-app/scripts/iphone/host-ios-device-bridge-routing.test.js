'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const bridgeSource = fs.readFileSync(path.join(__dirname, 'host-ios-device-bridge.js'), 'utf8');

test('generic CoreDevice button presses tolerate a delivered CLI timeout', () => {
  assert.match(
    bridgeSource,
    /if \(coreDeviceButtonMap\[button\]\) \{\s*return await pressHidButtonBestEffort\(udid, coreDeviceButtonMap\[button\]\);\s*\}/
  );
  assert.doesNotMatch(
    bridgeSource,
    /if \(coreDeviceButtonMap\[button\]\) \{\s*return await pressHidButton\(udid, coreDeviceButtonMap\[button\]\);\s*\}/
  );
});

test('unlock tries a verified no-passcode swipe before requiring credentials', () => {
  const unlockStart = bridgeSource.indexOf('async function unlockWithPasscode');
  const unlockEnd = bridgeSource.indexOf('\nasync function typeWithHidKeyboard', unlockStart);
  const unlockSource = bridgeSource.slice(unlockStart, unlockEnd);

  assert.match(unlockSource, /const noPasscodeUnlock = await unlockWithoutPasscode\(udid\)/);
  assert.match(unlockSource, /if \(noPasscodeUnlock\.ok\)/);
  assert.match(unlockSource, /if \(!effectivePasscode\)/);
  assert.ok(
    unlockSource.indexOf('await unlockWithoutPasscode(udid)') <
      unlockSource.indexOf('if (!effectivePasscode)'),
    'swipe-up unlock must run before passcode lookup becomes a blocker'
  );
  assert.match(unlockSource, /passcodeRequired: noPasscodeUnlock\.passcodeRequired/);
});

test('Metro proxy preserves the phone-visible port for HTTP and WebSocket URLs', () => {
  const forwardedPortDeclarations = bridgeSource.match(
    /const forwardedPort = String\(req\.socket\.localPort \|\| targetPort\);/g
  );
  const forwardedPortHeaders = bridgeSource.match(/'x-forwarded-port': forwardedPort/g);

  assert.equal(forwardedPortDeclarations?.length, 2);
  assert.equal(forwardedPortHeaders?.length, 2);
});

test('Expo dev-client fallback verifies the URL before tapping Connect', () => {
  assert.match(bridgeSource, /elif action == "openExpoDevClient":/);
  assert.match(bridgeSource, /if actual_value != url:/);
  assert.match(bridgeSource, /"accessibility id", "Connect", session_id=session_id/);
  assert.match(bridgeSource, /pymobiledevice3-wda-expo-dev-client/);
});
