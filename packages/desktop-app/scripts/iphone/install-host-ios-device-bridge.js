#!/usr/bin/env node

/**
 * Install the host-side iPhone bridge as a macOS LaunchAgent.
 *
 * Run this on the physical macOS host that owns the USB iPhone. Tart guests
 * can then reach the bridge over the explicitly configured host-only interface.
 */

const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

const label = process.env.AGLIT_HOST_IOS_BRIDGE_LABEL || 'ai.aglit.host-ios-bridge';
const watchdogLabel = process.env.AGLIT_HOST_IOS_WATCHDOG_LABEL || 'ai.aglit.host-ios-watchdog';
const tunneldLabel = process.env.AGLIT_HOST_IOS_TUNNELD_LABEL || 'ai.aglit.ios-tunneld';
const tunneldHost = process.env.AGLIT_HOST_IOS_TUNNELD_HOST || '127.0.0.1';
const tunneldPort = process.env.AGLIT_HOST_IOS_TUNNELD_PORT || '49151';
const tunneldProtocol = process.env.AGLIT_HOST_IOS_TUNNELD_PROTOCOL || 'tcp';
const simulatorsOnly = process.argv.includes('--simulators-only');
const bindHost = process.env.AGLIT_HOST_IOS_BRIDGE_BIND || (simulatorsOnly ? '127.0.0.1' : '192.168.64.1');
const port = process.env.AGLIT_HOST_IOS_BRIDGE_PORT || '51873';
const bridgeToken = process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN ||
  (simulatorsOnly ? require('node:crypto').randomBytes(32).toString('hex') : '');
const simulatorGuestAddress = process.env.AGLIT_HOST_IOS_BRIDGE_GUEST_ADDRESS || '';
const simulatorAllowedUdids = process.env.AGLIT_IOS_SIMULATOR_ALLOWED_UDIDS || '';
const videoCaptureBindings =
  argumentValue('--capture-bindings-json') ||
  process.env.AGLIT_IOS_VIDEO_CAPTURE_BINDINGS_JSON ||
  '';
const watchdogDevicesJson = process.env.AGLIT_HOST_IOS_WATCHDOG_IOS_DEVICES_JSON || '[]';
const watchdogIntervalMs = process.env.AGLIT_HOST_IOS_WATCHDOG_INTERVAL_MS || '30000';
const watchdogBundleId = process.env.AGLIT_HOST_IOS_WATCHDOG_BUNDLE_ID || '';
const iosDevicePasscode = process.env.AGLIT_IOS_DEVICE_PASSCODE || '';
const allowNonPreservingInstallFallback =
  process.env.AGLIT_IOS_ALLOW_NON_PRESERVING_INSTALL_FALLBACK === '1';
// XCTest startup uses iosWdaRunnerTimeoutMs. Individual actions should fail and
// recycle their WDA session promptly so one bad request cannot monopolize the
// physical iPhone action gate or exceed the user-facing tool soft-timeout.
const iosWdaTimeoutMs = process.env.AGLIT_IOS_WDA_TIMEOUT_MS || '15000';
// Bound readiness only. Keep a healthy XCTest process available across idle periods.
const iosWdaRunnerTimeoutMs = process.env.AGLIT_IOS_WDA_RUNNER_TIMEOUT_MS || '60000';
const iosHidTimeoutMs = process.env.AGLIT_IOS_HID_TIMEOUT_MS || '6000';
const iosFallbackInstallTimeoutMs = process.env.AGLIT_IOS_FALLBACK_INSTALL_TIMEOUT_MS || '180000';
const homeDir = os.homedir();
const supportDir = path.join(
  homeDir,
  'Library',
  'Application Support',
  'Aglit AI',
  'host-ios-bridge'
);
const launchAgentsDir = path.join(homeDir, 'Library', 'LaunchAgents');
const logsDir = path.join(homeDir, 'Library', 'Logs', 'Aglit AI');
const bridgeSource = path.join(__dirname, 'host-ios-device-bridge.js');
const simulatorSource = path.join(__dirname, 'host-ios-simulators.js');
const controlEventsSource = path.join(__dirname, 'host-device-control-events.cjs');
const watchdogSource = path.join(__dirname, 'host-ios-device-watchdog.js');
const reliabilitySource = path.join(__dirname, 'iphone-bridge-reliability.js');
const appiumClientSource = path.join(__dirname, 'appium-mcp-client.js');
const appiumSecureServerSource = path.join(__dirname, 'appium-secure-server.mjs');
const appiumBackendSource = path.join(__dirname, 'appium-iphone-backend.js');
const discoverySource = path.join(__dirname, 'iphone-usb-discovery.swift');
const videoSource = path.join(__dirname, 'iphone-video-source.js');
const videoCaptureSource = path.join(__dirname, 'iphone-video-capture.swift');
const videoLauncherSource = path.join(__dirname, 'iphone-video-launcher.swift');
const captureSigningIdentity =
  argumentValue('--capture-signing-identity') || process.env.AGLIT_IOS_VIDEO_SIGNING_IDENTITY || '';
