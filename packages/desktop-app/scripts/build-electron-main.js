#!/usr/bin/env node

const esbuild = require('esbuild');
const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');
const { resolveElectronDistDir } = require('./utils/electron-dist-paths');

const packageDir = path.resolve(__dirname, '..');
const electronDir = path.join(packageDir, 'electron');
const distDir = resolveElectronDistDir({ packageDir });
const outDir = path.join(distDir, 'desktop-app', 'electron');

const entryPoints = {
  main: path.join(electronDir, 'main.ts'),
  preload: path.join(electronDir, 'preload.ts'),
  'preload-session-overlay': path.join(electronDir, 'preload-session-overlay.ts'),
  'preload-screen-overlay': path.join(electronDir, 'preload-screen-overlay.ts'),
};

for (const [name, entry] of Object.entries(entryPoints)) {
  if (!fs.existsSync(entry)) {
    console.error(`[build-electron-main] Entry point not found for ${name}: ${entry}`);
    process.exit(1);
  }
}

if (!fs.existsSync(outDir)) {
  fs.mkdirSync(outDir, { recursive: true });
}

const isProd = process.env.NODE_ENV === 'production';
const enableSourceMaps = process.env.AGLIT_ELECTRON_SOURCEMAP === '1';
const targetPlatform = (
  process.env.AGLIT_DESKTOP_TARGET_OS ||
  process.env.AGLIT_TARGET_PLATFORM ||
  process.platform ||
  ''
).toLowerCase();
const forceBundleRobotjs = process.env.AGLIT_BUNDLE_ROBOTJS === '1';

// RobotJS is a Linux-only dependency; bundling it on macOS/Windows causes build failures because the native
// binary isn't present. Skip it unless we're explicitly building for Linux (or force-enabled via env).
const shouldBundleRobotjs = forceBundleRobotjs || targetPlatform === 'linux';

const externalModules = [
  'electron',
  'better-sqlite3',
  'get-windows',
  '@mapbox/node-pre-gyp',
  'mock-aws-s3',
  'aws-sdk',
  'nock',
  'playwright',
  'ws',
  'fluent-ffmpeg',
  '@ffmpeg-installer/ffmpeg',
  'node-pty',
  'sharp',
  'semver',
  'detect-libc',
  'onnxruntime-node',
  '@xenova/transformers',
  '@aglit-ai/sdk',
  '@aglit-ai/sdk/dist/ipc-client',
];

if (!shouldBundleRobotjs) {
  externalModules.push('@hurdlegroup/robotjs');
}

function ensureWorkspaceDependency(packageName, buildScript) {
  try {
    require.resolve(packageName, { paths: [packageDir] });
    return;
  } catch (error) {
    const code = error && typeof error === 'object' ? error.code : null;
    if (code !== 'MODULE_NOT_FOUND') {
      throw error;
    }
  }

  console.log(`[build-electron-main] Building missing workspace dependency: ${packageName}`);
  execSync(`pnpm --filter ${packageName} run ${buildScript}`, {
    cwd: path.resolve(packageDir, '..', '..'),
    stdio: 'inherit',
    env: process.env,
  });
}

async function build() {
  try {
    ensureWorkspaceDependency(
      '@aglit-ai/default-workspace',
      isProd ? 'build' : 'build:dev'
    );

    // Type-check first to catch TypeScript errors before bundling
    // esbuild only transpiles and doesn't perform type checking
    const skipTypeCheck = process.env.AGLIT_SKIP_ELECTRON_TYPE_CHECK === '1';
    if (!skipTypeCheck) {
      console.log('[build-electron-main] Running TypeScript type check...');
      try {
        execSync('npx tsc -p tsconfig.electron.json --noEmit', {
          cwd: packageDir,
          stdio: 'inherit',
        });
        console.log('[build-electron-main] Type check passed');
      } catch (typeError) {
        console.error('[build-electron-main] TypeScript type check failed');
        process.exit(1);
      }
    }

    // Write to a temporary directory and atomically replace the target dir to
    // avoid consumers (e.g., electron-builder) observing a half-written bundle.
    // Use a per-process temp dir to avoid races when file watchers trigger back-to-back rebuilds.
    const tempOutDir = path.join(outDir, '..', `_electron-tmp-${process.pid}`);
    if (fs.existsSync(tempOutDir)) {
      fs.rmSync(tempOutDir, { recursive: true, force: true });
    }
    await esbuild.build({
      entryPoints,
      bundle: true,
      platform: 'node',
      target: 'node20',
      format: 'cjs',
      outdir: tempOutDir,
      outbase: electronDir,
      entryNames: '[name]',
      minify: isProd,
      treeShaking: true,
      sourcemap: enableSourceMaps,
      logLevel: 'info',
      external: externalModules,
    });

    // Replace old output atomically
    if (fs.existsSync(outDir)) {
      // On macOS, we sometimes race with file watchers briefly holding onto files
      // in the output folder, causing rmSync to throw ENOTEMPTY/EBUSY. Retrying
      // keeps dev-watch stable instead of crashing nodemon.
      const retryableCodes = new Set(['ENOTEMPTY', 'EBUSY', 'EPERM']);
      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
          break;
        } catch (error) {
          const code = error && typeof error === 'object' ? error.code : null;
          if (!retryableCodes.has(code)) {
            throw error;
          }
          if (attempt === 9) {
            throw error;
          }
          // Exponential-ish backoff, capped.
          const delayMs = Math.min(500, 50 * (attempt + 1));
          await new Promise(resolve => setTimeout(resolve, delayMs));
        }
      }
    }
    fs.renameSync(tempOutDir, outDir);

    console.log(`[build-electron-main] Wrote bundled Electron files to ${outDir}`);
  } catch (error) {
    console.error('[build-electron-main] esbuild failed');
    console.error(error);
    process.exit(1);
  }
}

build();
