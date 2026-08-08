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

test('Home prefers WDA homescreen on Face ID devices and keeps HID as fallback', () => {
  assert.match(bridgeSource, /elif action == "homeScreen":/);
  assert.match(
    bridgeSource,
    /f"\/session\/\{session_id\}\/wda\/deactivateApp"[\s\S]*\{"duration": -1\}/
  );
  assert.match(bridgeSource, /"POST", f"\/session\/\{session_id\}\/wda\/homescreen", \{\}/);
  assert.match(
    bridgeSource,
    /f"\/session\/\{session_id\}\/wda\/pressButton"[\s\S]*\{"name": "home"\}/
  );
  const pressStart = bridgeSource.indexOf("if (action === 'press')");
  const pressEnd = bridgeSource.indexOf("\n  if (action === 'wda-status')", pressStart);
  const pressSource = bridgeSource.slice(pressStart, pressEnd);
  assert.match(pressSource, /if \(button === 'home'\)/);
  assert.ok(
    pressSource.indexOf("action: 'homeScreen'") <
      pressSource.indexOf("pressHidButtonBestEffort(udid, 'home')"),
    'WDA Home must run before the legacy Home HID fallback'
  );
  assert.doesNotMatch(
    pressSource,
    /\['developer', 'wda', 'press', 'home'/,
    'the WDA CLI press command targets an in-app Home element on this physical device'
  );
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

test('Metro proxy prefers and validates the device-specific USB developer tunnel', () => {
  assert.match(bridgeSource, /getUsbTunnelHostAddress\(payload\.udid\)/);
  assert.match(bridgeSource, /async function getUsbTunnelHostAddress\(udid, attempts = 3\)/);
  assert.match(bridgeSource, /if \(attempt < boundedAttempts\) await sleep\(250\)/);
  assert.match(bridgeSource, /const usbTunnelRequested = Boolean\(payload\.udid && !listenHost\)/);
  assert.match(bridgeSource, /if \(usbTunnelRequested && !usbTunnelHost\)/);
  assert.match(bridgeSource, /refusing an implicit unvalidated network fallback/);
  assert.match(bridgeSource, /usb-developer-tunnel/);
  assert.match(bridgeSource, /formatHttpHost\(advertisedHost\)/);
  assert.match(bridgeSource, /validateMetroProxyFromHost\(url\)/);
  assert.match(bridgeSource, /validateMetroProxyState\(state\)/);
  assert.match(bridgeSource, /getUsbTunnelHostAddress\(state\.udid, 1\)/);
  assert.match(bridgeSource, /state\.server\?\.address\(\)\?\.address/);
  assert.match(
    bridgeSource,
    /validateMetroUpstreamFromHost\(state\.targetHost, state\.targetPort\)/
  );
  assert.match(bridgeSource, /proxyServer\.on\('clientError'/);
});

test('Metro proxy replaces listeners created for an incompatible transport or device', () => {
  assert.match(
    bridgeSource,
    /function isMetroProxyStateCompatible\(state, \{ transport, udid \}\)/
  );
  assert.match(bridgeSource, /state\.transport === transport/);
  assert.match(bridgeSource, /transport !== 'usb-developer-tunnel' \|\| state\.udid === udid/);
  assert.match(
    bridgeSource,
    /if \(\s*existingState &&\s*!isMetroProxyStateCompatible\(existingState, \{ transport, udid: normalizedUdid \}\)\s*\)/
  );
  assert.match(bridgeSource, /await closeMetroProxyState\(proxyKey, existingState\)/);
  assert.match(bridgeSource, /validated: await validateMetroProxyState\(existingState\)/);
});

test('Expo dev-client fallback verifies the URL before tapping Connect', () => {
  assert.match(bridgeSource, /elif action == "openExpoDevClient":/);
  assert.match(bridgeSource, /if actual_value != url:/);
  assert.match(bridgeSource, /"accessibility id", "Connect", session_id=session_id/);
  assert.match(bridgeSource, /pymobiledevice3-wda-expo-dev-client/);
  assert.match(bridgeSource, /coreDeviceAttempt: resultPayload\(coreDeviceResult\)/);
  assert.match(bridgeSource, /keepSession: initialUrl\.length > 0/);
});

test('indexed text entry preserves visual order across regular and secure fields', () => {
  const setValueStart = bridgeSource.indexOf('elif action == "setValue":');
  const setValueEnd = bridgeSource.indexOf('\n        elif action ==', setValueStart + 1);
  const setValueSource = bridgeSource.slice(setValueStart, setValueEnd);

  assert.match(setValueSource, /"using": "xpath"/);
  assert.match(setValueSource, /"boundElementsByIndex": True/);
  assert.match(
    setValueSource,
    /\/\/XCUIElementTypeTextField \| \/\/XCUIElementTypeSecureTextField \| \/\/XCUIElementTypeTextView/
  );
  assert.match(
    setValueSource,
    /if \(bundle_id or expected_bundle_id\) == "com\.apple\.mobilesafari"/
  );
  assert.match(
    setValueSource,
    /\/\/XCUIElementTypeTextField\[not\(@label='Address'\) and not\(@name='TabBarItemTitle'\)\]/
  );
  assert.doesNotMatch(setValueSource, /for class_name in/);
  assert.match(setValueSource, /nonlocal element_id/);
  assert.match(setValueSource, /element_id = await find_target\(\)/);
  assert.match(
    setValueSource,
    /element\/\{element_id\}\/clear[\s\S]*element_id = await find_target\(\)[\s\S]*return/
  );
  const clearStart = setValueSource.indexOf('async def clear_value():');
  const clearEnd = setValueSource.indexOf('\n            attempts = []', clearStart);
  assert.doesNotMatch(setValueSource.slice(clearStart, clearEnd), /client\.click/);
  assert.match(setValueSource, /payload\.get\("clearBeforeSet", True\)/);
  assert.match(setValueSource, /\{"value": \[text\]\}/);
  assert.doesNotMatch(setValueSource, /\{"value": list\(text\)\}/);
  assert.match(
    setValueSource,
    /else:\s+# send_keys targets[\s\S]*await client\.click\(element_id, session_id=session_id\)[\s\S]*await client\.send_keys\(text, session_id=session_id\)/
  );
  assert.match(setValueSource, /actual == text/);
  assert.match(
    bridgeSource,
    /executionPayload\.expectedBundleId[\s\S]*runnerState\.sessionTarget === sessionTarget/,
    'indexed entry must not reuse a WDA session bound to another foreground app'
  );
  assert.match(
    bridgeSource,
    /AGLIT_IOS_WDA_TIMEOUT_MS \|\| '15000'/,
    'physical WDA startup must use a bounded request that can safely defer'
  );
  assert.match(
    bridgeSource,
    /Math\.min\([\s\S]*Math\.max\([\s\S]*configuredWdaTimeoutMs[\s\S]*15000[\s\S]*\)[\s\S]*30000[\s\S]*\)/,
    'physical WDA startup must remain bounded even when a host override is stale'
  );
  assert.match(bridgeSource, /Promise\.race\(\[/);
  assert.match(bridgeSource, /pending: true/);
  assert.match(bridgeSource, /if \(!ready\.pending\) await stopWdaRunner/);
});

test('WebView selector taps use the logical element rect instead of XCTest hosted-view scaling', () => {
  const tapStart = bridgeSource.indexOf('if action == "tap":');
  const tapEnd = bridgeSource.indexOf('\n        elif action == "longPress":', tapStart);
  const tapSource = bridgeSource.slice(tapStart, tapEnd);

  assert.match(tapSource, /element\/\{element_id\}\/rect/);
  assert.match(tapSource, /rect\["x"\] \+ rect\["width"\] \/ 2/);
  assert.match(tapSource, /rect\["y"\] \+ rect\["height"\] \/ 2/);
  assert.match(tapSource, /f"\/session\/\{session_id\}\/wda\/tap"/);
  assert.ok(
    tapSource.indexOf('/rect') < tapSource.indexOf('client.click(element_id'),
    'logical rect coordinate tap must be attempted before element-click fallback'
  );
});

test('screenshot capture preserves time for the working tunneled DVT fallback', () => {
  assert.match(bridgeSource, /timeoutMs: Math\.min\(deadline\.remaining\(\), 3000\)/);
  assert.match(bridgeSource, /timeoutMs: Math\.min\(deadline\.remaining\(\), 4000\)/);
  assert.match(bridgeSource, /\['developer', 'dvt', 'screenshot', '--tunnel', udid, outputPath\]/);
  assert.doesNotMatch(
    bridgeSource,
    /\['developer', 'dvt', 'screenshot', outputPath, '--udid', udid\]/
  );
});

test('physical app launch closes stale SpringBoard WDA focus first', () => {
  const launchStart = bridgeSource.indexOf('async function launchAppUnlocked');
  const launchEnd = bridgeSource.indexOf('\nasync function launchApp(', launchStart);
  const launchSource = bridgeSource.slice(launchStart, launchEnd);

  assert.match(launchSource, /const staleWdaRunner = wdaRunnerByUdid\.get\(udid\)/);
  assert.match(launchSource, /stopWdaRunner\(udid, staleWdaRunner\)/);
  assert.ok(
    launchSource.indexOf('stopWdaRunner(udid, staleWdaRunner)') <
      launchSource.indexOf('if (payloadUrl)'),
    'stale WDA focus must be released before either launch backend runs'
  );
});