const captureSigningKeychain = argumentValue('--capture-signing-keychain') || '';
const videoCaptureInfo = path.join(__dirname, 'iphone-video-capture-info.plist');
const videoContractSource = path.join(__dirname, 'host-ios-bridge-contract.js');
const bridgeTarget = path.join(supportDir, 'host-ios-device-bridge.js');
const watchdogTarget = path.join(supportDir, 'host-ios-device-watchdog.js');
const reliabilityTarget = path.join(supportDir, 'iphone-bridge-reliability.js');
const appiumClientTarget = path.join(supportDir, 'appium-mcp-client.js');
const appiumBackendTarget = path.join(supportDir, 'appium-iphone-backend.js');
const appiumMcpVersion = '1.92.2';
const plistPath = path.join(launchAgentsDir, `${label}.plist`);
const watchdogPlistPath = path.join(launchAgentsDir, `${watchdogLabel}.plist`);
const tunneldPlistPath = path.join('/Library/LaunchDaemons', `${tunneldLabel}.plist`);
const nodeBin =
  process.env.AGLIT_HOST_IOS_NODE_BIN ||
  (fs.existsSync('/opt/homebrew/bin/node') ? '/opt/homebrew/bin/node' : process.execPath);
const pymobiledevice3Bin =
  process.env.PYMOBILEDEVICE3_BIN ||
  (fs.existsSync('/opt/aglit-ios-tools/venv/bin/pymobiledevice3')
    ? '/opt/aglit-ios-tools/venv/bin/pymobiledevice3'
    : fs.existsSync('/opt/homebrew/bin/pymobiledevice3')
      ? '/opt/homebrew/bin/pymobiledevice3'
      : 'pymobiledevice3');
const ideviceinstallerBin =
  process.env.IDEVICEINSTALLER_BIN ||
  (fs.existsSync('/opt/homebrew/bin/ideviceinstaller')
    ? '/opt/homebrew/bin/ideviceinstaller'
    : 'ideviceinstaller');
const envPath =
  process.env.AGLIT_HOST_IOS_BRIDGE_PATH ||
  '/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';

function xmlEscape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function launchctl(args, options = {}) {
  return spawnSync('/bin/launchctl', args, {
    encoding: 'utf8',
    stdio: options.quiet ? 'pipe' : 'inherit',
  });
}

function requiredRuntimeSources() {
  return [
    bridgeSource,
    simulatorSource,
    controlEventsSource,
    watchdogSource,
    reliabilitySource,
    appiumClientSource,
    appiumSecureServerSource,
    appiumBackendSource,
    videoSource,
    discoverySource,
    videoCaptureSource,
    videoLauncherSource,
    videoCaptureInfo,
    videoContractSource,
  ];
}

function ensureAppiumMcpInstalled() {
  const manifestPath = path.join(supportDir, 'node_modules', 'appium-mcp', 'package.json');
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.version === appiumMcpVersion) return;
  } catch {
    // Install the pinned upstream driver below.
  }
  const npmBin = fs.existsSync('/opt/homebrew/bin/npm') ? '/opt/homebrew/bin/npm' : 'npm';
  execFileSync(
    npmBin,
    ['install', '--prefix', supportDir, '--no-save', `appium-mcp@${appiumMcpVersion}`],
    { stdio: 'inherit', env: { ...process.env, PATH: envPath } }
  );
}

function parseCaptureBindings(raw) {
  if (!raw) return null;
  const bindings = JSON.parse(raw);
  if (
    !bindings ||
    typeof bindings !== 'object' ||
    Array.isArray(bindings) ||
    Object.keys(bindings).length === 0
  )
    throw new Error('Invalid host capture bindings');
  const normalized = new Set();
  const captures = new Set();
  for (const [udid, capture] of Object.entries(bindings)) {
    const key = udid.replaceAll('-', '').toLowerCase();
    if (
      !/^[0-9a-f]+$/.test(key) ||
      ![24, 40].includes(key.length) ||
      typeof capture !== 'string' ||
      !capture.trim() ||
      capture.length > 512 ||
      /[\u0000-\u001f\u007f]/.test(capture) ||
      normalized.has(key) ||
      captures.has(capture)
    ) {
      throw new Error('Invalid or ambiguous host capture binding');
    }
    normalized.add(key);
    captures.add(capture);
  }
  return bindings;
}

function verifyVideoCandidate(directory) {
  const launcher = path.join(directory, 'iphone-video-capture');
  let team = null;
  for (const [target, identifier] of [
    [launcher, 'ai.aglit.iphone-video-launcher'],
    [path.join(directory, 'Aglit iPhone Video.app'), 'ai.aglit.iphone-video-capture'],
  ]) {
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', target], { stdio: 'inherit' });
    const details = spawnSync('/usr/bin/codesign', ['-d', '--verbose=4', target], {
      encoding: 'utf8',
    });
    const actualTeam = details.stderr?.match(/^TeamIdentifier=([A-Z0-9]+)$/m)?.[1];
    if (
      details.status !== 0 ||
      !actualTeam ||
      !details.stderr.split('\n').includes('Identifier=' + identifier) ||
      (team && actualTeam !== team)
    ) {
      throw new Error(
        'Capture candidate requires matching non-ad-hoc signed app and launcher identities'
      );
    }
    team = actualTeam;
  }
  const result = spawnSync(launcher, ['--check-capture-permission'], {
    encoding: 'utf8',
    timeout: 20_000,
  });
  if (result.status !== 0 || result.stdout?.trim() !== 'USB display capture permission granted') {
    throw new Error('Candidate capture permission is not ready; serving bridge unchanged.');
  }
  return team;
}

