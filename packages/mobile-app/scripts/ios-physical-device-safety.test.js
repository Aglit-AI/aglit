const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { listPhysicalIosDevices, selectPhysicalIosDevice } = require('./ios-physical-device-safety');

const packageRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(packageRoot, '..', '..');

test('all default iOS scripts are Metro-only or use the physical-device runner', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
  for (const name of ['start', 'dev', 'dev:prod', 'dev:client', 'dev:go']) {
    assert.match(pkg.scripts[name], /start-expo\.js .*--skip-build/);
  }
  for (const name of [
    'build:ios',
    'ios',
    'ios:device',
    'ios:device:physical',
    'ios:device:native',
  ]) {
    assert.match(pkg.scripts[name], /run-ios-device\.js/);
    assert.doesNotMatch(pkg.scripts[name], /expo run:ios/);
  }
});

test('physical iOS scripts resolve the managed host bridge instead of pinning a stale address', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
  assert.doesNotMatch(pkg.scripts['dev:physical-ios'], /192\.168\.64\.1/);
  assert.doesNotMatch(pkg.scripts['ios:device:physical'], /192\.168\.64\.1/);

  const source = fs.readFileSync(path.join(__dirname, 'run-ios-device.js'), 'utf8');
  assert.match(source, /readManagedHostIosBridgeUrl\(\)/);
  assert.match(source, /getBridgeAdjacentIPv4Address\(\)/);
  assert.doesNotMatch(source, /defaultIphoneReachableHost/);
  assert.match(
    source,
    /\.\.\.\(HOST_IOS_METRO_PROXY_BIND \? \{ listenHost: HOST_IOS_METRO_PROXY_BIND \} : \{\}\)/
  );
});

test('root mobile dev aliases and orchestrators are Metro-only', () => {
  const rootPackage = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  for (const name of ['dev:mobile', 'dev:mobile-sim']) {
    assert.match(rootPackage.scripts[name], /AGLIT_DEV_BOOT_MOBILE_SIMULATOR=0/);
  }
  const watchSource = fs.readFileSync(path.join(repoRoot, 'scripts/dev/dev-watch.js'), 'utf8');
  assert.doesNotMatch(watchSource, /BOOT_MOBILE_SIMULATOR/);
  assert.match(watchSource, /'dev:metro-only'/);
});

test('the Metro entry point contains no iOS simulator command path', () => {
  const source = fs.readFileSync(path.join(__dirname, 'start-expo.js'), 'utf8');
  assert.doesNotMatch(source, /xcrun\s+simctl/);
  assert.doesNotMatch(source, /open\s+-a\s+Simulator/);
  assert.doesNotMatch(source, /expo\s+run:ios/);
  assert.match(source, /\['ignore', 'pipe', 'inherit'\]/);
  assert.match(source, /child\.stdout\.pipe\(process\.stdout\)/);
});

test('the physical iPhone launch bypasses Metro manifests that advertise localhost', () => {
  const source = fs.readFileSync(path.join(__dirname, 'run-ios-device.js'), 'utf8');
  const appDelegate = fs.readFileSync(
    path.join(packageRoot, 'ios', 'AglitAI', 'AppDelegate.swift'),
    'utf8'
  );
  assert.match(source, /hostBridgeDevClientServerUrl/);
  assert.match(source, /\.expo\/\.virtual-metro-entry\.bundle/);
  assert.match(source, /transform\.routerRoot', 'app'/);
  assert.match(appDelegate, /if AglitAIInitialDevClientURL\(\) != nil \{\s*return bundleURL\(\)/);
  assert.match(appDelegate, /return bridge\.bundleURL \?\? bundleURL\(\)/);
});

test('a fresh iPhone launch URL takes precedence over the embedded development URL', () => {
  const appDelegate = fs.readFileSync(
    path.join(packageRoot, 'ios', 'AglitAI', 'AppDelegate.swift'),
    'utf8'
  );
  const start = appDelegate.indexOf('private func AglitAIInitialDevClientURL()');
  const launchArguments = appDelegate.indexOf(
    'let arguments = ProcessInfo.processInfo.arguments',
    start
  );
  const embeddedURL = appDelegate.indexOf(
    'if let generatedURLString = AglitAIDevServerURLString',
    start
  );
  assert.ok(start >= 0 && launchArguments > start && embeddedURL > launchArguments);
  assert.match(appDelegate.slice(launchArguments, embeddedURL), /argument == "initialUrl"/);
});

test('physical-device dev tooling safely handles tunneled IPv6 inspector URLs', () => {
  const expoPatch = fs.readFileSync(
    path.join(repoRoot, 'patches', 'expo-dev-launcher@6.0.21.patch'),
    'utf8'
  );
  const reactNativePatch = fs.readFileSync(
    path.join(repoRoot, 'patches', 'react-native-hermes-thread@0.81.5.patch'),
    'utf8'
  );

  assert.match(expoPatch, /host\.contains\(":"\)/);
  assert.match(expoPatch, /ws:\/\/127\.0\.0\.1:8081\/inspector\/network/);
  assert.match(reactNativePatch, /\[host containsString:@":"\]/);
  assert.match(reactNativePatch, /stringWithFormat:@"\[%@\]", host/);
});

test('mobile setup documentation never instructs developers to launch an iOS simulator', () => {
  const readme = fs.readFileSync(path.join(packageRoot, 'README.md'), 'utf8');
  assert.doesNotMatch(readme, /expo\s+run:ios/);
  assert.doesNotMatch(readme, /--simulator/);
  assert.match(readme, /physical-device-only runner/);
});

test('device overrides must match a connected physical iPhone', () => {
  const physical = {
    identifier: 'physical-udid',
    hardwareProperties: { platform: 'iOS', udid: 'physical-udid' },
    connectionProperties: { pairingState: 'paired' },
    deviceProperties: { name: 'Dev Box iPhone' },
  };
  const nonIos = {
    identifier: 'mac-id',
    hardwareProperties: { platform: 'macOS', udid: 'mac-id' },
    connectionProperties: { pairingState: 'paired' },
  };

  assert.deepEqual(listPhysicalIosDevices([physical, nonIos]), [physical]);
  assert.equal(selectPhysicalIosDevice([physical], 'Dev Box iPhone'), physical);
  assert.throws(
    () => selectPhysicalIosDevice([physical], 'platform=iOS Simulator,name=iPhone 17'),
    /Simulator destinations are forbidden/
  );
  assert.throws(
    () => selectPhysicalIosDevice([physical], 'unknown-udid'),
    /not a connected physical iPhone/
  );
});
