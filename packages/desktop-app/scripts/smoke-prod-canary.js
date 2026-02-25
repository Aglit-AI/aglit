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
 * - AGLIT_SMOKE_KEEP_LAUNCHED_CANARY: defaults to 0 (when 1, keep auto-launched canary app running after script exits)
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

function isSmokeCanaryUserDataPath(userDataPath) {
  const normalized = String(userDataPath || '').toLowerCase();
  return (
    normalized.includes('aglit-smoke-canary-userdata') ||
    normalized.includes('aglit-smoke-release-userdata')
  );
}

function stopLaunchedApp(child) {
  if (!child || !child.pid) {
    return;
  }
  // If the spawned process already exited, never send a late kill by stale PID.
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  try {
    // Ensure PID is still alive before signaling.
    process.kill(child.pid, 0);
  } catch {
    return;
  }
  try {
    if (process.platform === 'win32') {
      process.kill(child.pid, 'SIGTERM');
      return;
    }
    // Signal the main Electron PID first so it can run before-quit cleanup.
    process.kill(child.pid, 'SIGTERM');
  } catch {}
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function processExists(pid) {
  if (!Number.isFinite(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopLaunchedAppAndWait(child, waitMs = 15_000) {
  if (!child || !child.pid) {
    return;
  }
  const pid = Number(child.pid);
  if (!Number.isFinite(pid) || pid <= 0 || !processExists(pid)) {
    return;
  }

  stopLaunchedApp(child);

  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    if (!processExists(pid)) {
      ok(`stopped launched canary app process ${pid}`);
      return;
    }
    await sleep(200);
  }

  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: ['ignore', 'ignore', 'ignore'],
      });
    } else {
      // Fallback only if graceful PID stop did not complete in time.
      process.kill(-pid, 'SIGKILL');
    }
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }

  const forceDeadline = Date.now() + 3_000;
  while (Date.now() < forceDeadline) {
    if (!processExists(pid)) {
      ok(`force-stopped launched canary app process ${pid}`);
      return;
    }
    await sleep(100);
  }
  ok(`could not stop launched canary app process ${pid} before script exit`);
}

function readLatestStartupProfilePid(userDataPath) {
  const startupProfilePath = path.join(userDataPath, 'logs', 'startup-profile.jsonl');
  if (!fileExists(startupProfilePath)) {
    return null;
  }
  try {
    const content = fs.readFileSync(startupProfilePath, 'utf8');
    const lines = content
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      try {
        const parsed = JSON.parse(lines[index]);
        const pid = Number(parsed && parsed.pid);
        if (Number.isFinite(pid) && pid > 0) {
          return pid;
        }
      } catch {}
    }
  } catch {}
  return null;
}

async function stopExistingCanaryProcessForUserData(userDataPath) {
  const pid = readLatestStartupProfilePid(userDataPath);
  if (!pid || !processExists(pid)) {
    return;
  }

  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: ['ignore', 'ignore', 'ignore'],
      });
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch {}

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (!processExists(pid)) {
      ok(`stopped existing canary app process ${pid} for ${userDataPath}`);
      return;
    }
    await sleep(200);
  }

  if (process.platform !== 'win32') {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
  if (!processExists(pid)) {
    ok(`force-stopped existing canary app process ${pid} for ${userDataPath}`);
    return;
  }
  ok(`could not stop existing canary app process ${pid}; launch will continue`);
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
  const bridgePort = (
    process.env.AGLIT_SMOKE_ELECTRON_BRIDGE_PORT ||
    process.env.ELECTRON_BRIDGE_PORT ||
    '49221'
  ).trim();
  const smokeCanaryUserData = isSmokeCanaryUserDataPath(prodUserData);
  const keepLaunchedCanaryOnExit =
    (process.env.AGLIT_SMOKE_KEEP_LAUNCHED_CANARY || '0').trim() === '1';
  let launchedApp = null;
  let registeredLaunchedAppCleanup = false;
  const registerLaunchedAppCleanup = () => {
    if (registeredLaunchedAppCleanup) {
      return;
    }
    registeredLaunchedAppCleanup = true;
    process.once('exit', () => {
      stopLaunchedApp(launchedApp);
    });
  };
  if (!fileExists(ipcConfigPath)) {
    const appExecPath = (process.env.AGLIT_SMOKE_APP_EXEC_PATH || '').trim();
    if (!appExecPath || !fileExists(appExecPath)) {
      fail(`IPC config not found at ${ipcConfigPath} — is the prod app running?`);
    }
    if (!smokeCanaryUserData) {
      fail(
        `refusing to auto-launch canary app for non-smoke userData: ${prodUserData}. ` +
          'Use a dedicated smoke canary userData path.'
      );
    }

    const launchTimeoutMs = Math.max(
      10_000,
      Number.parseInt((process.env.AGLIT_SMOKE_APP_LAUNCH_TIMEOUT_MS || '120000').trim(), 10) ||
        120_000
    );
    await stopExistingCanaryProcessForUserData(prodUserData);
    ok(`IPC config missing; launching packaged app: ${appExecPath}`);
    launchedApp = spawn(appExecPath, [], {
      env: {
        ...process.env,
        AGLIT_USER_DATA_PATH: prodUserData,
        AGLIT_RUNTIME_CHANNEL: (process.env.AGLIT_RUNTIME_CHANNEL || 'canary').trim(),
        AGLIT_UPDATE_CHANNEL: (process.env.AGLIT_UPDATE_CHANNEL || 'canary').trim(),
        AGLIT_DISABLE_STARTUP_PORT_CLEANUP: (
          process.env.AGLIT_DISABLE_STARTUP_PORT_CLEANUP || '1'
        ).trim(),
        SERVER_PORT: (process.env.SERVER_PORT || '49217').trim(),
        REMOTE_ACCESS_SERVER_PORT: (process.env.REMOTE_ACCESS_SERVER_PORT || '49218').trim(),
        REMOTE_CHAT_PORT: (process.env.REMOTE_CHAT_PORT || '49219').trim(),
        REMOTE_WEBHOOK_PORT: (process.env.REMOTE_WEBHOOK_PORT || '49220').trim(),
        ELECTRON_BRIDGE_PORT: bridgePort,
        AGLIT_SMOKE_ELECTRON_BRIDGE_PORT: bridgePort,
        // Canary validation should not force-close an already-open prod app instance.
        AGLIT_ALLOW_MULTIPLE_INSTANCES: (process.env.AGLIT_ALLOW_MULTIPLE_INSTANCES || '1').trim(),
      },
      detached: process.platform !== 'win32',
      stdio: 'ignore',
    });
    launchedApp.unref();
    if (smokeCanaryUserData && !keepLaunchedCanaryOnExit) {
      registerLaunchedAppCleanup();
    }

    const ready = await waitForFile(ipcConfigPath, launchTimeoutMs);
    if (!ready) {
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
      ELECTRON_BRIDGE_PORT: bridgePort,
      AGLIT_SMOKE_ELECTRON_BRIDGE_PORT: bridgePort,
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
    fail(`worker checks timed out after ${workerTimeoutMs}ms`);
  }
  if (worker.status !== 0) {
    const signalLabel = worker.signal ? `, signal=${worker.signal}` : '';
    fail(`worker checks failed (exit=${worker.status ?? 'unknown'}${signalLabel})`);
  }

  // Only stop the launched canary app after a full PASS, and only for dedicated smoke paths.
  if (smokeCanaryUserData && !keepLaunchedCanaryOnExit) {
    await stopLaunchedAppAndWait(launchedApp);
  }
  ok('PASS');
}

main().catch(err => fail(err && err.stack ? err.stack : String(err)));