const fileHash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function videoBuildContract() {
  const bindings = parseCaptureBindings(videoCaptureBindings) || {};
  return {
    version: 1,
    sources: Object.fromEntries(
      [videoSource, videoCaptureSource, videoLauncherSource, videoCaptureInfo].map(file => [
        path.basename(file),
        fileHash(file),
      ])
    ),
    bindings: Object.fromEntries(Object.entries(bindings).sort(([a], [b]) => a.localeCompare(b))),
  };
}

function verifyVideoBuildContract(directory) {
  const contract = JSON.parse(
    execFileSync(
      '/usr/bin/plutil',
      [
        '-extract',
        'AglitCaptureBuildContract',
        'json',
        '-o',
        '-',
        path.join(directory, 'Aglit iPhone Video.app', 'Contents', 'Info.plist'),
      ],
      { encoding: 'utf8' }
    )
  );
  assertVideoBuildContract(contract, directory);
}

function assertVideoBuildContract(contract, directory) {
  const { launcherSha256, ...recorded } = contract;
  if (
    !isDeepStrictEqual(recorded, videoBuildContract()) ||
    launcherSha256 !== fileHash(path.join(directory, 'iphone-video-capture'))
  ) {
    throw new Error('Signed capture contract differs from current sources, bindings, or launcher');
  }
}

function installSignedVideoRuntime(
  candidate,
  destination,
  verify = verifyVideoCandidate,
  verifyContract = verifyVideoBuildContract
) {
  if (!path.isAbsolute(candidate) || !fs.statSync(candidate).isDirectory()) {
    throw new Error('Signed capture candidate must be an existing absolute directory');
  }
  const expectedTeam = verify(destination);
  const stage = fs.mkdtempSync(path.join(destination, '.signed-video-upgrade-'));
  const names = ['iphone-video-capture', 'Aglit iPhone Video.app'];
  const moved = [];
  const installed = [];
  let cleanup = true;
  try {
    for (const name of names)
      fs.cpSync(path.join(candidate, name), path.join(stage, name), {
        recursive: true,
        dereference: true,
      });
    if (verify(stage) !== expectedTeam)
      throw new Error('Signed capture candidate changes signing team');
    verifyContract(stage);
    for (const name of names) {
      fs.renameSync(path.join(destination, name), path.join(stage, 'previous-' + name));
      moved.push(name);
      fs.renameSync(path.join(stage, name), path.join(destination, name));
      installed.push(name);
    }
  } catch (error) {
    try {
      for (const name of installed.reverse())
        fs.rmSync(path.join(destination, name), { recursive: true, force: true });
      for (const name of moved.reverse())
        fs.renameSync(path.join(stage, 'previous-' + name), path.join(destination, name));
    } catch (rollbackError) {
      cleanup = false; // Preserve the old native artifacts if restoring their paths fails.
      throw new AggregateError(
        [error, rollbackError],
        'Capture upgrade rollback failed; previous artifacts retained'
      );
    }
    throw error;
  } finally {
    if (cleanup) fs.rmSync(stage, { recursive: true, force: true });
  }
}

