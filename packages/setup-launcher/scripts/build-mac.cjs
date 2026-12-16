#!/usr/bin/env node
'use strict';
// Build, sign, notarize and staple the Mac "Aglit Setup" DMGs (production and
// Staging variants). Each DMG holds one small app that opens Terminal and runs
// the install command from packages/web-app/src/installerCommands.json.
//
// Signing reuses the Desktop Developer ID context (scripts/deploy/macos-signing-keychain.cjs)
// and notarization reuses the Desktop notary credential, so this runs on the Mac
// Desktop build runner. Output: packages/setup-launcher/dist/Aglit-Setup*.dmg plus
// a manifest with each file's SHA-256.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');

const pkg = path.resolve(__dirname, '..');
const root = path.resolve(pkg, '../..');
const commands = require(path.join(root, 'packages/web-app/src/installerCommands.json')).mac;
const version = require(path.join(pkg, 'package.json')).version;
const dist = path.join(pkg, 'dist');
const BUNDLE_ID = 'ai.aglit.setup';
const TEAM = 'JXF6MR68Q8';
const variants = [
  {channel: 'production', file: 'Aglit-Setup.dmg', command: commands.production, icon: 'assets/icons/icon.icns'},
  {channel: 'staging', file: 'Aglit-Setup-Staging.dmg', command: commands.staging, icon: 'assets/icons/icon-staging.icns'},
];

function run(program, args, {quiet = false, input} = {}) {
  const result = spawnSync(program, args, {encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024, timeout: 30 * 60 * 1000});
  if (result.error || result.status !== 0) {
    const tail = `${result.stdout || ''}\n${result.stderr || ''}`.trim().split('\n').slice(-20).join('\n');
    throw Error(`${path.basename(program)} ${args[0]} failed (${result.error?.code || result.signal || 'exit ' + result.status})${tail ? ':\n' + tail : ''}`);
  }
  if (!quiet && result.stdout.trim()) process.stdout.write(result.stdout);
  return result.stdout;
}
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const xml = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function infoPlist(variant) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleDisplayName</key><string>Aglit Setup</string>
  <key>CFBundleExecutable</key><string>Aglit Setup</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID}${variant.channel === 'staging' ? '.staging' : ''}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>Aglit Setup</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSUIElement</key><true/>
  <key>AglitInstallerCommand</key><string>${xml(variant.command)}</string>
</dict>
</plist>
`;
}

function compile(work) {
  // Aglit supports Apple silicon only (install.sh refuses Intel Macs), so the
  // launcher is arm64 only. Current Command Line Tools no longer link x86_64 Swift.
  const binary = path.join(work, 'Aglit Setup');
  run('/usr/bin/xcrun', ['swiftc', '-O', '-target', 'arm64-apple-macos12.0', '-o', binary, path.join(pkg, 'mac/AglitSetup.swift')]);
  return binary;
}

function notarize(file) {
  const {withNotarizationCredentials} = require(path.join(root, 'packages/desktop-app/scripts/notarize.js'));
  const {notaryToolArguments} = require(path.join(root, 'scripts/deploy/apple-notary-credential.cjs'));
  const output = withNotarizationCredentials(credentials =>
    run('/usr/bin/xcrun', ['notarytool', 'submit', file, '--wait', '--timeout', '30m', '--output-format', 'json',
      ...notaryToolArguments(credentials)], {quiet: true}));
  const result = JSON.parse(output);
  console.log(`Notarization ${result.id}: ${result.status}`);
  if (result.status !== 'Accepted') throw Error(`Notarization of ${path.basename(file)} ended ${result.status}`);
}

function build() {
  if (process.platform !== 'darwin') throw Error('Aglit Setup for Mac builds on macOS only');
  for (const variant of variants) {
    if (!/^curl -fsSL https:\/\/[a-z.]+\/install\.sh \| sh( -s -- staging)?$/.test(variant.command)) throw Error('Unexpected Mac install command for ' + variant.channel);
  }
  const keychain = require(path.join(root, 'scripts/deploy/macos-signing-keychain.cjs'));
  keychain.prepareManagedMacSigningKeychain();
  const identity = process.env.CSC_NAME, signingKeychain = process.env.CSC_KEYCHAIN;
  if (!identity?.includes(`(${TEAM})`) || !signingKeychain) throw Error('Developer ID signing context was not prepared');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-setup-mac-'));
  try {
    const binary = compile(work);
    fs.rmSync(dist, {recursive: true, force: true});
    fs.mkdirSync(dist, {recursive: true});
    const manifest = {kind: 'aglit-setup-launcher-v1', platform: 'mac', version, source: process.env.AGLIT_PIPELINE_SOURCE_COMMIT || null, files: []};
    for (const variant of variants) {
      const stage = path.join(work, variant.channel);
      const app = path.join(stage, 'Aglit Setup.app');
      fs.mkdirSync(path.join(app, 'Contents/MacOS'), {recursive: true});
      fs.mkdirSync(path.join(app, 'Contents/Resources'), {recursive: true});
      fs.copyFileSync(binary, path.join(app, 'Contents/MacOS/Aglit Setup'));
      fs.chmodSync(path.join(app, 'Contents/MacOS/Aglit Setup'), 0o755);
      fs.copyFileSync(path.join(root, variant.icon), path.join(app, 'Contents/Resources/AppIcon.icns'));
      fs.writeFileSync(path.join(app, 'Contents/Info.plist'), infoPlist(variant));
      run('/usr/bin/codesign', ['--force', '--options', 'runtime', '--timestamp', '--keychain', signingKeychain,
        '--sign', identity, app]);
      run('/usr/bin/codesign', ['--verify', '--strict', '--deep', app]);
      const dmg = path.join(dist, variant.file);
      run('/usr/bin/hdiutil', ['create', '-quiet', '-volname', 'Aglit Setup', '-srcfolder', stage, '-fs', 'HFS+',
        '-format', 'UDZO', '-ov', dmg]);
      run('/usr/bin/codesign', ['--force', '--timestamp', '--keychain', signingKeychain, '--sign', identity, dmg]);
      notarize(dmg);
      run('/usr/bin/xcrun', ['stapler', 'staple', dmg]);
      run('/usr/sbin/spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose=2', dmg]);
      manifest.files.push({channel: variant.channel, file: variant.file, command: variant.command, bytes: fs.statSync(dmg).size, sha256: sha256(dmg)});
      console.log(`Built ${variant.file} (${variant.channel})`);
    }
    fs.writeFileSync(path.join(dist, 'mac-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  } finally {
    fs.rmSync(work, {recursive: true, force: true});
  }
}

build();
