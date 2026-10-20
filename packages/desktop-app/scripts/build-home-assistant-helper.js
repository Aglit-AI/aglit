const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { needsRebuild, forceRebuild, swiftBuildArguments } = require('./swift-build-cache');

const packageDir = path.resolve(__dirname, '..');
const helperSourceDir = path.join(packageDir, 'native', 'home-assistant-helper');
const outputDir = path.join(packageDir, 'dist-electron', 'desktop-app', 'bin');
const outputBinaryPath = path.join(outputDir, 'aglit-ai-home-assistant');
const appBundlePath = path.join(outputDir, 'AglitHomeAssistantHelper.app');
const appContentsPath = path.join(appBundlePath, 'Contents');
const appMacOsPath = path.join(appContentsPath, 'MacOS');
const appResourcesPath = path.join(appContentsPath, 'Resources');
const appExecutablePath = path.join(appMacOsPath, 'aglit-ai-home-assistant');

const buildConfig =
  process.env.AGLIT_HELPER_BUILD_CONFIG?.trim() ||
  (process.env.NODE_ENV === 'production' ? 'release' : 'debug');

const binaryPath = path.join(helperSourceDir, '.build', buildConfig, 'aglit-ai-home-assistant');

const log = message => {
  console.log(`[home-assistant-helper] ${message}`);
};

const main = () => {
  if (process.platform !== 'darwin') {
    log('Skipping build (home-assistant-helper is macOS-only).');
    return;
  }

  if (!fs.existsSync(helperSourceDir)) {
    log(`Source directory not found: ${helperSourceDir}`);
    return;
  }

  // Check if rebuild is needed (skip if binary is up-to-date)
  if (!forceRebuild() && !needsRebuild(binaryPath, helperSourceDir, 'home-assistant-helper')) {
    // Still need to copy if output doesn't exist
    if (fs.existsSync(outputBinaryPath) && fs.existsSync(appExecutablePath)) {
      log('home-assistant-helper ready.');
      return;
    }
  }

  // Only run swift build if binary doesn't exist or source changed
  if (!fs.existsSync(binaryPath) || forceRebuild() || needsRebuild(binaryPath, helperSourceDir, 'home-assistant-helper')) {
    const buildArgs = swiftBuildArguments(buildConfig);
    log(`Building helper via "swift ${buildArgs.join(' ')}" (${buildConfig} mode)...`);
    const result = spawnSync('swift', buildArgs, {
      cwd: helperSourceDir,
      stdio: 'inherit',
    });

    if (result.status !== 0) {
      throw new Error('Failed to build home-assistant-helper (swift build exited with error).');
    }
  }
  if (!fs.existsSync(binaryPath)) {
    throw new Error(`home-assistant-helper binary not found after build: ${binaryPath}`);
  }

  fs.mkdirSync(outputDir, { recursive: true });
  fs.copyFileSync(binaryPath, outputBinaryPath);
  fs.chmodSync(outputBinaryPath, 0o755);

  fs.mkdirSync(appMacOsPath, { recursive: true });
  fs.mkdirSync(appResourcesPath, { recursive: true });
  fs.copyFileSync(binaryPath, appExecutablePath);
  fs.chmodSync(appExecutablePath, 0o755);

  const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Aglit AI</string>
  <key>CFBundleDisplayName</key>
  <string>Aglit AI</string>
  <key>CFBundleIdentifier</key>
  <string>ai.aglit.home-assistant-helper</string>
  <key>CFBundleExecutable</key>
  <string>aglit-ai-home-assistant</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSBluetoothAlwaysUsageDescription</key>
  <string>Aglit AI uses Bluetooth to discover and control nearby smart home devices.</string>
</dict>
</plist>
`;
  fs.writeFileSync(path.join(appContentsPath, 'Info.plist'), infoPlist, 'utf8');

  log('home-assistant-helper ready.');
};

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error('❌ [home-assistant-helper] Build failed:', error);
    process.exit(1);
  }
}

module.exports = { main };