// Add a missing helper only. Publishing one symlink is atomic and cannot
// replace an existing helper, including a dangling symlink or concurrent install.
// The bridge, adapter, LaunchAgents, Appium, and proxy state are never modified.
function installVideoCandidate(candidate, destination, verify = verifyVideoCandidate) {
  if (!path.isAbsolute(candidate) || !fs.statSync(candidate).isDirectory()) {
    throw new Error('Capture candidate must be an existing absolute directory');
  }
  const target = path.join(destination, 'iphone-video-capture');
  try {
    fs.lstatSync(target);
    throw new Error('Existing capture helper must be preserved; additive installation refused');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const installedAdapter = fs.readFileSync(
    path.join(destination, 'iphone-video-source.js'),
    'utf8'
  );
  if (installedAdapter !== fs.readFileSync(videoSource, 'utf8')) {
    throw new Error('Installed video adapter differs; additive installation refused');
  }
  const stage = fs.mkdtempSync(path.join(destination, '.signed-video-'));
  try {
    for (const name of ['iphone-video-capture', 'Aglit iPhone Video.app']) {
      fs.cpSync(path.join(candidate, name), path.join(stage, name), {
        recursive: true,
        dereference: true,
      });
    }
    verify(stage);
    fs.symlinkSync(path.join(stage, 'iphone-video-capture'), target);
    return target;
  } catch (error) {
    fs.rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}

function buildVideoRuntime(destination) {
  const signedBindings = parseCaptureBindings(videoCaptureBindings);
  for (const source of requiredRuntimeSources()) {
    if (!fs.existsSync(source)) {
      throw new Error(`Missing bridge runtime source: ${source}`);
    }
  }
  // Ad-hoc compiler identities change per build and cannot preserve a managed
  // Camera grant. Require an explicitly configured signing identity.
  if (!captureSigningIdentity || captureSigningIdentity === '-') {
    throw new Error(
      'Set AGLIT_IOS_VIDEO_SIGNING_IDENTITY to the managed Developer ID signing identity before installing capture.'
    );
  }
  if (
    captureSigningKeychain &&
    (!path.isAbsolute(captureSigningKeychain) || !fs.statSync(captureSigningKeychain).isFile())
  ) {
    throw new Error('--capture-signing-keychain requires an existing absolute keychain file.');
  }
  fs.mkdirSync(destination, { recursive: true });
  const videoTarget = path.join(destination, 'iphone-video-capture');
  const appTarget = path.join(destination, 'Aglit iPhone Video.app');
  const stage = fs.mkdtempSync(path.join(destination, '.video-candidate-'));
  const appCandidate = path.join(stage, 'Aglit iPhone Video.app');
  const contents = path.join(appCandidate, 'Contents');
  const executable = path.join(contents, 'MacOS', 'iphone-video-capture');
  const launcherCandidate = path.join(stage, 'iphone-video-capture');
  try {
    fs.mkdirSync(path.dirname(executable), { recursive: true });
    fs.copyFileSync(videoCaptureInfo, path.join(contents, 'Info.plist'));
    if (signedBindings) {
      execFileSync(
        '/usr/bin/plutil',
        [
          '-insert',
          'AglitCaptureBindings',
          '-json',
          JSON.stringify(signedBindings),
          path.join(contents, 'Info.plist'),
        ],
        { stdio: 'inherit' }
      );
    }
    execFileSync('/usr/bin/xcrun', ['swiftc', '-O', videoCaptureSource, '-o', executable], {
      stdio: 'inherit',
      timeout: 120_000,
    });
    execFileSync('/usr/bin/xcrun', ['swiftc', '-O', videoLauncherSource, '-o', launcherCandidate], {
      stdio: 'inherit',
      timeout: 120_000,
    });
    for (const [target, identifier] of [
      [launcherCandidate, 'ai.aglit.iphone-video-launcher'],
      [appCandidate, 'ai.aglit.iphone-video-capture'],
    ]) {
      if (target === appCandidate) {
        execFileSync(
          '/usr/bin/plutil',
          [
            '-insert',
            'AglitCaptureBuildContract',
            '-json',
            JSON.stringify({
              ...videoBuildContract(),
              launcherSha256: fileHash(launcherCandidate),
            }),
            path.join(contents, 'Info.plist'),
          ],
          { stdio: 'inherit' }
        );
      }
      execFileSync(
        '/usr/bin/codesign',
        [
          '--force',
          '--sign',
          captureSigningIdentity,
          ...(captureSigningKeychain ? ['--keychain', captureSigningKeychain] : []),
          '--identifier',
          identifier,
          '--timestamp',
          target,
        ],
        { stdio: 'inherit', timeout: 60_000 }
      );
      execFileSync('/usr/bin/codesign', ['--verify', '--strict', target], { stdio: 'inherit' });
    }
    // Keep the prior app until compilation and signing succeed.
    const previousApp = path.join(stage, 'previous.app');
    if (fs.existsSync(appTarget)) fs.renameSync(appTarget, previousApp);
    try {
      fs.renameSync(appCandidate, appTarget);
      fs.renameSync(launcherCandidate, videoTarget);
    } catch (error) {
      fs.rmSync(appTarget, { recursive: true, force: true });
      if (fs.existsSync(previousApp)) fs.renameSync(previousApp, appTarget);
      throw error;
    }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function assertCompatiblePreservedVideoRuntime(destination, adapterSource = videoSource) {
  const installedAdapter = path.join(destination, 'iphone-video-source.js');
  const installedCapture = path.join(destination, 'iphone-video-capture');
  fs.accessSync(installedCapture, fs.constants.X_OK);
  // Runtime-only updates retain the complete installed adapter/native pair.
  // A changed adapter contract requires the normal signed native installation.
  const executableLines = source =>
    source
      .split(/\r?\n/)
      .filter(line => !line.trim().startsWith('//'))
      .map(line => line.trim())
      .join('\n');
  if (
    executableLines(fs.readFileSync(installedAdapter, 'utf8')) !==
    executableLines(fs.readFileSync(adapterSource, 'utf8'))
  ) {
    throw new Error(
      'Installed iPhone video adapter differs from the new runtime contract; a full signed capture installation is required.'
    );
  }
}

function installRuntimeFiles({ preserveVideoRuntime = false } = {}) {
  if (simulatorsOnly) {
    // The simulator path uses simctl/idb; it needs no USB capture binary or Appium.
    fs.copyFileSync(videoSource, path.join(supportDir, 'iphone-video-source.js'));
  } else if (preserveVideoRuntime) {
    assertCompatiblePreservedVideoRuntime(supportDir);
  } else {
    const signedCandidate = argumentValue('--signed-video-candidate');
    if (signedCandidate) installSignedVideoRuntime(signedCandidate, supportDir);
    else buildVideoRuntime(supportDir);
    fs.copyFileSync(videoSource, path.join(supportDir, 'iphone-video-source.js'));
    fs.copyFileSync(videoCaptureSource, path.join(supportDir, 'iphone-video-capture.swift'));
    fs.copyFileSync(videoCaptureInfo, path.join(supportDir, 'iphone-video-capture-info.plist'));
  }
  if (!simulatorsOnly) fs.copyFileSync(discoverySource, path.join(supportDir, 'iphone-usb-discovery.swift'));
  fs.copyFileSync(videoContractSource, path.join(supportDir, 'host-ios-bridge-contract.js'));
  fs.copyFileSync(bridgeSource, bridgeTarget);
  fs.copyFileSync(simulatorSource, path.join(supportDir, 'host-ios-simulators.js'));
  fs.copyFileSync(controlEventsSource, path.join(supportDir, 'host-device-control-events.cjs'));
  fs.chmodSync(bridgeTarget, 0o755);
  fs.copyFileSync(watchdogSource, watchdogTarget);
  fs.chmodSync(watchdogTarget, 0o755);
  fs.copyFileSync(reliabilitySource, reliabilityTarget);
  fs.chmodSync(reliabilityTarget, 0o644);
  fs.copyFileSync(appiumClientSource, appiumClientTarget);
  fs.chmodSync(appiumClientTarget, 0o755);
  fs.copyFileSync(appiumSecureServerSource, path.join(supportDir, 'appium-secure-server.mjs'));
  fs.chmodSync(path.join(supportDir, 'appium-secure-server.mjs'), 0o644);
  for (const name of ['iphone-touch-session.js', 'iphone-touch-session.py']) {
    fs.copyFileSync(path.join(__dirname, name), path.join(supportDir, name));
  }
  fs.copyFileSync(appiumBackendSource, appiumBackendTarget);
  fs.chmodSync(appiumBackendTarget, 0o644);
  if (!simulatorsOnly) ensureAppiumMcpInstalled();
}

function checkVideoPermission() {
  const launcher = path.join(supportDir, 'iphone-video-capture');
  const result = spawnSync(launcher, ['--check-capture-permission'], {
    encoding: 'utf8',
    timeout: 20_000,
  });
  if (result.status !== 0 || result.stdout?.trim() !== 'USB display capture permission granted') {
    throw new Error(
      'Bridge files are installed, but iPhone capture is NOT ready. ' +
        'Run the installed iphone-video-capture launcher with --authorize-capture ' +
        'in the host desktop session, then recheck with --check-video-readiness. ' +
        'The dedicated Aglit iPhone Video app requires Camera approval. ' +
        (result.error?.message || result.stderr?.trim() || result.stdout?.trim() || '')
    );
  }
  console.log(
    '[host-ios-device-bridge] Capture app permission verified; physical video still requires verification.'
  );
}

function updateSimulatorRuntimeOnly() {
  if (process.argv.slice(2).some(arg => arg !== '--update-simulator-runtime-only'))
    throw new Error('Simulator runtime update cannot be combined with other installation options');
  const st = fs.lstatSync(plistPath);
  if (!st.isFile() || st.uid !== process.getuid() || (st.mode & 0o077) !== 0)
    throw new Error('Existing private simulator bridge LaunchAgent required');
  const installed = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath], { encoding: 'utf8' }));
  const environment = installed.EnvironmentVariables || {};
  if (installed.Label !== label || environment.AGLIT_HOST_IOS_SIMULATORS_ONLY !== '1' ||
      !['127.0.0.1', '::1'].includes(environment.AGLIT_HOST_IOS_BRIDGE_BIND) ||
      installed.ProgramArguments?.[1] !== bridgeTarget)
    throw new Error('Update requires the existing loopback simulator-only bridge; physical bridges are excluded');
  const target = path.join(supportDir, 'host-ios-simulators.js');
  const targetStat = fs.lstatSync(target);
  if (!targetStat.isFile() || targetStat.uid !== process.getuid())
    throw new Error('Existing owned simulator module required');
  const candidate = `${target}.candidate-${process.pid}`;
  try {
    fs.writeFileSync(candidate, fs.readFileSync(simulatorSource), { mode: targetStat.mode & 0o777, flag: 'wx' });
    fs.renameSync(candidate, target);
  } finally { fs.rmSync(candidate, { force: true }); }
  const domain = `gui/${process.getuid()}`;
  const stopped = launchctl(['bootout', `${domain}/${label}`], { quiet: true });
  if (stopped.status !== 0) throw new Error('Simulator module updated; inspect original supervisor before retrying restart');
  // launchd may finish removing the old job after bootout returns.
  let removed = false;
  for (let attempt = 0; attempt < 50; attempt++) {
    if (launchctl(['print', `${domain}/${label}`], { quiet: true }).status === 113) { removed = true; break; }
    spawnSync('/bin/sleep', ['0.1']);
  }
  if (!removed) throw new Error('Original simulator bridge is still stopping; inspect it before bootstrap');
  const restarted = launchctl(['bootstrap', domain, plistPath], { quiet: true });
  if (restarted.status !== 0) throw new Error('Simulator module updated; original LaunchAgent bootstrap requires recovery: ' +
    (restarted.stderr || restarted.stdout || restarted.status));
  console.log('[host-ios-device-bridge] Updated simulator input module; LaunchAgent, credentials and physical-device runtime preserved');
}

function updateRuntimeOnly() {
  if (!fs.existsSync(plistPath)) {
    throw new Error(`Existing host bridge LaunchAgent is missing: ${plistPath}`);
  }
  installRuntimeFiles({ preserveVideoRuntime: true });
  const kickstart = launchctl(['kickstart', '-k', `gui/${process.getuid()}/${label}`], {
    quiet: true,
  });
  if (kickstart.status !== 0) {
    throw new Error(kickstart.stderr || kickstart.stdout || 'host bridge kickstart failed');
  }
  console.log(
    '[host-ios-device-bridge] Existing compatible capture runtime preserved; capture readiness was not revalidated.'
  );
  console.log(
    `[host-ios-device-bridge] Updated runtime for ${label}; LaunchAgent settings preserved`
  );
}

function argumentValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] || '' : '';
}

