'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const bridgeSource = fs.readFileSync(
  path.join(__dirname, 'host-ios-device-bridge.js'),
  'utf8'
);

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
