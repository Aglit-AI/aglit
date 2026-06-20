#!/usr/bin/env node

/**
 * Install the host-side iPhone bridge as a macOS LaunchAgent.
 *
 * Run this on the physical macOS host that owns the USB iPhone. Tart guests
 * can then reach the bridge over the host-only interface at 192.168.64.1:51873.
 */

const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const label = process.env.AGLIT_HOST_IOS_BRIDGE_LABEL || 'ai.aglit.host-ios-bridge';
const bindHost = process.env.AGLIT_HOST_IOS_BRIDGE_BIND || '192.168.64.1';
const port = process.env.AGLIT_HOST_IOS_BRIDGE_PORT || '51873';
const bridgeToken = process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN || '';
const homeDir = os.homedir();
const supportDir = path.join(homeDir, 'Library', 'Application Support', 'Aglit AI', 'host-ios-bridge');
const launchAgentsDir = path.join(homeDir, 'Library', 'LaunchAgents');
const logsDir = path.join(homeDir, 'Library', 'Logs', 'Aglit AI');
const bridgeSource = path.join(__dirname, 'host-ios-device-bridge.js');
const bridgeTarget = path.join(supportDir, 'host-ios-device-bridge.js');
const plistPath = path.join(launchAgentsDir, `${label}.plist`);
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

function main() {
  if (process.platform !== 'darwin') {
    throw new Error('install-host-ios-device-bridge.js only supports macOS hosts.');
  }
  if (!fs.existsSync(bridgeSource)) {
    throw new Error(`Missing bridge source: ${bridgeSource}`);
  }

  fs.mkdirSync(supportDir, { recursive: true });
  fs.mkdirSync(launchAgentsDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  fs.copyFileSync(bridgeSource, bridgeTarget);
  fs.chmodSync(bridgeTarget, 0o755);

  const tokenEntry = bridgeToken
    ? `
    <key>AGLIT_HOST_IOS_BRIDGE_TOKEN</key>
    <string>${xmlEscape(bridgeToken)}</string>`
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
    <string>${xmlEscape(pymobiledevice3Bin)}</string>${tokenEntry}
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

  const domain = `gui/${process.getuid()}`;
  launchctl(['bootout', domain, plistPath], { quiet: true });
  const bootstrap = launchctl(['bootstrap', domain, plistPath], { quiet: true });
  if (bootstrap.status !== 0 && !`${bootstrap.stderr || ''}`.includes('Service is already loaded')) {
    throw new Error(bootstrap.stderr || bootstrap.stdout || 'launchctl bootstrap failed');
  }
  launchctl(['kickstart', '-k', `${domain}/${label}`], { quiet: true });

  console.log(`[host-ios-device-bridge] Installed ${label}`);
  console.log(`[host-ios-device-bridge] Bridge: ${bridgeTarget}`);
  console.log(`[host-ios-device-bridge] LaunchAgent: ${plistPath}`);
  console.log(`[host-ios-device-bridge] URL: http://${bindHost}:${port}`);
}

main();
