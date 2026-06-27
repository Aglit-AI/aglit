#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { needsRebuild, forceRebuild } = require('./swift-build-cache');

const packageDir = path.resolve(__dirname, '..');
const helperSourceDir = path.join(packageDir, 'native', 'macos-input-helper');
const outputDir = path.join(packageDir, 'dist-electron', 'desktop-app', 'bin');
const outputBinaryPath = path.join(outputDir, 'macos-input-helper');
const outputAppPath = path.join(outputDir, 'macos-input-helper.app');
const outputAppBinaryPath = path.join(outputAppPath, 'Contents', 'MacOS', 'macos-input-helper');
const devElectronOutputDir = path.join(packageDir, 'dist-dev-electron', 'desktop-app', 'bin');
const devElectronOutputBinaryPath = path.join(devElectronOutputDir, 'macos-input-helper');
const devElectronOutputAppPath = path.join(devElectronOutputDir, 'macos-input-helper.app');
const devElectronOutputAppBinaryPath = path.join(
  devElectronOutputAppPath,
  'Contents',
  'MacOS',
  'macos-input-helper'
);
const helperBundleIdentifier = 'ai.aglit.desktop.macos-input-helper';

const isDevBuild = process.argv.includes('--dev') || process.env.AGLIT_DEV_BUILD === '1';
const buildConfig = isDevBuild ? 'debug' : 'release';
const binaryPath = path.join(helperSourceDir, '.build', buildConfig, 'macos-input-helper');

function log(message) {
  console.log(`[macos-input-helper] ${message}`);
}

function resolveSigningIdentity() {
  const raw = (process.env.CSC_NAME || '').trim();
  if (!raw || raw === '-' || process.env.SKIP_CODE_SIGNING === '1') {
    return null;
  }
  return raw.startsWith('Developer ID Application:') ? raw : `Developer ID Application: ${raw}`;
}

function resolveCodesignKeychain() {
  const configured = (process.env.CSC_KEYCHAIN || '').trim();
  if (configured) {
    return configured.replace(/^~(?=$|\/)/, process.env.HOME || '~');
  }
  const home = process.env.HOME || '';
  return home ? path.join(home, 'Library', 'Keychains', 'login.keychain-db') : null;
}

function signIfConfigured(targetPath, label = 'helper') {
  if (process.platform !== 'darwin' || isDevBuild) {
    return;
  }
  const identity = resolveSigningIdentity();
  if (!identity) {
    log('Skipping codesign (CSC_NAME not set).');
    return;
  }

  log(`Signing ${label} with "${identity}"...`);
  const keychain = resolveCodesignKeychain();
  const codesignArgs = [
    '--force',
    '--options',
    'runtime',
    '--timestamp=none',
    ...(targetPath.endsWith('.app') ? ['--identifier', helperBundleIdentifier] : []),
    ...(keychain && fs.existsSync(keychain) ? ['--keychain', keychain] : []),
    '--sign',
    identity,
    targetPath,
  ];
  const result = spawnSync('codesign', codesignArgs, { stdio: 'inherit' });
  if (result.error) {
    throw new Error(`Failed to launch codesign: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`Failed to sign ${label} (codesign exited with error).`);
  }

  const verify = spawnSync('codesign', ['--verify', '--strict', '--verbose=2', targetPath], {
    stdio: 'inherit',
  });
  if (verify.error) {
    throw new Error(`Failed to launch codesign verify: ${verify.error.message}`);
  }
  if (verify.status !== 0) {
    throw new Error(`Signed ${label} failed codesign verification.`);
  }
}

function ensureSwiftBinary() {
  if (process.platform !== 'darwin') {
    log('Skipping build (macOS input helper is macOS-only).');
    return false;
  }
  if (!fs.existsSync(helperSourceDir)) {
    log(`Source directory not found: ${helperSourceDir}`);
    return false;
  }
  if (!forceRebuild() && !needsRebuild(binaryPath, helperSourceDir, 'macos-input-helper')) {
    return true;
  }

  const buildArgs = ['build'];
  if (!isDevBuild) {
    buildArgs.push('-c', 'release');
  }
  log(`Building helper via "swift ${buildArgs.join(' ')}" (${buildConfig} mode)...`);
  const buildResult = spawnSync('swift', buildArgs, {
    cwd: helperSourceDir,
    stdio: 'inherit',
  });
  if (buildResult.error) {
    throw new Error(
      `Failed to launch swift build (is Xcode Command Line Tools installed?): ${buildResult.error.message}`
    );
  }
  if (buildResult.status !== 0) {
    throw new Error('Failed to build macos-input-helper (swift build exited with error).');
  }
  if (!fs.existsSync(binaryPath)) {
    throw new Error(`macOS input helper binary not found after build: ${binaryPath}`);
  }
  return true;
}

function writeHelperAppBundle(appPath, appBinaryPath) {
  const contentsDir = path.join(appPath, 'Contents');
  const macosDir = path.join(contentsDir, 'MacOS');
  fs.rmSync(appPath, { recursive: true, force: true });
  fs.mkdirSync(macosDir, { recursive: true });
  fs.copyFileSync(binaryPath, appBinaryPath);
  fs.chmodSync(appBinaryPath, 0o755);
  fs.writeFileSync(
    path.join(contentsDir, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>macos-input-helper</string>
  <key>CFBundleIdentifier</key>
  <string>${helperBundleIdentifier}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Aglit macOS Input Helper</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSBackgroundOnly</key>
  <true/>
</dict>
</plist>
`
  );
  if (!isDevBuild) {
    signIfConfigured(appPath, 'macos-input-helper.app');
  }
}

function copyBinaryToDist() {
  if (isDevBuild) {
    fs.mkdirSync(devElectronOutputDir, { recursive: true });
    fs.copyFileSync(binaryPath, devElectronOutputBinaryPath);
    fs.chmodSync(devElectronOutputBinaryPath, 0o755);
    writeHelperAppBundle(devElectronOutputAppPath, devElectronOutputAppBinaryPath);
    log(`Dev helper copied to ${devElectronOutputBinaryPath}`);
    return;
  }

  fs.mkdirSync(outputDir, { recursive: true });
  signIfConfigured(binaryPath, 'macos-input-helper binary');
  fs.copyFileSync(binaryPath, outputBinaryPath);
  fs.chmodSync(outputBinaryPath, 0o755);
  writeHelperAppBundle(outputAppPath, outputAppBinaryPath);
  log(`Helper copied to ${outputBinaryPath}`);

  fs.mkdirSync(devElectronOutputDir, { recursive: true });
  fs.copyFileSync(binaryPath, devElectronOutputBinaryPath);
  fs.chmodSync(devElectronOutputBinaryPath, 0o755);
  writeHelperAppBundle(devElectronOutputAppPath, devElectronOutputAppBinaryPath);
  log(`Helper copied to ${devElectronOutputBinaryPath}`);
}

function main() {
  try {
    const built = ensureSwiftBinary();
    if (built) {
      copyBinaryToDist();
      log('macOS input helper ready.');
    }
  } catch (error) {
    console.error('❌ [macos-input-helper] Build failed:', error);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };
