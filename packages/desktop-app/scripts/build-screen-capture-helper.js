#!/usr/bin/env node

const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { needsRebuild, forceRebuild, swiftBuildArguments } = require('./swift-build-cache');
const { resolveLocalMacSigningIdentity } = require('./utils/macos-signing-identity');

const packageDir = path.resolve(__dirname, '..');
const helperSourceDir = path.join(packageDir, 'native', 'screen-capture-helper');
const helperEntitlementsPath = path.join(packageDir, 'entitlements.mac.inherit.plist');
const explicitDist = process.env.AGLIT_ELECTRON_DIST_DIR;
if (explicitDist && !path.isAbsolute(explicitDist)) throw new Error('Absolute native helper output required');
const outputDir = path.join(explicitDist || path.join(packageDir, 'dist-electron'), 'desktop-app', 'bin');
const outputBinaryPath = path.join(outputDir, 'screen-capture-helper');
const outputAppPath = path.join(outputDir, 'screen-capture-helper.app');
const devElectronOutputDir = explicitDist ? outputDir : path.join(packageDir, 'dist-dev-electron', 'desktop-app', 'bin');
const devElectronOutputBinaryPath = path.join(devElectronOutputDir, 'screen-capture-helper');
const devElectronOutputAppPath = path.join(devElectronOutputDir, 'screen-capture-helper.app');
const devElectronOutputAppBinaryPath = path.join(
  devElectronOutputAppPath,
  'Contents',
  'MacOS',
  'screen-capture-helper'
);
const helperBundleIdentifier = 'ai.aglit.desktop.screen-capture-helper';

// Check if we're building for dev or prod
const isDevBuild = process.argv.includes('--dev') || process.env.AGLIT_DEV_BUILD === '1';
const buildConfig = isDevBuild ? 'debug' : 'release';

const binaryPath = path.join(helperSourceDir, '.build', buildConfig, 'screen-capture-helper');
const cachedSignedAppPath = path.join(
  helperSourceDir,
  '.build',
  buildConfig,
  'screen-capture-helper.app'
);

function log(message) {
  console.log(`[screen-capture-helper] ${message}`);
}

function resolveSigningIdentity() {
  return resolveLocalMacSigningIdentity();
}

function resolveCodesignKeychain() {
  return require('./utils/managed-macos-signing-keychain').signingEnvironment().CSC_KEYCHAIN;
}

function hasExpectedSignature(targetPath, identity) {
  if (!fs.existsSync(targetPath)) {
    return false;
  }
  const verify = spawnSync('codesign', ['--verify', '--strict', '--verbose=2', targetPath], {
    encoding: 'utf8',
    timeout: 15000,
    killSignal: 'SIGKILL',
  });
  if (verify.error) {
    return false;
  }
  const details = spawnSync('codesign', ['-dv', '--verbose=4', targetPath], {
    encoding: 'utf8',
    timeout: 15000,
    killSignal: 'SIGKILL',
  });
  if (details.error || details.status !== 0) {
    return false;
  }
  const output = `${details.stdout || ''}${details.stderr || ''}`;
  const normalizedIdentity = identity.replace(/^Developer ID Application:\s*/, '');
  const expectedTeamId = normalizedIdentity.match(/\(([A-Z0-9]{10})\)\s*$/)?.[1] || null;
  const identityMatches =
    output.includes(`Authority=Developer ID Application: ${normalizedIdentity}`) ||
    (expectedTeamId && output.includes(`TeamIdentifier=${expectedTeamId}`));
  const verifyOutput = `${verify.stdout || ''}${verify.stderr || ''}`.trim();
  const integrityAcceptable =
    verify.status === 0 ||
    (verify.status !== 0 &&
      verifyOutput.includes('CSSMERR_TP_NOT_TRUSTED') &&
      !/modified|invalid|not signed|resource envelope/i.test(verifyOutput));
  return identityMatches && integrityAcceptable && !/Signature=adhoc/i.test(output);
}

