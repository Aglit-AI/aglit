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

const label = process.env.AGLIT_HOST_IOS_BRIDGE_LABEL || 'ai.aglit.host-ios-bridge';
const watchdogLabel = process.env.AGLIT_HOST_IOS_WATCHDOG_LABEL || 'ai.aglit.host-ios-watchdog';
const tunneldLabel = process.env.AGLIT_HOST_IOS_TUNNELD_LABEL || 'ai.aglit.ios-tunneld';
const tunneldHost = process.env.AGLIT_HOST_IOS_TUNNELD_HOST || '127.0.0.1';
const tunneldPort = process.env.AGLIT_HOST_IOS_TUNNELD_PORT || '49151';
const tunneldProtocol = process.env.AGLIT_HOST_IOS_TUNNELD_PROTOCOL || 'tcp';
const bindHost = process.env.AGLIT_HOST_IOS_BRIDGE_BIND || '192.168.64.1';
const port = process.env.AGLIT_HOST_IOS_BRIDGE_PORT || '51873';
const bridgeToken = process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN || '';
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
// The XCTest process is intentionally persistent and is reaped by the bridge's
// five-minute idle timer. Keep the XCTest launch-test timeout comfortably above
// that TTL so normal mobile QA does not pay repeated cold-start costs.
const iosWdaRunnerTimeoutMs = process.env.AGLIT_IOS_WDA_RUNNER_TIMEOUT_MS || '86400000';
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
const watchdogSource = path.join(__dirname, 'host-ios-device-watchdog.js');
const reliabilitySource = path.join(__dirname, 'iphone-bridge-reliability.js');
const appiumClientSource = path.join(__dirname, 'appium-mcp-client.js');
const appiumBackendSource = path.join(__dirname, 'appium-iphone-backend.js');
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
  return [bridgeSource, watchdogSource, reliabilitySource, appiumClientSource, appiumBackendSource];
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

function installRuntimeFiles() {
  for (const source of requiredRuntimeSources()) {
    if (!fs.existsSync(source)) {
      throw new Error(`Missing bridge runtime source: ${source}`);
    }
  }
  fs.mkdirSync(supportDir, { recursive: true });
  fs.copyFileSync(bridgeSource, bridgeTarget);
  fs.chmodSync(bridgeTarget, 0o755);
  fs.copyFileSync(watchdogSource, watchdogTarget);
  fs.chmodSync(watchdogTarget, 0o755);
  fs.copyFileSync(reliabilitySource, reliabilityTarget);
  fs.chmodSync(reliabilityTarget, 0o644);
  fs.copyFileSync(appiumClientSource, appiumClientTarget);
  fs.chmodSync(appiumClientTarget, 0o755);
  fs.copyFileSync(appiumBackendSource, appiumBackendTarget);
  fs.chmodSync(appiumBackendTarget, 0o644);
  ensureAppiumMcpInstalled();
}

function updateRuntimeOnly() {
  if (!fs.existsSync(plistPath)) {
    throw new Error(`Existing host bridge LaunchAgent is missing: ${plistPath}`);
  }
  installRuntimeFiles();
  const kickstart = launchctl(['kickstart', '-k', `gui/${process.getuid()}/${label}`], {
    quiet: true,
  });
  if (kickstart.status !== 0) {
    throw new Error(kickstart.stderr || kickstart.stdout || 'host bridge kickstart failed');
  }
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
      '--update-runtime-only',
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
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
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
  if (process.platform !== 'darwin') {
    throw new Error('install-host-ios-device-bridge.js only supports macOS hosts.');
  }
  if (process.argv.includes('--install-tunneld')) {
    installTunneldLaunchDaemon();
    return;
  }
  const targetHost = argumentValue('--target-host');
  if (targetHost) {
    updateRemoteHost(targetHost);
    return;
  }
  if (process.argv.includes('--update-runtime-only')) {
    updateRuntimeOnly();
    return;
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
    <key>AGLIT_IOS_WDA_RUNNER_IDLE_TTL_MS</key>
    <string>86400000</string>
    <key>AGLIT_IOS_HID_TIMEOUT_MS</key>
    <string>${xmlEscape(iosHidTimeoutMs)}</string>
    <key>AGLIT_IOS_FALLBACK_INSTALL_TIMEOUT_MS</key>
    <string>${xmlEscape(iosFallbackInstallTimeoutMs)}</string>${tokenEntry}${passcodeEntry}${installFallbackEntry}
  </dict>
  <key>StandardOutPath</key>
  <string>${xmlEscape(path.join(logsDir, `host-ios-bridge-${port}.log`))}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(path.join(logsDir, `host-ios-bridge-${port}.err.log`))}</string>
</dict>
</plist>
`;

  fs.writeFileSync(plistPath, plist, 'utf8');
  execFileSync('/usr/bin/plutil', ['-lint', plistPath], { stdio: 'inherit' });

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
  buildTunneldLaunchDaemonPlist,
};
