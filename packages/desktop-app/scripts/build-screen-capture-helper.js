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
const helperIconPath = path.join(packageDir, 'public', 'logo-icon.png');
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
// Permission identity is explicit and independent of optimization/runtime version.
const packageIdentity = require('../package.json');
const productionProducer = process.env.AGLIT_DESKTOP_ENVIRONMENT === undefined &&
  process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app' &&
  packageIdentity.name === '@aglit-ai/desktop-app' && packageIdentity.build?.appId === 'ai.aglit.desktop' &&
  !packageIdentity.aglitDesktopEnvironment;
const screenControlIdentity = require('../shared/screen-control-identity.cjs')
  .descriptor(productionProducer ? 'production' : process.env.AGLIT_DESKTOP_ENVIRONMENT);
const helperBundleIdentifier = screenControlIdentity.appId;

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
  // The release PATH signing shim intentionally accepts only a subset of
  // inspection flags. Read-only verification must use the system tool directly.
  const verify = spawnSync('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', '--verbose=2',
    '-R', '=identifier "' + helperBundleIdentifier + '" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"', targetPath], {
    encoding: 'utf8',
    timeout: 15000,
    killSignal: 'SIGKILL',
  });
  if (verify.error) {
    return false;
  }
  const details = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', targetPath], {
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
  const integrityAcceptable = verify.status === 0;
  const identifierMatches = output.split(/\r?\n/).includes('Identifier=' + helperBundleIdentifier);
  return identifierMatches && identityMatches && integrityAcceptable && !/Signature=adhoc/i.test(output);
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
    '--identifier', helperBundleIdentifier,
    ...(keychain && fs.existsSync(keychain) ? ['--keychain', keychain] : []),
    '--sign',
    identity,
    targetPath,
  ];
  // Bound the native keychain prompt so an unattended signing request cannot
  // hold the machine-wide release lease indefinitely. Never admit an unsigned result.
  const result = require('../../../scripts/deploy/macos-signing-native.cjs')
    .signMacCode(codesignArgs, { env: process.env, timeout: 300000 });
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

function cachedAppInputsAreFresh(appPath, compiledBinaryPath = binaryPath) {
  if (!fs.existsSync(appPath)) {
    return false;
  }
  const cacheMtime = fs.statSync(appPath).mtimeMs;
  return [compiledBinaryPath, __filename, helperEntitlementsPath, helperIconPath]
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

  require('./utils/screen-control-upstream.cjs').prepare(helperSourceDir);
  // Check if rebuild is needed (skip if binary is up-to-date)
  const upstreamInputsFresh = fs.existsSync(binaryPath) &&
    fs.statSync(binaryPath).mtimeMs >= fs.statSync(require.resolve('./utils/screen-control-upstream.cjs')).mtimeMs;
  if (!forceRebuild() && upstreamInputsFresh && !needsRebuild(binaryPath, helperSourceDir, 'screen-capture-helper')) {
    return true; // Binary exists and is up-to-date
  }

  const buildArgs = swiftBuildArguments(isDevBuild ? undefined : 'release');
  const isPublicRelease = process.env.AGLIT_GITHUB_RELEASE === '1' &&
    process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app';
  // Drop linker debug records before it computes the Mach-O UUID. Stripping
  // afterward leaves a build-path-dependent UUID and changes the signed hash.
  if (isPublicRelease) {
    buildArgs.push('-Xswiftc', '-D', '-Xswiftc', 'AGLIT_PUBLIC_RELEASE', '-Xlinker', '-S');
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
    throw new Error('Failed to build screen-capture-helper (swift build exited with error).');
  }

  // Public helpers must not retain linker debug-map paths from the build account.
  // Strip before the existing company signing and helper-source/hash admission.
  if (isPublicRelease) {
    const stripped = spawnSync('/usr/bin/strip', ['-S', binaryPath], { stdio: 'inherit' });
    if (stripped.error || stripped.status !== 0) throw new Error('Failed to strip public helper debug symbols.');
    require('./swift-build-cache').removeBuildHostRpaths(binaryPath);
  }

  if (!fs.existsSync(binaryPath)) {
    throw new Error(`Screen capture helper binary not found after build: ${binaryPath}`);
  }

  return true;
}

function writeHelperIcon(resourcesDir) {
  fs.mkdirSync(resourcesDir, { recursive: true });
  const iconset = path.join(resourcesDir, 'ScreenControl.iconset');
  fs.mkdirSync(iconset);
  try {
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of (size < 512 ? [1, 2] : [1])) {
        const result = spawnSync('/usr/bin/sips', ['-z', String(size * scale), String(size * scale),
          helperIconPath, '--out', path.join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`)],
          { encoding: 'utf8', timeout: 15000 });
        if (result.error || result.status !== 0) throw Error('Could not prepare the existing Aglit app icon');
      }
    }
    const result = spawnSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', path.join(resourcesDir, 'ScreenControl.icns')],
      { encoding: 'utf8', timeout: 15000 });
    if (result.error || result.status !== 0) throw Error('Could not package the existing Aglit app icon');
  } finally { fs.rmSync(iconset, { recursive: true, force: true }); }
}

function writeHelperAppBundle(appPath, appBinaryPath, compiledBinaryPath = binaryPath) {
  // The launchd service owns its own grant. Give it the same distinct name
  // shown by local permission setup instead of impersonating the Desktop app.
  const displayName = screenControlIdentity.productName;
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
  <key>AglitScreenControlEnvironment</key>
  <string>${screenControlIdentity.environment}</string>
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
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>CFBundleIconFile</key>
  <string>ScreenControl.icns</string>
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
    cachedAppInputsAreFresh(appPath, compiledBinaryPath) &&
    fs.existsSync(infoPath) &&
    fs.readFileSync(infoPath, 'utf8') === infoPlist &&
    filesMatch(compiledBinaryPath, appBinaryPath) &&
    hasExpectedSignature(appPath, identity)
  ) {
    log('Cached screen-capture-helper.app is unchanged and valid; reusing it.');
    return;
  }
  const contentsDir = path.join(appPath, 'Contents');
  const macosDir = path.join(contentsDir, 'MacOS');
  fs.rmSync(appPath, { recursive: true, force: true });
  fs.mkdirSync(macosDir, { recursive: true });
  fs.copyFileSync(compiledBinaryPath, appBinaryPath);
  fs.chmodSync(appBinaryPath, 0o755);
  fs.writeFileSync(infoPath, infoPlist);
  writeHelperIcon(path.join(contentsDir, 'Resources'));
  const notices = path.join(contentsDir, 'Resources', 'OpenComputerUse');
  fs.mkdirSync(notices, { recursive: true });
  for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
    fs.copyFileSync(path.join(helperSourceDir, '.build', 'open-computer-use', name), path.join(notices, name));
  }
  fs.writeFileSync(path.join(notices, 'SOURCE.txt'),
    'Open Computer Use 1.1.3\nhttps://github.com/ifuryst/open-computer-use\nRevision: ' +
    require('./utils/screen-control-upstream.cjs').revision +
    '\nAglit modifications: process-local permission diagnostics, current-bundle-only permission clients, app-owned macOS status items, release-only bundled cursor lookup, and libwebp revision pin from upstream Package.resolved.\n');
  signIfConfigured(appPath, 'screen-capture-helper.app');
}

function copyAppBundle(sourceAppPath, targetAppPath) {
  fs.rmSync(targetAppPath, { recursive: true, force: true });
  fs.cpSync(sourceAppPath, targetAppPath, { recursive: true, preserveTimestamps: true });
}

// Compile-only validation has a fixed output lane. This entrypoint never builds,
// writes live dist directories, installs a service, or requests a permission.
// The expected digest comes from the completed producer's audited output, not an
// alternate publisher/sidecar manifest or a caller-selected native executable.
function packageValidationCandidate({ compiledBinaryPath, expectedBinarySHA256 }) {
  if (process.platform !== 'darwin' || screenControlIdentity.environment !== 'dev')
    throw Error('Dev macOS validation candidate required');
  const lane = path.join(helperSourceDir, '.build', 'validation', 'arm64');
  const expectedPath = path.join(lane, 'debug', 'screen-capture-helper');
  if (path.resolve(compiledBinaryPath) !== expectedPath || !/^[a-f0-9]{64}$/.test(expectedBinarySHA256 || ''))
    throw Error('Exact completed validation compiler output required');
  const compiled = fs.realpathSync(compiledBinaryPath);
  const relative = path.relative(fs.realpathSync(lane), compiled);
  const stat = fs.lstatSync(compiled);
  if (!relative || relative.startsWith('..' + path.sep) || path.isAbsolute(relative) ||
      !stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() ||
      crypto.createHash('sha256').update(fs.readFileSync(compiled)).digest('hex') !== expectedBinarySHA256)
    throw Error('Completed validation binary changed before packaging');
  const identity = resolveSigningIdentity();
  if (!identity || !identity.includes('(JXF6MR68Q8)')) throw Error('Company Developer ID signing is required');
  const appPath = path.join(lane, screenControlIdentity.productName + '.app');
  writeHelperAppBundle(appPath, path.join(appPath, 'Contents', 'MacOS', 'screen-capture-helper'), compiled);
  if (!hasExpectedSignature(appPath, identity)) throw Error('Validation candidate signature rejected');
  if (crypto.createHash('sha256').update(fs.readFileSync(compiled)).digest('hex') !== expectedBinarySHA256)
    throw Error('Completed validation binary changed during packaging');
  const readback = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(appPath, 'Contents', 'Info.plist')],
    { encoding: 'utf8', timeout: 15000 });
  if (readback.error || readback.status !== 0) throw Error('Validation candidate metadata unavailable');
  const metadata = JSON.parse(readback.stdout);
  if (metadata.CFBundleIdentifier !== screenControlIdentity.appId ||
      metadata.CFBundleDisplayName !== screenControlIdentity.productName ||
      metadata.AglitScreenControlEnvironment !== 'dev' || metadata.LSMinimumSystemVersion !== '14.0' ||
      metadata.CFBundleIconFile !== 'ScreenControl.icns') throw Error('Validation candidate metadata differs');
  return { appPath, compiledBinarySHA256: expectedBinarySHA256, metadata };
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

  if (explicitDist || screenControlIdentity.environment !== 'dev') return;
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
      // Aglit Microphone ships with the app; the app installs it on request with
      // administrator approval. A build machine without cmake produces an app
      // without it (microphone forwarding then needs BlackHole), so say so loudly.
      const hasCmake = spawnSync('cmake', ['--version'], { stdio: 'ignore' }).status === 0;
      if (process.env.AGLIT_BUNDLE_AUDIO_DRIVER === '0') {
        log('Aglit Microphone driver skipped (AGLIT_BUNDLE_AUDIO_DRIVER=0).');
      } else if (!hasCmake && process.env.AGLIT_BUNDLE_AUDIO_DRIVER !== '1') {
        console.warn('⚠️ [screen-capture-helper] cmake not found: this build will NOT include the Aglit Microphone driver.');
      } else {
        try {
          require('./build-aglit-audio.cjs').buildAglitAudio({
            outputDirectory: isDevBuild ? devElectronOutputDir : outputDir,
            development: isDevBuild || screenControlIdentity.environment === 'dev',
          });
        } catch (error) {
          // The driver is optional at run time (the app reports that it is not
          // included). Only an explicit AGLIT_BUNDLE_AUDIO_DRIVER=1 makes it required.
          if (process.env.AGLIT_BUNDLE_AUDIO_DRIVER === '1') throw error;
          console.warn('⚠️ [screen-capture-helper] Aglit Microphone driver build failed; this build will NOT include it:', error && error.message);
        }
      }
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

module.exports = { main, hasExpectedSignature, screenControlIdentity, packageValidationCandidate };
