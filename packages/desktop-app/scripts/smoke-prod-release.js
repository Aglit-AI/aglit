#!/usr/bin/env node

/**
 * Release smoke test runner for a packaged desktop build.
 *
 * Runs:
 * 1) scripts/smoke-prod-deps.js (Gemini CLI + cloudflared quick tunnel startup + Whisper/Kokoro)
 * 2) scripts/smoke-prod-canary.js (launch packaged app + SDK IPC + TTS/STT + JS custom tool)
 *    - Runs full provider OAuth + provider chat E2E by default.
 *    - Also verifies one create-chat bootstrap message asks the app to finish
 *      Codex/Claude/Gemini setup and execute exactly one command.
 *
 * Intended to be invoked by deploy scripts right after packaging.
 *
 * Optional env:
 * - AGLIT_SMOKE_SKIP_PROD_CANARY=1 (run prod-deps only; skip prod-canary)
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
  const allowSkipProdCanary = (process.env.AGLIT_ALLOW_PROD_SMOKE_CANARY_SKIP || '').trim() === '1';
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
    AGLIT_SMOKE_OAUTH_PROVIDERS: (
      process.env.AGLIT_SMOKE_OAUTH_PROVIDERS || 'gemini,claude,codex'
    ).trim(),
    AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN: (
      process.env.AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN || '1'
    ).trim(),
    AGLIT_SMOKE_RESET_PROVIDER_AUTH: (process.env.AGLIT_SMOKE_RESET_PROVIDER_AUTH || '1').trim(),
    AGLIT_SMOKE_RESET_HOST_PROVIDER_AUTH: (
      process.env.AGLIT_SMOKE_RESET_HOST_PROVIDER_AUTH || '1'
    ).trim(),
    AGLIT_SMOKE_RESET_CLAUDE_KEYCHAIN: (
      process.env.AGLIT_SMOKE_RESET_CLAUDE_KEYCHAIN || (process.platform === 'darwin' ? '1' : '0')
    ).trim(),
    AGLIT_SMOKE_OAUTH_REQUIRE_RETRY_LAUNCH: (
      process.env.AGLIT_SMOKE_OAUTH_REQUIRE_RETRY_LAUNCH || '1'
    ).trim(),
    AGLIT_SMOKE_OAUTH_REQUIRE_PROMPT_EVIDENCE: (
      process.env.AGLIT_SMOKE_OAUTH_REQUIRE_PROMPT_EVIDENCE || '1'
    ).trim(),
    AGLIT_SMOKE_OAUTH_REQUIRE_CLICK_EVIDENCE: (
      process.env.AGLIT_SMOKE_OAUTH_REQUIRE_CLICK_EVIDENCE || '1'
    ).trim(),
    AGLIT_SMOKE_OAUTH_AUTO_COMPLETE: (process.env.AGLIT_SMOKE_OAUTH_AUTO_COMPLETE || '1').trim(),
    AGLIT_SMOKE_SKIP_OAUTH_CANARY: (process.env.AGLIT_SMOKE_SKIP_OAUTH_CANARY || '0').trim(),
    AGLIT_SMOKE_OAUTH_ALLOW_NAVIGATE_FALLBACK: (
      process.env.AGLIT_SMOKE_OAUTH_ALLOW_NAVIGATE_FALLBACK || '0'
    ).trim(),
    AGLIT_SMOKE_OAUTH_AUTOMATION_TIMEOUT_MS: (
      process.env.AGLIT_SMOKE_OAUTH_AUTOMATION_TIMEOUT_MS || ''
    ).trim(),
    AGLIT_SMOKE_REQUIRE_SETUP_CHAT_BOOTSTRAP_CANARY: (
      process.env.AGLIT_SMOKE_REQUIRE_SETUP_CHAT_BOOTSTRAP_CANARY || '1'
    ).trim(),
    AGLIT_SMOKE_SETUP_CHAT_PROVIDER: (process.env.AGLIT_SMOKE_SETUP_CHAT_PROVIDER || '').trim(),
    AGLIT_SMOKE_SETUP_CHAT_TIMEOUT_MS: (process.env.AGLIT_SMOKE_SETUP_CHAT_TIMEOUT_MS || '').trim(),
    AGLIT_SMOKE_REQUIRE_PROVIDER_CHAT_E2E: (
      process.env.AGLIT_SMOKE_REQUIRE_PROVIDER_CHAT_E2E || '1'
    ).trim(),
    AGLIT_SMOKE_REQUIRE_BROWSER_YAHOO_CANARY: (
      process.env.AGLIT_SMOKE_REQUIRE_BROWSER_YAHOO_CANARY || '1'
    ).trim(),
  };
  const skipProdCanary = (process.env.AGLIT_SMOKE_SKIP_PROD_CANARY || '').trim() === '1';
  if (skipProdCanary && !allowSkipProdCanary) {
    fail(
      'AGLIT_SMOKE_SKIP_PROD_CANARY=1 is blocked by default for production smoke; set AGLIT_ALLOW_PROD_SMOKE_CANARY_SKIP=1 to override'
    );
  }

  runStep('prod-deps', depsScript, env);
  if (skipProdCanary) {
    ok('skipping prod-canary (AGLIT_SMOKE_SKIP_PROD_CANARY=1)');
  } else {
    runStep('prod-canary', canaryScript, env);
  }

  console.log('\n[smoke-prod-release] PASS');
}

main();