function updateRemoteHost(targetHost) {
  const remoteDir = `/tmp/aglit-host-ios-bridge-update-${Date.now()}`;
  const sources = [__filename, ...requiredRuntimeSources()];
  const run = (command, args) => {
    const result = spawnSync(command, args, { encoding: 'utf8', stdio: 'inherit' });
    if (result.status !== 0) {
      throw new Error(`${command} failed while updating ${targetHost}`);
    }
  };
  run('/usr/bin/ssh', [targetHost, '/bin/mkdir', '-p', remoteDir]);
  try {
    run('/usr/bin/scp', [...sources, `${targetHost}:${remoteDir}/`]);
    run('/usr/bin/ssh', [
      targetHost,
      '/opt/homebrew/bin/node',
      `${remoteDir}/${path.basename(__filename)}`,
      ...(argumentValue('--build-video-only')
        ? [
            '--build-video-only',
            "'" + argumentValue('--build-video-only').replaceAll("'", "'\\''") + "'",
          ]
        : ['--update-runtime-only']),
      ...(videoCaptureBindings
        ? ['--capture-bindings-json', "'" + videoCaptureBindings.replaceAll("'", "'\\''") + "'"]
        : []),
      ...(captureSigningKeychain
        ? [
            '--capture-signing-keychain',
            "'" + captureSigningKeychain.replaceAll("'", "'\\''") + "'",
          ]
        : []),
      ...(captureSigningIdentity
        ? [
            '--capture-signing-identity',
            "'" + captureSigningIdentity.replaceAll("'", "'\\''") + "'",
          ]
        : []),
    ]);
  } finally {
    spawnSync('/usr/bin/ssh', [targetHost, '/bin/rm', '-rf', remoteDir], {
      encoding: 'utf8',
      stdio: 'ignore',
    });
  }
}