function signIfConfigured(targetPath, label = 'helper') {
  if (process.platform !== 'darwin') {
    return;
  }
  const identity = resolveSigningIdentity();
  if (!identity) {
    log('Skipping codesign (CSC_NAME not set).');
    return;
  }

  if (hasExpectedSignature(targetPath, identity)) {
    log(`${label} already has the expected valid signature; skipping codesign.`);
    return;
  }

  log(`Signing ${label} with "${identity}"...`);
  const keychain = resolveCodesignKeychain();
  const codesignArgs = [
    '--force',
    '--options',
    'runtime',
    '--timestamp=none',
    ...(fs.existsSync(helperEntitlementsPath) ? ['--entitlements', helperEntitlementsPath] : []),
    ...(targetPath.endsWith('.app') ? ['--identifier', helperBundleIdentifier] : []),
    ...(keychain && fs.existsSync(keychain) ? ['--keychain', keychain] : []),
    '--sign',
    identity,
    targetPath,
  ];
  // Bound the native keychain prompt so an unattended signing request cannot
  // hold the machine-wide release lease indefinitely. Never admit an unsigned result.
  const result = spawnSync('codesign', codesignArgs, {
    stdio: 'inherit',
    timeout: 300000,
    killSignal: 'SIGKILL',
  });
  if (result.error?.code === 'ETIMEDOUT') {
    throw new Error(
      `Signing ${label} timed out after five minutes. The unattended signing context did not complete; no interactive approval is supported.`
    );
  }
  if (result.error) {
    throw new Error(`Failed to launch codesign: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`Failed to sign ${label} (codesign exited with error).`);
  }

  if (!hasExpectedSignature(targetPath, identity)) {
    throw new Error(`Signed ${label} failed codesign verification.`);
  }
}

function filesMatch(leftPath, rightPath) {
  if (!fs.existsSync(leftPath) || !fs.existsSync(rightPath)) {
    return false;
  }
  const leftStat = fs.statSync(leftPath);
  const rightStat = fs.statSync(rightPath);
  if (!leftStat.isFile() || !rightStat.isFile() || leftStat.size !== rightStat.size) {
    return false;
  }
  const digest = filePath =>
    crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  return digest(leftPath) === digest(rightPath);
}

function cachedAppInputsAreFresh(appPath) {
  if (!fs.existsSync(appPath)) {
    return false;
  }
  const cacheMtime = fs.statSync(appPath).mtimeMs;
  return [binaryPath, __filename, helperEntitlementsPath]
    .filter(inputPath => fs.existsSync(inputPath))
    .every(inputPath => fs.statSync(inputPath).mtimeMs <= cacheMtime);
}

function ensureSwiftBinary() {
  if (process.platform !== 'darwin') {
    log('Skipping build (ScreenCaptureKit helper is macOS-only).');
    return false;
  }

  if (!fs.existsSync(helperSourceDir)) {
    log(`Source directory not found: ${helperSourceDir}`);
    return false;
  }

  // Check if rebuild is needed (skip if binary is up-to-date)
  if (!forceRebuild() && !needsRebuild(binaryPath, helperSourceDir, 'screen-capture-helper')) {
    return true; // Binary exists and is up-to-date
  }

  const buildArgs = swiftBuildArguments(isDevBuild ? undefined : 'release');
  const isPublicRelease = process.env.AGLIT_GITHUB_RELEASE === '1' &&
    process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app';
  // Drop linker debug records before it computes the Mach-O UUID. Stripping
  // afterward leaves a build-path-dependent UUID and changes the signed hash.
  if (isPublicRelease) buildArgs.push('-Xlinker', '-S');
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
    throw new Error('Failed to build screen-capture-helper (swift build exited with error).');
  }

  // Public helpers must not retain linker debug-map paths from the build account.
  // Strip before the existing company signing and helper-source/hash admission.
  if (isPublicRelease) {
    const stripped = spawnSync('/usr/bin/strip', ['-S', binaryPath], { stdio: 'inherit' });
    if (stripped.error || stripped.status !== 0) throw new Error('Failed to strip public helper debug symbols.');
  }

  if (!fs.existsSync(binaryPath)) {
    throw new Error(`Screen capture helper binary not found after build: ${binaryPath}`);
  }

  return true;
}

function writeHelperAppBundle(appPath, appBinaryPath) {
  const environment = process.env.AGLIT_DESKTOP_ENVIRONMENT;
  const displayName = environment
    ? require('../shared/desktop-environment.cjs').descriptor(environment).productName
    : 'Aglit Screen Capture Helper';
  const infoPath = path.join(appPath, 'Contents', 'Info.plist');
  const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>screen-capture-helper</string>
  <key>CFBundleIdentifier</key>
  <string>${helperBundleIdentifier}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${displayName}</string>
  <key>CFBundleDisplayName</key>
  <string>${displayName}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSScreenCaptureUsageDescription</key>
  <string>Aglit AI uses this helper to share the desktop with authenticated remote viewers.</string>
  <key>NSAudioCaptureUsageDescription</key>
  <string>Aglit AI uses this helper to share desktop audio with authenticated remote viewers.</string>
  <key>NSMicrophoneUsageDescription</key>
  <string>Aglit AI uses audio input only when a user starts a recording or voice workflow.</string>
</dict>
</plist>
`;
  const identity = resolveSigningIdentity();
  if (
    identity &&
    cachedAppInputsAreFresh(appPath) &&
    fs.existsSync(infoPath) &&
    fs.readFileSync(infoPath, 'utf8') === infoPlist &&
    filesMatch(binaryPath, appBinaryPath) &&
    hasExpectedSignature(appPath, identity)
  ) {
    log('Cached screen-capture-helper.app is unchanged and valid; reusing it.');
    return;
  }
  const contentsDir = path.join(appPath, 'Contents');
  const macosDir = path.join(contentsDir, 'MacOS');
  fs.rmSync(appPath, { recursive: true, force: true });
  fs.mkdirSync(macosDir, { recursive: true });
  fs.copyFileSync(binaryPath, appBinaryPath);
  fs.chmodSync(appBinaryPath, 0o755);
  fs.writeFileSync(infoPath, infoPlist);
  signIfConfigured(appPath, 'screen-capture-helper.app');
}

function copyAppBundle(sourceAppPath, targetAppPath) {
  fs.rmSync(targetAppPath, { recursive: true, force: true });
  fs.cpSync(sourceAppPath, targetAppPath, { recursive: true, preserveTimestamps: true });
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
  signIfConfigured(binaryPath, 'screen-capture-helper binary');
  writeHelperAppBundle(
    cachedSignedAppPath,
    path.join(cachedSignedAppPath, 'Contents', 'MacOS', 'screen-capture-helper')
  );
  fs.copyFileSync(binaryPath, outputBinaryPath);
  fs.chmodSync(outputBinaryPath, 0o755);
  copyAppBundle(cachedSignedAppPath, outputAppPath);
  log(`Helper copied to ${outputBinaryPath}`);

  if (explicitDist) return;
  fs.mkdirSync(devElectronOutputDir, { recursive: true });
  fs.copyFileSync(binaryPath, devElectronOutputBinaryPath);
  fs.chmodSync(devElectronOutputBinaryPath, 0o755);
  copyAppBundle(cachedSignedAppPath, devElectronOutputAppPath);
  log(`Helper copied to ${devElectronOutputBinaryPath}`);
}

function main() {
  try {
    const built = ensureSwiftBinary();
    if (built) {
      copyBinaryToDist();
      log('Screen capture helper ready.');
    }
  } catch (error) {
    console.error('❌ [screen-capture-helper] Build failed:', error);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };
