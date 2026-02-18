#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { needsRebuild, forceRebuild } = require('./swift-build-cache');

const packageDir = path.resolve(__dirname, '..');
const helperSourceDir = path.join(packageDir, 'native', 'kokoro-tts-helper');
const outputDir = path.join(packageDir, 'dist-electron', 'desktop-app', 'bin');
const outputBinaryPath = path.join(outputDir, 'kokoro-tts-helper');

// Check if we're building for dev or prod
const isDevBuild = process.argv.includes('--dev') || process.env.AGLIT_DEV_BUILD === '1';
const buildConfig = isDevBuild ? 'debug' : 'release';

const binaryPath = path.join(helperSourceDir, '.build', buildConfig, 'kokoro-tts-helper');
const libKokoroSwiftPath = path.join(
  helperSourceDir,
  '.build',
  buildConfig,
  'libKokoroSwift.dylib'
);
const libMisakiSwiftPath = path.join(
  helperSourceDir,
  '.build',
  buildConfig,
  'libMisakiSwift.dylib'
);

const metallibBundlePath = path.join(
  helperSourceDir,
  '.build',
  buildConfig,
  'mlx-swift_Cmlx.bundle'
);
const REQUIRED_SWIFTPM_BUNDLES = [
  'KokoroSwift_KokoroSwift.bundle',
  'MisakiSwift_MisakiSwift.bundle',
  'ZIPFoundation_ZIPFoundation.bundle',
];
const THIRD_PARTY_DYNAMIC_MANIFESTS = [
  {
    name: 'kokoro-ios',
    manifestPath: path.join(helperSourceDir, '.build', 'checkouts', 'kokoro-ios', 'Package.swift'),
  },
  {
    name: 'MisakiSwift',
    manifestPath: path.join(helperSourceDir, '.build', 'checkouts', 'MisakiSwift', 'Package.swift'),
  },
];

function log(message) {
  console.log(`[kokoro-tts-helper] ${message}`);
}

function listSwiftPmBundles(buildDir) {
  try {
    const entries = fs.readdirSync(buildDir, { withFileTypes: true });
    return entries.filter(e => e.isDirectory() && e.name.endsWith('.bundle')).map(e => e.name);
  } catch {
    return [];
  }
}

function resolveHomePath(input, homeDir) {
  if (!input) return input;
  if (input === '~') return homeDir;
  if (input.startsWith('~/')) return path.join(homeDir, input.slice(2));
  return input;
}

function resolveUserDataRoot(devBuild) {
  const os = require('os');
  const homeDir = os.homedir();
  const envPath = resolveHomePath(process.env.AGLIT_USER_DATA_PATH, homeDir);
  if (envPath) {
    return envPath;
  }

  const suffix = devBuild ? ' (Dev)' : '';
  if (process.platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', `Aglit AI${suffix}`);
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, `Aglit AI${suffix}`);
  }
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return path.join(xdgConfig, `Aglit AI${suffix}`);
}

function resolveBinaryDeps(targetBinaryPath) {
  try {
    if (!fs.existsSync(targetBinaryPath)) {
      return { needsKokoroSwift: false, needsMisakiSwift: false };
    }
    const result = spawnSync('otool', ['-L', targetBinaryPath], { encoding: 'utf8' });
    const output = `${result.stdout || ''}\n${result.stderr || ''}`;
    return {
      needsKokoroSwift: /@rpath\/libKokoroSwift\.dylib/i.test(output),
      needsMisakiSwift: /@rpath\/libMisakiSwift\.dylib/i.test(output),
    };
  } catch {
    return { needsKokoroSwift: false, needsMisakiSwift: false };
  }
}

function inspectBuildArtifacts() {
  const missing = [];
  const buildDir = path.dirname(binaryPath);

  if (!fs.existsSync(binaryPath)) {
    missing.push(binaryPath);
    return { missing };
  }

  const deps = resolveBinaryDeps(binaryPath);
  if (deps.needsKokoroSwift && !fs.existsSync(libKokoroSwiftPath)) {
    missing.push(libKokoroSwiftPath);
  }
  if (deps.needsMisakiSwift && !fs.existsSync(libMisakiSwiftPath)) {
    missing.push(libMisakiSwiftPath);
  }

  for (const bundleName of REQUIRED_SWIFTPM_BUNDLES) {
    const bundlePath = path.join(buildDir, bundleName);
    if (!fs.existsSync(bundlePath)) {
      missing.push(bundlePath);
    }
  }

  return { missing };
}

function ensureMetallibBundlePresent() {
  const metallibPath = path.join(metallibBundlePath, 'Contents', 'Resources', 'default.metallib');
  if (!fs.existsSync(metallibPath)) {
    log('Metallib bundle not found, searching for it...');

    // Possible locations for the metallib bundle
    const metallibSources = [
      // From KokoroTestApp build (if user built it)
      '/tmp/KokoroBuild/Build/Products/Release/KokoroTestApp.app/Contents/Resources/mlx-swift_Cmlx.bundle',
      // From project resources directory (if committed)
      path.join(helperSourceDir, 'Resources', 'mlx-swift_Cmlx.bundle'),
      // From user data resources (if user copied it)
      path.join(resolveUserDataRoot(isDevBuild), 'resources', 'mlx-swift_Cmlx.bundle'),
    ];

    let copied = false;
    for (const source of metallibSources) {
      if (fs.existsSync(source)) {
        log(`Found metallib at ${source}`);
        fs.mkdirSync(path.dirname(metallibBundlePath), { recursive: true });
        // Remove existing to avoid nested copy
        if (fs.existsSync(metallibBundlePath)) {
          fs.rmSync(metallibBundlePath, { recursive: true, force: true });
        }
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

      // Shipping a macOS build without the metallib results in MLX startup timeouts at runtime.
      // Fail production packaging early so we don't publish a broken Kokoro MLX build.
      if (!isDevBuild && process.env.AGLIT_ALLOW_MISSING_KOKORO_METALLIB !== '1') {
        throw new Error(
          'Missing MLX metallib bundle (default.metallib). ' +
            'Set AGLIT_ALLOW_MISSING_KOKORO_METALLIB=1 to bypass for local dev only.'
        );
      }
    }
  }

  // Re-check after attempting to locate/copy.
  if (!fs.existsSync(metallibPath)) {
    if (!isDevBuild && process.env.AGLIT_ALLOW_MISSING_KOKORO_METALLIB !== '1') {
      throw new Error(`Missing MLX metallib bundle at ${metallibPath}`);
    }
  }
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

  const missingArtifacts = inspectBuildArtifacts().missing;
  const binaryDeps = resolveBinaryDeps(binaryPath);
  const linksDynamicKokoroDeps = binaryDeps.needsKokoroSwift || binaryDeps.needsMisakiSwift;
  const shouldRebuild =
    forceRebuild() ||
    needsRebuild(binaryPath, helperSourceDir, 'kokoro-tts-helper') ||
    missingArtifacts.length > 0 ||
    linksDynamicKokoroDeps;

  if (!shouldRebuild) {
    ensureMetallibBundlePresent();
    return true;
  }

  if (missingArtifacts.length > 0) {
    log(`Missing build artifacts detected, rebuilding:\n  - ${missingArtifacts.join('\n  - ')}`);
  }
  if (linksDynamicKokoroDeps) {
    log(
      'Helper currently links dynamic Kokoro/Misaki dylibs; rebuilding with static-linked Swift packages to avoid MLX runtime duplication.'
    );
  }

  const resolveResult = spawnSync('swift', ['package', 'resolve'], {
    cwd: helperSourceDir,
    stdio: 'inherit',
  });
  if (resolveResult.error) {
    throw new Error(`Failed to run "swift package resolve": ${resolveResult.error.message}`);
  }
  if (resolveResult.status !== 0) {
    throw new Error('Failed to resolve Swift package dependencies for kokoro-tts-helper.');
  }

  patchThirdPartyDynamicManifests();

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

  const postBuildDeps = resolveBinaryDeps(binaryPath);
  if (postBuildDeps.needsKokoroSwift || postBuildDeps.needsMisakiSwift) {
    throw new Error(
      'Kokoro helper still links dynamic Kokoro/Misaki dylibs after rebuild. ' +
        'This can load duplicate MLX runtimes and cause synthesis crashes.'
    );
  }

  const remainingMissing = inspectBuildArtifacts().missing;
  if (remainingMissing.length > 0) {
    throw new Error(
      `Kokoro TTS helper build output is incomplete after swift build:\n  - ${remainingMissing.join('\n  - ')}`
    );
  }

  ensureMetallibBundlePresent();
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

  // Copy required dylibs next to the helper binary only when the helper depends on them via @rpath.
  // Some builds link Kokoro/Misaki statically, in which case these dylibs won't exist.
  const deps = resolveBinaryDeps(binaryPath);

  const dylibsToCopy = [];
  if (deps.needsKokoroSwift)
    dylibsToCopy.push({ src: libKokoroSwiftPath, name: 'libKokoroSwift.dylib' });
  if (deps.needsMisakiSwift)
    dylibsToCopy.push({ src: libMisakiSwiftPath, name: 'libMisakiSwift.dylib' });

  for (const { src, name } of dylibsToCopy) {
    if (!fs.existsSync(src)) {
      throw new Error(
        `Kokoro TTS helper depends on @rpath/${name} but it was not produced by the Swift build.\n` +
          `Missing: ${src}`
      );
    }
    const dest = path.join(outputDir, name);
    fs.copyFileSync(src, dest);
    fs.chmodSync(dest, 0o755);
  }
  const staleDylibs = ['libKokoroSwift.dylib', 'libMisakiSwift.dylib'];
  for (const dylibName of staleDylibs) {
    const shouldExist = dylibsToCopy.some(item => item.name === dylibName);
    if (!shouldExist) {
      const stalePath = path.join(outputDir, dylibName);
      if (fs.existsSync(stalePath)) {
        fs.rmSync(stalePath, { force: true });
      }
    }
  }

  // Copy metallib bundle (remove existing to avoid nested copy)
  const outputMetallibPath = path.join(outputDir, 'mlx-swift_Cmlx.bundle');
  if (fs.existsSync(metallibBundlePath)) {
    if (fs.existsSync(outputMetallibPath)) {
      fs.rmSync(outputMetallibPath, { recursive: true, force: true });
    }
    spawnSync('cp', ['-R', metallibBundlePath, outputMetallibPath]);
  }

  // SwiftPM resources are emitted as *.bundle directories next to the compiled binary.
  //
  // IMPORTANT: SwiftPM also hardcodes an absolute fallback path to the build machine's
  // `.build/.../*.bundle` in the generated `resource_bundle_accessor.swift`. That can make
  // local smoke tests pass even when the bundles are missing from the packaged app.
  //
  // Customer machines do not have our repo build output, so we must copy these bundles
  // next to the packaged helper binary.
  const buildDir = path.dirname(binaryPath);
  const bundles = listSwiftPmBundles(buildDir).filter(name => name !== 'mlx-swift_Cmlx.bundle');
  if (bundles.length === 0) {
    log(`WARNING: No SwiftPM resource bundles found under ${buildDir}`);
  } else {
    for (const bundleName of bundles) {
      const src = path.join(buildDir, bundleName);
      const dest = path.join(outputDir, bundleName);
      if (fs.existsSync(dest)) {
        fs.rmSync(dest, { recursive: true, force: true });
      }
      spawnSync('cp', ['-R', src, dest]);
    }
    log(`Copied SwiftPM resource bundles: ${bundles.join(', ')}`);
  }

  const outputMetallibFile = path.join(
    outputMetallibPath,
    'Contents',
    'Resources',
    'default.metallib'
  );
  if (
    !fs.existsSync(outputMetallibFile) &&
    process.env.AGLIT_ALLOW_MISSING_KOKORO_METALLIB !== '1'
  ) {
    throw new Error(
      `Kokoro metallib missing from dist output: ${outputMetallibFile}. ` +
        'This will cause Kokoro MLX startup to hang/timeout in packaged builds.'
    );
  }

  log(`Helper copied to ${outputBinaryPath}`);
}

function patchThirdPartyDynamicManifests() {
  for (const { name, manifestPath } of THIRD_PARTY_DYNAMIC_MANIFESTS) {
    if (!fs.existsSync(manifestPath)) {
      continue;
    }
    const original = fs.readFileSync(manifestPath, 'utf8');
    if (!original.includes('type: .dynamic')) {
      continue;
    }
    const patched = original.replace(/^(\s*)type:\s*\.dynamic,\s*$/gm, '');
    if (patched !== original) {
      try {
        fs.chmodSync(manifestPath, 0o644);
      } catch {
        // Best-effort: SwiftPM checkouts can be read-only; write may still work on some setups.
      }
      fs.writeFileSync(manifestPath, patched, 'utf8');
      log(`Patched ${name} manifest to static/automatic library type.`);
    }
  }
}

function ensureModelFiles() {
  const prodRoot = resolveUserDataRoot(false);
  const devRoot = resolveUserDataRoot(true);

  const prodModelDir = path.join(prodRoot, 'models', 'kokoro');
  const devModelDir = path.join(devRoot, 'models', 'kokoro');
  const activeModelDir = isDevBuild ? devModelDir : prodModelDir;

  const requiredFiles = ['kokoro-v1_0.safetensors', 'voices.npz'];
  const modelsExist = requiredFiles.every(f => fs.existsSync(path.join(activeModelDir, f)));

  if (!modelsExist) {
    log('WARNING: MLX model files not found at ' + activeModelDir);
    log('Download them from: https://huggingface.co/hexgrad/Kokoro-82M');
    log('  - kokoro-v1_0.safetensors');
    log('  - voices.npz (from voices/ directory)');
    if (isDevBuild && prodModelDir !== devModelDir) {
      const prodModelsExist = requiredFiles.every(f => fs.existsSync(path.join(prodModelDir, f)));
      if (prodModelsExist) {
        const devModelsParent = path.dirname(devModelDir);
        fs.mkdirSync(devModelsParent, { recursive: true });
        try {
          if (fs.existsSync(devModelDir)) {
            fs.rmSync(devModelDir, { recursive: true });
          }
          fs.symlinkSync(prodModelDir, devModelDir);
          log(`Symlinked dev models: ${devModelDir} -> ${prodModelDir}`);
          return true;
        } catch (err) {
          log(`WARNING: Failed to symlink dev models: ${err.message}`);
          log('You may need to manually copy models to ' + devModelDir);
        }
      }
    }
    return false;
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