function buildTunneldLaunchDaemonPlist({
  label: daemonLabel = tunneldLabel,
  host = tunneldHost,
  port = tunneldPort,
  protocol = tunneldProtocol,
  executable = pymobiledevice3Bin,
  pathValue = envPath,
} = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(daemonLabel)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(executable)}</string>
    <string>remote</string>
    <string>tunneld</string>
    <string>--host</string>
    <string>${xmlEscape(host)}</string>
    <string>--port</string>
    <string>${xmlEscape(port)}</string>
    <string>--protocol</string>
    <string>${xmlEscape(protocol)}</string>
    <!-- Use usbmux for physical USB. CDC-NCM/Bonjour discovery can block the tunnel event loop. -->
    <string>--no-usb</string>
    <string>--no-wifi</string>
    <string>--no-mobdev2</string>
    <string>--usbmux</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <!-- Device input depends on this HTTP service responding within interactive deadlines. -->
  <string>Interactive</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>/var/root</string>
    <key>PATH</key>
    <string>${xmlEscape(pathValue)}</string>
  </dict>
  <key>StandardOutPath</key>
  <string>/var/log/aglit-ios-tunneld.log</string>
  <key>StandardErrorPath</key>
  <string>/var/log/aglit-ios-tunneld.err.log</string>
</dict>
</plist>
`;
}

function installTunneldLaunchDaemon() {
  if (process.getuid?.() !== 0) {
    throw new Error(
      'Installing the iOS tunneld LaunchDaemon requires root. Re-run with: sudo node install-host-ios-device-bridge.js --install-tunneld'
    );
  }
  if (!fs.existsSync(pymobiledevice3Bin)) {
    throw new Error(`pymobiledevice3 is unavailable at ${pymobiledevice3Bin}`);
  }

  const tunneldPlist = buildTunneldLaunchDaemonPlist();

  fs.writeFileSync(tunneldPlistPath, tunneldPlist, { encoding: 'utf8', mode: 0o644 });
  fs.chownSync(tunneldPlistPath, 0, 0);
  fs.chmodSync(tunneldPlistPath, 0o644);
  execFileSync('/usr/bin/plutil', ['-lint', tunneldPlistPath], { stdio: 'inherit' });

  launchctl(['bootout', `system/${tunneldLabel}`], { quiet: true });
  const bootstrap = launchctl(['bootstrap', 'system', tunneldPlistPath], { quiet: true });
  if (
    bootstrap.status !== 0 &&
    !`${bootstrap.stderr || ''}`.includes('Service is already loaded')
  ) {
    throw new Error(bootstrap.stderr || bootstrap.stdout || 'system launchctl bootstrap failed');
  }
  launchctl(['enable', `system/${tunneldLabel}`], { quiet: true });
  const kickstart = launchctl(['kickstart', '-k', `system/${tunneldLabel}`], { quiet: true });
  if (kickstart.status !== 0) {
    throw new Error(kickstart.stderr || kickstart.stdout || 'system launchctl kickstart failed');
  }

  console.log(`[host-ios-device-bridge] Installed root tunneld service ${tunneldLabel}`);
  console.log(`[host-ios-device-bridge] Tunneld: http://${tunneldHost}:${tunneldPort}`);
}

