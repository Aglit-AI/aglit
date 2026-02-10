#!/usr/bin/env node

/**
 * Smoke test that local dev can reproduce the same dependency/runtime behavior as the
 * packaged desktop app, focused on Kokoro (Swift/MLX) + Gemini CLI.
 *
 * Run from repo root:
 *   pnpm --filter @aglit-ai/desktop-app run smoke:prod-deps
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');

function fail(message) {
  console.error(`\n[smoke-prod-deps] FAIL: ${message}`);
  process.exit(1);
}

function ok(message) {
  console.log(`[smoke-prod-deps] OK: ${message}`);
}

function fileExists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function runNode({ nodePath, args, cwd }) {
  return execFileSync(nodePath, args, {
    cwd,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
}

async function waitForKokoroHelperReady({ helperPath, metalDir, modelDir, timeoutMs }) {
  return new Promise(resolve => {
    const env = {
      ...process.env,
      KOKORO_MODEL_PATH: modelDir,
      AGLIT_KOKORO_SWIFT_VERBOSE: '',
      AGLIT_KOKORO_SWIFT_LOG_PATH: path.resolve(process.cwd(), 'kokoro-tts-helper.smoke.log'),
    };

    const child = spawn(helperPath, [], {
      cwd: metalDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let resolved = false;
    const done = result => {
      if (resolved) return;
      resolved = true;
      try {
        child.kill('SIGTERM');
      } catch {}
      resolve(result);
    };

    const timer = setTimeout(() => {
      done({ ok: false, error: `timeout after ${timeoutMs}ms` });
    }, timeoutMs);

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', line => {
      try {
        const obj = JSON.parse(line);
        if (obj && obj.ready) {
          clearTimeout(timer);
          done({ ok: true });
        } else if (obj && obj.error && obj.id === 'init') {
          clearTimeout(timer);
          done({ ok: false, error: String(obj.error) });
        }
      } catch {
        // ignore non-JSON
      }
    });

    child.on('error', err => {
      clearTimeout(timer);
      done({ ok: false, error: err.message });
    });

    child.on('exit', (code, signal) => {
      if (resolved) return;
      clearTimeout(timer);
      done({ ok: false, error: `exited early (code=${code}, signal=${signal})` });
    });
  });
}

async function main() {
  const desktopAppDir = path.resolve(__dirname, '..');

  // 1) Build runtime emulation root and run Gemini CLI via bundled Node.
  const { prepareDevRuntimeEmulationRoot } = require('./prepare-dev-runtime-emulation');
  const runtime = prepareDevRuntimeEmulationRoot();
  const runtimeRoot = runtime.runtimeRoot;
  const nodePath = path.join(
    runtimeRoot,
    'dist-electron',
    'runtime',
    process.platform === 'win32' ? 'node.exe' : 'node'
  );

  if (!fileExists(nodePath)) {
    fail(`bundled node runtime missing at ${nodePath}`);
  }

  const geminiCli = path.join(
    runtimeRoot,
    'node_modules',
    '@google',
    'gemini-cli',
    'dist',
    'index.js'
  );
  if (!fileExists(geminiCli)) {
    fail(`gemini cli missing at ${geminiCli}`);
  }

  const version = runNode({ nodePath, args: [geminiCli, '--version'], cwd: runtimeRoot }).trim();
  if (!version) {
    fail('gemini --version returned empty output');
  }
  ok(`gemini --version => ${version}`);

  // 2) Verify gemini-cli-core is NOT patched to import mime/lite.js (breaks mime@4 exports).
  const fileUtils = path.join(
    runtimeRoot,
    'node_modules',
    '@google',
    'gemini-cli-core',
    'dist',
    'src',
    'utils',
    'fileUtils.js'
  );
  if (!fileExists(fileUtils)) {
    fail(`gemini-cli-core fileUtils missing at ${fileUtils}`);
  }
  const fileUtilsText = fs.readFileSync(fileUtils, 'utf8');
  if (fileUtilsText.includes('mime/lite.js')) {
    fail(`gemini-cli-core imports mime/lite.js (must be mime/lite): ${fileUtils}`);
  }
  ok('gemini-cli-core imports mime/lite (not mime/lite.js)');

  // Extra: ensure mime/lite resolves under gemini-cli-core dependency graph.
  const geminiCoreDir = path.join(runtimeRoot, 'node_modules', '@google', 'gemini-cli-core');
  try {
    runNode({
      nodePath,
      cwd: geminiCoreDir,
      args: [
        '--input-type=module',
        '-e',
        "import('mime/lite').then(()=>process.exit(0)).catch(()=>process.exit(1))",
      ],
    });
  } catch {
    fail('mime/lite failed to import from @google/gemini-cli-core context');
  }
  ok('mime/lite import works from @google/gemini-cli-core context');

  // 3) Kokoro helper artifacts exist and (if models are present) can reach ready.
  if (process.platform === 'darwin') {
    const helperPath = path.resolve(
      desktopAppDir,
      'dist-electron',
      'desktop-app',
      'bin',
      'kokoro-tts-helper'
    );
    const metalDir = path.resolve(
      desktopAppDir,
      'dist-electron',
      'desktop-app',
      'bin',
      'mlx-swift_Cmlx.bundle',
      'Contents',
      'Resources'
    );
    const metallib = path.join(metalDir, 'default.metallib');

    if (!fileExists(helperPath)) fail(`kokoro helper missing at ${helperPath}`);
    if (!fileExists(metallib)) fail(`kokoro metallib missing at ${metallib}`);
    ok('kokoro helper + metallib present');

    const modelDir = path.join(
      os.homedir(),
      'Library',
      'Application Support',
      'Aglit AI',
      'models',
      'kokoro'
    );
    const modelFile = path.join(modelDir, 'kokoro-v1_0.safetensors');
    const voicesFile = path.join(modelDir, 'voices.npz');
    if (fileExists(modelFile) && fileExists(voicesFile)) {
      const result = await waitForKokoroHelperReady({
        helperPath,
        metalDir,
        modelDir,
        timeoutMs: 60000,
      });
      if (!result.ok) fail(`kokoro helper failed to become ready: ${result.error}`);
      ok('kokoro helper reached ready');
    } else {
      console.log(
        '[smoke-prod-deps] SKIP: kokoro models not present in userData; helper ready check skipped'
      );
      console.log(`[smoke-prod-deps] SKIP: expected ${modelFile} and ${voicesFile}`);
    }
  } else {
    console.log('[smoke-prod-deps] SKIP: kokoro helper check only runs on darwin');
  }

  console.log('\n[smoke-prod-deps] PASS');
}

main().catch(error => {
  fail(error && error.stack ? error.stack : String(error));
});
