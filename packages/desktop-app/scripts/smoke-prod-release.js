#!/usr/bin/env node

/**
 * Release smoke test runner for a packaged desktop build.
 *
 * Runs:
 * 1) scripts/smoke-prod-deps.js (Gemini CLI + Whisper server boot + Kokoro helper boot on macOS)
 * 2) scripts/smoke-prod-canary.js (launch packaged app + SDK IPC + TTS/STT + JS custom tool)
 *
 * Intended to be invoked by deploy scripts right after packaging.
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function fail(message) {
  console.error(`\n[smoke-prod-release] FAIL: ${message}`);
  process.exit(1);
}

function ok(message) {
  console.log(`[smoke-prod-release] OK: ${message}`);
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function runStep(label, scriptPath, env) {
  console.log(`\n[smoke-prod-release] ▶ ${label}\n`);
  const result = spawnSync(process.execPath, [scriptPath], {
    env,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    fail(`${label} failed (exit=${result.status})`);
  }
  ok(`${label} passed`);
}

function main() {
  const scriptsDir = __dirname;
  const depsScript = path.join(scriptsDir, 'smoke-prod-deps.js');
  const canaryScript = path.join(scriptsDir, 'smoke-prod-canary.js');

  const resourcesRoot = (process.env.AGLIT_SMOKE_APP_RESOURCES_ROOT || '').trim();
  if (!resourcesRoot) {
    fail(
      'AGLIT_SMOKE_APP_RESOURCES_ROOT is required (packaged app Contents/Resources or unpacked resources dir).'
    );
  }

  const overrideUserData = (process.env.AGLIT_SMOKE_USER_DATA_PATH || '').trim();
  const smokeUserData = overrideUserData
    ? path.resolve(overrideUserData)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-smoke-release-userdata-'));
  ensureDir(smokeUserData);
  ok(`using smoke userData: ${smokeUserData}`);

  const env = {
    ...process.env,
    AGLIT_SMOKE_USER_DATA_PATH: smokeUserData,
  };

  runStep('prod-deps', depsScript, env);
  runStep('prod-canary', canaryScript, env);

  console.log('\n[smoke-prod-release] PASS');
}

main();