function main() {
  if (simulatorsOnly && process.argv.slice(2).some(arg => arg.startsWith('--') && arg !== '--simulators-only'))
    throw new Error('Simulator-only setup cannot be combined with physical bridge installation or update options');
  if (process.platform !== 'darwin') {
    throw new Error('install-host-ios-device-bridge.js only supports macOS hosts.');
  }
  if (process.argv.includes('--check-video-readiness')) {
    checkVideoPermission();
    return;
  }
  if (process.argv.includes('--install-tunneld')) {
    installTunneldLaunchDaemon();
    return;
  }
  if (process.argv.includes('--install-video-only')) {
    if (argumentValue('--target-host')) {
      throw new Error('--install-video-only must run explicitly on the physical host');
    }
    const target = installVideoCandidate(argumentValue('--install-video-only'), supportDir);
    console.log(
      `[host-ios-device-bridge] Added verified capture helper: ${target}; bridge not restarted`
    );
    return;
  }
  const targetHost = argumentValue('--target-host');
  if (targetHost) {
    updateRemoteHost(targetHost);
    return;
  }
  if (process.argv.includes('--build-video-only')) {
    const destination = argumentValue('--build-video-only');
    if (!path.isAbsolute(destination) || fs.existsSync(destination)) {
      throw new Error('--build-video-only requires a new absolute output directory.');
    }
    buildVideoRuntime(destination);
    console.log(
      `[host-ios-device-bridge] Built capture candidate: ${destination}; serving runtime unchanged`
    );
    return;
  }
  if (process.argv.includes('--update-simulator-runtime-only')) {
    updateSimulatorRuntimeOnly();
    return;
  }
  if (process.argv.includes('--update-runtime-only')) {
    updateRuntimeOnly();
    return;
  }
  if (simulatorGuestAddress && !simulatorsOnly) throw new Error('Guest simulator scope requires simulator-only setup');
  if (simulatorsOnly) {
    const guestScope = require(simulatorSource).simulatorGuestScope({
      bind: bindHost, guest: simulatorGuestAddress, token: bridgeToken, simulatorIds: simulatorAllowedUdids,
    });
    if ((!guestScope && !['127.0.0.1', '::1'].includes(bindHost)) || fs.existsSync(plistPath) || fs.existsSync(bridgeTarget)) {
      throw new Error('Simulator-only setup requires loopback or the exact original guest, with no existing Host bridge.');
    }
  }
  if (!fs.existsSync(bridgeSource)) {
    throw new Error(`Missing bridge source: ${bridgeSource}`);
  }
  if (!fs.existsSync(watchdogSource)) {
    throw new Error(`Missing watchdog source: ${watchdogSource}`);
  }
  if (!fs.existsSync(reliabilitySource)) {
    throw new Error(`Missing reliability helper source: ${reliabilitySource}`);
  }

  fs.mkdirSync(supportDir, { recursive: true });
  fs.mkdirSync(launchAgentsDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  installRuntimeFiles();

  const tokenEntry = bridgeToken
    ? `
    <key>AGLIT_HOST_IOS_BRIDGE_TOKEN</key>
    <string>${xmlEscape(bridgeToken)}</string>`
    : '';
  const videoBindingsEntry = videoCaptureBindings
    ? `
    <key>AGLIT_IOS_VIDEO_CAPTURE_BINDINGS_JSON</key>
    <string>${xmlEscape(videoCaptureBindings)}</string>`
    : '';
  const passcodeEntry = iosDevicePasscode
    ? `
    <key>AGLIT_IOS_DEVICE_PASSCODE</key>
    <string>${xmlEscape(iosDevicePasscode)}</string>`
    : '';
  const installFallbackEntry = allowNonPreservingInstallFallback
    ? `
    <key>AGLIT_IOS_ALLOW_NON_PRESERVING_INSTALL_FALLBACK</key>
    <string>1</string>`
    : '';
  const simulatorEntries = ['AGLIT_IOS_SIMULATOR_IDB_PATH', 'AGLIT_IOS_SIMULATOR_COMPANIONS',
    'AGLIT_HOST_IOS_BRIDGE_GUEST_ADDRESS', 'AGLIT_IOS_SIMULATOR_ALLOWED_UDIDS', 'DEVELOPER_DIR']
    .filter(key => process.env[key]).map(key => `\n    <key>${key}</key>\n    <string>${xmlEscape(process.env[key])}</string>`).join('');
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(nodeBin)}</string>
    <string>${xmlEscape(bridgeTarget)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(supportDir)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${xmlEscape(homeDir)}</string>
    <key>USER</key>
    <string>${xmlEscape(os.userInfo().username)}</string>
    <key>LOGNAME</key>
    <string>${xmlEscape(os.userInfo().username)}</string>
    <key>PATH</key>
    <string>${xmlEscape(envPath)}</string>
    <key>AGLIT_HOST_IOS_BRIDGE_BIND</key>
    <string>${xmlEscape(bindHost)}</string>
    <key>AGLIT_HOST_IOS_BRIDGE_PORT</key>
    <string>${xmlEscape(port)}</string>
    <key>PYMOBILEDEVICE3_BIN</key>
    <string>${xmlEscape(pymobiledevice3Bin)}</string>
    <key>IDEVICEINSTALLER_BIN</key>
    <string>${xmlEscape(ideviceinstallerBin)}</string>
    <key>AGLIT_IOS_WDA_TIMEOUT_MS</key>
    <string>${xmlEscape(iosWdaTimeoutMs)}</string>
    <key>AGLIT_IOS_WDA_RUNNER_TIMEOUT_MS</key>
    <string>${xmlEscape(iosWdaRunnerTimeoutMs)}</string>
    <key>AGLIT_IOS_HID_TIMEOUT_MS</key>
    <string>${xmlEscape(iosHidTimeoutMs)}</string>
    <key>AGLIT_IOS_FALLBACK_INSTALL_TIMEOUT_MS</key>
    <string>${xmlEscape(iosFallbackInstallTimeoutMs)}</string>${tokenEntry}${passcodeEntry}${installFallbackEntry}${videoBindingsEntry}${simulatorEntries}${simulatorsOnly ? '\n    <key>AGLIT_HOST_IOS_SIMULATORS_ONLY</key><string>1</string>' : ''}
  </dict>
  <key>StandardOutPath</key>
  <string>${xmlEscape(path.join(logsDir, `host-ios-bridge-${port}.log`))}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(path.join(logsDir, `host-ios-bridge-${port}.err.log`))}</string>
</dict>
</plist>
`;

  fs.writeFileSync(plistPath, plist, { encoding: 'utf8', mode: 0o600, flag: simulatorsOnly ? 'wx' : 'w' });
  execFileSync('/usr/bin/plutil', ['-lint', plistPath], { stdio: 'inherit' });

  if (simulatorsOnly) {
    fs.chmodSync(plistPath, 0o600);
    const domain = `gui/${process.getuid()}`;
    const result = launchctl(['bootstrap', domain, plistPath], { quiet: true });
    if (result.status !== 0) throw new Error(result.stderr || 'Simulator bridge bootstrap failed');
    console.log(`[host-ios-device-bridge] Installed simulator-only bridge on http://${bindHost}:${port}`);
    return;
  }

  const watchdogPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(watchdogLabel)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(nodeBin)}</string>
    <string>${xmlEscape(watchdogTarget)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(supportDir)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${xmlEscape(homeDir)}</string>
    <key>USER</key>
    <string>${xmlEscape(os.userInfo().username)}</string>
    <key>LOGNAME</key>
    <string>${xmlEscape(os.userInfo().username)}</string>
    <key>PATH</key>
    <string>${xmlEscape(envPath)}</string>
    <key>AGLIT_HOST_IOS_BRIDGE_URL</key>
    <string>${xmlEscape(`http://${bindHost}:${port}`)}</string>
    <key>AGLIT_HOST_IOS_WATCHDOG_IOS_DEVICES_JSON</key>
    <string>${xmlEscape(watchdogDevicesJson)}</string>
    <key>AGLIT_HOST_IOS_WATCHDOG_INTERVAL_MS</key>
    <string>${xmlEscape(watchdogIntervalMs)}</string>
    <key>AGLIT_HOST_IOS_WATCHDOG_BUNDLE_ID</key>
    <string>${xmlEscape(watchdogBundleId)}</string>${passcodeEntry}
  </dict>
  <key>StandardOutPath</key>
  <string>${xmlEscape(path.join(logsDir, `host-ios-watchdog-${port}.log`))}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(path.join(logsDir, `host-ios-watchdog-${port}.err.log`))}</string>
