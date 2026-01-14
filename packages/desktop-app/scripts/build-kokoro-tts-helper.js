#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const packageDir = path.resolve(__dirname, '..');
const helperSourceDir = path.join(packageDir, 'native', 'kokoro-tts-helper');
const outputDir = path.join(packageDir, 'dist-electron', 'desktop-app', 'bin');
const outputBinaryPath = path.join(outputDir, 'kokoro-tts-helper');

// Check if we're building for dev or prod
const isDevBuild = process.argv.includes('--dev') || process.env.AGLIT_DEV_BUILD === '1';
const buildConfig = isDevBuild ? 'debug' : 'release';

const binaryPath = path.join(helperSourceDir, '.build', buildConfig, 'kokoro-tts-helper');

const metallibBundlePath = path.join(
  helperSourceDir,
  '.build',
  buildConfig,
  'mlx-swift_Cmlx.bundle'
);

function log(message) {
  console.log(`[kokoro-tts-helper] ${message}`);
}

function ensureSwiftBinary() {
  if (process.platform !== 'darwin') {
    log('Skipping build (kokoro-tts-helper is macOS-only).');
    return false;
  }

  if (!fs.existsSync(helperSourceDir)) {
    log(`Source directory not found: ${helperSourceDir}`);
    return false;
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
    throw new Error('Failed to build kokoro-tts-helper (swift build exited with error).');
  }

  if (!fs.existsSync(binaryPath)) {
    throw new Error(`Kokoro TTS helper binary not found after build: ${binaryPath}`);
  }

  // Check if metallib bundle exists - if not, try to copy from known locations
  const metallibPath = path.join(metallibBundlePath, 'Contents', 'Resources', 'default.metallib');
  if (!fs.existsSync(metallibPath)) {
    log('Metallib bundle not found, searching for it...');

    // Possible locations for the metallib bundle
    const metallibSources = [
      // From KokoroTestApp build (if user built it)
      '/tmp/KokoroBuild/Build/Products/Release/KokoroTestApp.app/Contents/Resources/mlx-swift_Cmlx.bundle',
      // From project resources directory (if committed)
      path.join(helperSourceDir, 'Resources', 'mlx-swift_Cmlx.bundle'),
      // From home directory (if user copied it)
      path.join(process.env.HOME, '.aglit-ai/resources/mlx-swift_Cmlx.bundle'),
    ];

    let copied = false;
    for (const source of metallibSources) {
      if (fs.existsSync(source)) {
        log(`Found metallib at ${source}`);
        fs.mkdirSync(path.dirname(metallibBundlePath), { recursive: true });
        spawnSync('cp', ['-R', source, metallibBundlePath]);
        log('Metallib bundle copied successfully.');
        copied = true;
        break;
      }
    }

    if (!copied) {
      log('WARNING: Metallib bundle not found. The TTS helper will not work without it.');
      log('To generate the metallib:');
      log('  1. Clone https://github.com/mlalma/kokoro-ios');
      log('  2. Build with Xcode: xcodebuild -scheme KokoroTestApp -destination "platform=macOS"');
      log(
        '  3. The metallib will be at: ~/Library/Developer/Xcode/DerivedData/.../mlx-swift_Cmlx.bundle'
      );
    }
  }

  return true;
}

function copyBinaryToDist() {
  // Only copy to dist-electron for production builds
  // Dev mode uses the binary directly from .build/debug/
  if (isDevBuild) {
    log(`Dev build ready at ${binaryPath}`);
    return;
  }

  fs.mkdirSync(outputDir, { recursive: true });

  // Copy binary
  fs.copyFileSync(binaryPath, outputBinaryPath);
  fs.chmodSync(outputBinaryPath, 0o755);

  // Copy metallib bundle
  const outputMetallibPath = path.join(outputDir, 'mlx-swift_Cmlx.bundle');
  if (fs.existsSync(metallibBundlePath)) {
    spawnSync('cp', ['-R', metallibBundlePath, outputMetallibPath]);
  }

  log(`Helper copied to ${outputBinaryPath}`);
}

function ensureModelFiles() {
  const os = require('os');
  const homeDir = os.homedir();

  // Model paths for prod and dev
  const prodModelDir = path.join(homeDir, '.aglit-ai', 'models', 'kokoro');
  const devModelDir = path.join(homeDir, '.aglit-ai-dev', 'models', 'kokoro');

  const requiredFiles = ['kokoro-v1_0.safetensors', 'voices.npz'];

  // Check if prod models exist
  const prodModelsExist = requiredFiles.every(f => fs.existsSync(path.join(prodModelDir, f)));

  if (!prodModelsExist) {
    log('WARNING: MLX model files not found at ' + prodModelDir);
    log('Download them from: https://huggingface.co/hexgrad/Kokoro-82M');
    log('  - kokoro-v1_0.safetensors');
    log('  - voices.npz (from voices/ directory)');
    return false;
  }

  // For dev builds, ensure dev path has access to models (symlink if needed)
  if (isDevBuild) {
    const devModelsExist = requiredFiles.every(f => fs.existsSync(path.join(devModelDir, f)));

    if (!devModelsExist) {
      // Create symlink from dev to prod models
      const devModelsParent = path.dirname(devModelDir);
      fs.mkdirSync(devModelsParent, { recursive: true });

      try {
        // Remove existing dir/symlink if present
        if (fs.existsSync(devModelDir)) {
          fs.rmSync(devModelDir, { recursive: true });
        }
        fs.symlinkSync(prodModelDir, devModelDir);
        log(`Symlinked dev models: ${devModelDir} -> ${prodModelDir}`);
      } catch (err) {
        log(`WARNING: Failed to symlink dev models: ${err.message}`);
        log('You may need to manually copy models to ' + devModelDir);
      }
    }
  }

  log('Model files verified.');
  return true;
}

function main() {
  try {
    const built = ensureSwiftBinary();
    if (built) {
      copyBinaryToDist();
      ensureModelFiles();
      log('Kokoro TTS helper ready.');
    }
  } catch (error) {
    console.error('Failed to build kokoro-tts-helper:', error);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };
