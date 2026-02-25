#!/usr/bin/env node

/**
 * Production canary: connects to a running prod app and validates provider OAuth login
 * + tool use for Gemini, Claude, and Codex via windowed chat sessions.
 *
 * If the prod app is not already running, set AGLIT_SMOKE_APP_EXEC_PATH to auto-launch it.
 *
 * Inputs:
 * - AGLIT_SMOKE_USER_DATA_PATH: prod app userData dir (auto-detected from platform defaults if unset)
 * - AGLIT_SMOKE_OAUTH_PROVIDERS: defaults to gemini,claude,codex
 * - AGLIT_SMOKE_RESET_PROVIDER_AUTH: defaults to 0 (prod canary uses current credential state)
 * - AGLIT_SMOKE_RESET_HOST_PROVIDER_AUTH: defaults to 0 (never wipe host-machine creds)
 * - AGLIT_SMOKE_RESET_CLAUDE_KEYCHAIN: defaults to 0
 * - AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN: defaults to 0 (don't force logout; verify current state)
 * - AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN_STATUS: defaults to 1
 * - AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN_STATUS_AFTER_LLM_E2E: defaults to 1
 * - AGLIT_SMOKE_WORKER_TIMEOUT_MS: defaults to 900000 (15 min)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

function fail(message) {
  console.error(`\n[smoke-prod-canary] FAIL: ${message}`);
  process.exit(1);
}

function ok(message) {
  console.log(`[smoke-prod-canary] OK: ${message}`);
}

function fileExists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function getDefaultProdUserDataPath() {
  const appName = 'Aglit AI';
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', appName);
  }
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || process.env.LOCALAPPDATA || os.homedir();
    return path.join(base, appName);
  }
  return path.join(os.homedir(), '.config', appName);
}

function waitForFile(filePath, timeoutMs = 120_000, pollMs = 500) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(resolve => {
    const tick = () => {
      if (fileExists(filePath)) {
        resolve(true);
        return;
      }
      if (Date.now() >= deadline) {
        resolve(false);
        return;
      }
      setTimeout(tick, pollMs);
    };
    tick();
  });
}

function stopLaunchedApp(child) {
  if (!child || !child.pid) {
    return;
  }
  try {
    if (process.platform === 'win32') {
      process.kill(child.pid, 'SIGTERM');
      return;
    }
    // Detached child starts a new process group; negative pid targets the group.
    process.kill(-child.pid, 'SIGTERM');
  } catch {}
}

async function main() {
  const overrideUserData = (process.env.AGLIT_SMOKE_USER_DATA_PATH || '').trim();
  const prodUserData = overrideUserData
    ? path.resolve(overrideUserData)
    : getDefaultProdUserDataPath();

  if (!fileExists(prodUserData)) {
    fail(`prod userData not found at ${prodUserData} — set AGLIT_SMOKE_USER_DATA_PATH to override`);
  }

  const ipcConfigPath = path.join(prodUserData, 'ipc', 'sdk-ipc.json');
  let launchedApp = null;
  if (!fileExists(ipcConfigPath)) {
    const appExecPath = (process.env.AGLIT_SMOKE_APP_EXEC_PATH || '').trim();
    if (!appExecPath || !fileExists(appExecPath)) {
      fail(`IPC config not found at ${ipcConfigPath} — is the prod app running?`);
    }

    const launchTimeoutMs = Math.max(
      10_000,
      Number.parseInt((process.env.AGLIT_SMOKE_APP_LAUNCH_TIMEOUT_MS || '120000').trim(), 10) ||
        120_000
    );
    ok(`IPC config missing; launching packaged app: ${appExecPath}`);
    launchedApp = spawn(appExecPath, [], {
      env: {
        ...process.env,
        AGLIT_USER_DATA_PATH: prodUserData,
      },
      detached: process.platform !== 'win32',
      stdio: 'ignore',
    });
    launchedApp.unref();

    const ready = await waitForFile(ipcConfigPath, launchTimeoutMs);
    if (!ready) {
      stopLaunchedApp(launchedApp);
      fail(
        `IPC config not found at ${ipcConfigPath} after launching ${appExecPath} (timeout ${launchTimeoutMs}ms)`
      );
    }
  }
  ok(`found running prod app IPC config: ${ipcConfigPath}`);

  const workerPath = path.join(__dirname, 'smoke-prod-canary-worker.js');
  const workerTimeoutMs = Math.max(
    60_000,
    Number.parseInt((process.env.AGLIT_SMOKE_WORKER_TIMEOUT_MS || '900000').trim(), 10) || 900_000
  );

  const worker = spawnSync(process.execPath, [workerPath], {
    env: {
      ...process.env,
      AGLIT_SDK_IPC_CONFIG_PATH: ipcConfigPath,
      AGLIT_SDK_IPC_DIR: path.join(prodUserData, 'ipc'),
      AGLIT_USER_DATA_PATH: prodUserData,
      AGLIT_SMOKE_USER_DATA_PATH: prodUserData,
      AGLIT_SDK_XPC_ONLY: '0',
      AGLIT_SDK_BYPASS_XPC: '1',
      // OAuth canary only — skip TTS/STT/custom/voice/security/browser checks
      AGLIT_SMOKE_OAUTH_CANARY_ONLY: '1',
      AGLIT_SMOKE_OAUTH_PROVIDERS: (
        process.env.AGLIT_SMOKE_OAUTH_PROVIDERS || 'gemini,claude,codex'
      ).trim(),
      // Prod canary: don't force logout; verify providers work with their current credentials.
      // If a provider is not logged in, the root agent will complete OAuth automatically.
      AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN: (
        process.env.AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN || '0'
      ).trim(),
      AGLIT_SMOKE_RESET_PROVIDER_AUTH: (process.env.AGLIT_SMOKE_RESET_PROVIDER_AUTH || '0').trim(),
      AGLIT_SMOKE_RESET_HOST_PROVIDER_AUTH: (
        process.env.AGLIT_SMOKE_RESET_HOST_PROVIDER_AUTH || '0'
      ).trim(),
      AGLIT_SMOKE_RESET_CLAUDE_KEYCHAIN: (
        process.env.AGLIT_SMOKE_RESET_CLAUDE_KEYCHAIN || '0'
      ).trim(),
      AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN_STATUS: (
        process.env.AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN_STATUS || '1'
      ).trim(),
      AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN_STATUS_AFTER_LLM_E2E: (
        process.env.AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN_STATUS_AFTER_LLM_E2E || '1'
      ).trim(),
      AGLIT_SMOKE_REQUIRE_PROVIDER_OAUTH_LLM_E2E: '1',
      AGLIT_SMOKE_REQUIRE_PROVIDER_CHAT_E2E: (
        process.env.AGLIT_SMOKE_REQUIRE_PROVIDER_CHAT_E2E || '1'
      ).trim(),
      // Server port is auto-discovered by the worker via startup-profile.jsonl
      AGLIT_SMOKE_SERVER_PORT: (
        process.env.AGLIT_SMOKE_SERVER_PORT ||
        process.env.SERVER_PORT ||
        process.env.PORT ||
        '0'
      ).trim(),
    },
    stdio: 'inherit',
    timeout: workerTimeoutMs,
  });

  if (worker.error && worker.error.code === 'ETIMEDOUT') {
    stopLaunchedApp(launchedApp);
    fail(`worker checks timed out after ${workerTimeoutMs}ms`);
  }
  if (worker.status !== 0) {
    stopLaunchedApp(launchedApp);
    const signalLabel = worker.signal ? `, signal=${worker.signal}` : '';
    fail(`worker checks failed (exit=${worker.status ?? 'unknown'}${signalLabel})`);
  }

  stopLaunchedApp(launchedApp);
  ok('PASS');
}

main().catch(err => fail(err && err.stack ? err.stack : String(err)));