</dict>
</plist>
`;
  fs.writeFileSync(watchdogPlistPath, watchdogPlist, 'utf8');
  execFileSync('/usr/bin/plutil', ['-lint', watchdogPlistPath], { stdio: 'inherit' });

  const domain = `gui/${process.getuid()}`;
  launchctl(['bootout', domain, plistPath], { quiet: true });
  const bootstrap = launchctl(['bootstrap', domain, plistPath], { quiet: true });
  if (
    bootstrap.status !== 0 &&
    !`${bootstrap.stderr || ''}`.includes('Service is already loaded')
  ) {
    throw new Error(bootstrap.stderr || bootstrap.stdout || 'launchctl bootstrap failed');
  }
  launchctl(['kickstart', '-k', `${domain}/${label}`], { quiet: true });
  launchctl(['bootout', domain, watchdogPlistPath], { quiet: true });
  const watchdogBootstrap = launchctl(['bootstrap', domain, watchdogPlistPath], { quiet: true });
  if (
    watchdogBootstrap.status !== 0 &&
    !`${watchdogBootstrap.stderr || ''}`.includes('Service is already loaded')
  ) {
    throw new Error(
      watchdogBootstrap.stderr || watchdogBootstrap.stdout || 'launchctl bootstrap failed'
    );
  }
  launchctl(['kickstart', '-k', `${domain}/${watchdogLabel}`], { quiet: true });

  checkVideoPermission();
  console.log(`[host-ios-device-bridge] Installed ${label}`);
  console.log(`[host-ios-device-bridge] Bridge: ${bridgeTarget}`);
  console.log(`[host-ios-device-bridge] LaunchAgent: ${plistPath}`);
  console.log(`[host-ios-device-bridge] Watchdog: ${watchdogTarget}`);
  console.log(`[host-ios-device-bridge] Watchdog LaunchAgent: ${watchdogPlistPath}`);
  console.log(`[host-ios-device-bridge] URL: http://${bindHost}:${port}`);
}

if (require.main === module) {
  main();
}

module.exports = {
  parseCaptureBindings,
  installVideoCandidate,
  buildTunneldLaunchDaemonPlist,
  assertCompatiblePreservedVideoRuntime,
  requiredRuntimeSources,
  installSignedVideoRuntime,
  videoBuildContract,
  assertVideoBuildContract,
};
