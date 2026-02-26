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

function listStaleSmokeMcpPids() {
  try {
    if (process.platform === 'win32') {
      return [];
    }
    const ps = spawnSync('ps', ['-axo', 'pid=,args='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (ps.status !== 0 || typeof ps.stdout !== 'string') {
      return [];
    }
    const smokeSessionPattern =
      /--session-id\s+(smoke-(?:oauth|provider-oauth-llm|prod-canary|create-chat-qa|provider-hello|provider-setup-bootstrap|browser-yahoo|security)-[^\s]+)/i;
    return ps.stdout
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => {
        const match = line.match(/^(\d+)\s+(.+)$/);
        if (!match) return null;
        const pid = Number(match[1]);
        const args = String(match[2] || '');
        if (!Number.isFinite(pid) || pid <= 0) return null;
        if (!args.includes('mcp-stdio-server.js')) return null;
        const smokeSessionMatch = args.match(smokeSessionPattern);
        if (!smokeSessionMatch) return null;
        return {
          pid,
          sessionId: smokeSessionMatch[1],
        };
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function removeStaleSmokeSessionDirs(userDataPath, { agentId = 'root-agent' } = {}) {
  if (!userDataPath) {
    return 0;
  }
  const sessionsRoot = path.join(userDataPath, 'agents', agentId, 'sessions');
  if (!fileExists(sessionsRoot)) {
    return 0;
  }
  const smokePattern =
    /^smoke-(?:oauth|provider-oauth-llm|prod-canary|create-chat-qa|provider-hello|provider-setup-bootstrap|browser-yahoo|security)-/i;
  let removed = 0;
  try {
    const entries = fs.readdirSync(sessionsRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry || !entry.isDirectory() || !smokePattern.test(entry.name)) {
        continue;
      }
      const target = path.join(sessionsRoot, entry.name);
      try {
        fs.rmSync(target, { recursive: true, force: true });
        removed += 1;
      } catch {}
    }
  } catch {
    return removed;
  }
  return removed;
}

async function terminateStaleSmokeMcpProcesses() {
  const staleEntries = listStaleSmokeMcpPids();
  if (staleEntries.length === 0) {
    return;
  }
  const stalePids = staleEntries.map(entry => entry.pid).filter(pid => processExists(pid));
  if (stalePids.length === 0) {
    return;
  }
  ok(
    `terminating stale smoke MCP sessions: ${staleEntries
      .map(entry => `${entry.sessionId}#${entry.pid}`)
      .join(', ')}`
  );
  for (const pid of stalePids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {}
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const remaining = stalePids.filter(pid => processExists(pid));
    if (remaining.length === 0) {
      return;
    }
    await sleep(150);
  }
  for (const pid of stalePids) {
    if (!processExists(pid)) {
      continue;
    }
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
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

function parsePortOrNull(value) {
  const parsed = Number.parseInt(String(value || '').trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 65535) {
    return null;
  }
  return parsed;
}

function resolvePortValue(primaryValue, fallbackValue) {
  const primaryPort = parsePortOrNull(primaryValue);
  if (primaryPort) {
    return String(primaryPort);
  }
  const fallbackPort = parsePortOrNull(fallbackValue);
  if (fallbackPort) {
    return String(fallbackPort);
  }
  return '';
}

function resolveSmokePorts() {
  // Keep canary ports isolated from local dev/prod defaults so we can run all variants together.
  const defaultBase = parsePortOrNull(process.env.AGLIT_SMOKE_PORT_BASE) || 59317;
  const serverPort = resolvePortValue(
    process.env.AGLIT_SMOKE_SERVER_PORT || process.env.SERVER_PORT,
    String(defaultBase)
  );
  const remoteAccessPort = resolvePortValue(
    process.env.AGLIT_SMOKE_REMOTE_ACCESS_SERVER_PORT || process.env.REMOTE_ACCESS_SERVER_PORT,
    String(defaultBase + 1)
  );
  const remoteChatPort = resolvePortValue(
    process.env.AGLIT_SMOKE_REMOTE_CHAT_PORT || process.env.REMOTE_CHAT_PORT,
    String(defaultBase + 2)
  );
  const remoteWebhookPort = resolvePortValue(
    process.env.AGLIT_SMOKE_REMOTE_WEBHOOK_PORT || process.env.REMOTE_WEBHOOK_PORT,
    String(defaultBase + 3)
  );
  const bridgePort = resolvePortValue(
    process.env.AGLIT_SMOKE_ELECTRON_BRIDGE_PORT || process.env.ELECTRON_BRIDGE_PORT,
    String(defaultBase + 4)
  );
  return { serverPort, remoteAccessPort, remoteChatPort, remoteWebhookPort, bridgePort };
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
  const controllerUserDataOverride = (
    process.env.AGLIT_SMOKE_CONTROLLER_USER_DATA_PATH ||
    process.env.AGLIT_SMOKE_USER_DATA_PATH ||
    ''
  ).trim();
  const controllerUserData = controllerUserDataOverride
    ? path.resolve(controllerUserDataOverride)
    : getDefaultProdUserDataPath();
  if (!fileExists(controllerUserData)) {
    fail(
      `controller userData not found at ${controllerUserData} — set AGLIT_SMOKE_CONTROLLER_USER_DATA_PATH to override`
    );
  }

  const targetUserDataOverride = (process.env.AGLIT_SMOKE_TARGET_USER_DATA_PATH || '').trim();
  const dedicatedTargetMode = targetUserDataOverride.length > 0;
  const targetUserData = dedicatedTargetMode
    ? path.resolve(targetUserDataOverride)
    : controllerUserData;
  const targetAppExecPath = (process.env.AGLIT_SMOKE_APP_EXEC_PATH || '').trim();
  const targetPorts = resolveSmokePorts();
  const controllerBridgePort = resolvePortValue(
    process.env.AGLIT_SMOKE_CONTROLLER_BRIDGE_PORT || process.env.ELECTRON_BRIDGE_PORT,
    dedicatedTargetMode ? '49121' : targetPorts.bridgePort || '59321'
  );

  if (dedicatedTargetMode) {
    try {
      fs.mkdirSync(targetUserData, { recursive: true });
    } catch (error) {
      fail(
        `failed to prepare target canary userData path ${targetUserData}: ${
          error && error.message ? error.message : String(error)
        }`
      );
    }
  }

  const ipcDirPath = path.join(controllerUserData, 'ipc');
  const ipcConfigPath = path.join(ipcDirPath, 'sdk-ipc.json');
  const controllerIsSmokeUserData = isSmokeCanaryUserDataPath(controllerUserData);
  const targetIsSmokeUserData = isSmokeCanaryUserDataPath(targetUserData);
  const keepLaunchedCanaryOnExit =
    (process.env.AGLIT_SMOKE_KEEP_LAUNCHED_CANARY || '0').trim() === '1';
  let launchedTargetApp = null;
  let targetAppPid = parsePortOrNull(process.env.AGLIT_SMOKE_TARGET_APP_PID || '');
  let registeredLaunchedAppCleanup = false;
  const registerLaunchedAppCleanup = () => {
    if (registeredLaunchedAppCleanup) {
      return;
    }
    registeredLaunchedAppCleanup = true;
    process.once('exit', () => {
      stopLaunchedApp(launchedTargetApp);
    });
  };

  let ipcConfigExists = fileExists(ipcConfigPath);
  if (ipcConfigExists && controllerIsSmokeUserData) {
    const existingPid = readLatestStartupProfilePid(controllerUserData);
    if (!existingPid || !processExists(existingPid)) {
      try {
        fs.rmSync(ipcDirPath, { recursive: true, force: true });
      } catch {}
      ipcConfigExists = false;
      ok(`removed stale controller IPC config: ${ipcConfigPath}`);
    }
  }

  if (!ipcConfigExists) {
    if (dedicatedTargetMode) {
      fail(
        `controller IPC config not found at ${ipcConfigPath}. ` +
          'Run/open the prod controller app first.'
      );
    }
    if (!targetAppExecPath || !fileExists(targetAppExecPath)) {
      fail(`IPC config not found at ${ipcConfigPath} — is the prod app running?`);
    }
    if (!controllerIsSmokeUserData) {
      fail(
        `refusing to auto-launch controller app for non-smoke userData: ${controllerUserData}. ` +
          'Use a dedicated smoke canary userData path.'
      );
    }

    const launchTimeoutMs = Math.max(
      10_000,
      Number.parseInt((process.env.AGLIT_SMOKE_APP_LAUNCH_TIMEOUT_MS || '240000').trim(), 10) ||
        240_000
    );
    await stopExistingCanaryProcessForUserData(controllerUserData);
    ok(
      `IPC config missing; launching packaged app: ${targetAppExecPath} ` +
        `(ports server=${targetPorts.serverPort}, bridge=${targetPorts.bridgePort})`
    );
    launchedTargetApp = spawn(targetAppExecPath, [], {
      env: {
        ...process.env,
        AGLIT_USER_DATA_PATH: controllerUserData,
        AGLIT_RUNTIME_CHANNEL: (process.env.AGLIT_RUNTIME_CHANNEL || 'canary').trim(),
        AGLIT_UPDATE_CHANNEL: (process.env.AGLIT_UPDATE_CHANNEL || 'canary').trim(),
        AGLIT_DISABLE_STARTUP_PORT_CLEANUP: (
          process.env.AGLIT_DISABLE_STARTUP_PORT_CLEANUP || '1'
        ).trim(),
        SERVER_PORT: targetPorts.serverPort,
        REMOTE_ACCESS_SERVER_PORT: targetPorts.remoteAccessPort,
        REMOTE_CHAT_PORT: targetPorts.remoteChatPort,
        REMOTE_WEBHOOK_PORT: targetPorts.remoteWebhookPort,
        ELECTRON_BRIDGE_PORT: targetPorts.bridgePort,
        AGLIT_SMOKE_ELECTRON_BRIDGE_PORT: targetPorts.bridgePort,
        // Canary validation should not force-close an already-open prod app instance.
        AGLIT_ALLOW_MULTIPLE_INSTANCES: (process.env.AGLIT_ALLOW_MULTIPLE_INSTANCES || '1').trim(),
      },
      detached: process.platform !== 'win32',
      stdio: 'ignore',
    });
    launchedTargetApp.unref();
    if (controllerIsSmokeUserData && !keepLaunchedCanaryOnExit) {
      registerLaunchedAppCleanup();
    }

    const ready = await waitForFile(ipcConfigPath, launchTimeoutMs);
    if (!ready) {
      fail(
        `IPC config not found at ${ipcConfigPath} after launching ${targetAppExecPath} (timeout ${launchTimeoutMs}ms)`
      );
    }
  }
  ok(`found running controller app IPC config: ${ipcConfigPath}`);

  if (dedicatedTargetMode) {
    if (!targetAppExecPath || !fileExists(targetAppExecPath)) {
      fail(
        'AGLIT_SMOKE_TARGET_USER_DATA_PATH is set but AGLIT_SMOKE_APP_EXEC_PATH is missing/invalid'
      );
    }

    const launchTimeoutMs = Math.max(
      10_000,
      Number.parseInt((process.env.AGLIT_SMOKE_APP_LAUNCH_TIMEOUT_MS || '240000').trim(), 10) ||
        240_000
    );
    await stopExistingCanaryProcessForUserData(targetUserData);
    ok(
      `launching target canary app: ${targetAppExecPath} ` +
        `(ports server=${targetPorts.serverPort}, bridge=${targetPorts.bridgePort})`
    );
    launchedTargetApp = spawn(targetAppExecPath, [], {
      env: {
        ...process.env,
        AGLIT_USER_DATA_PATH: targetUserData,
        AGLIT_RUNTIME_CHANNEL: (process.env.AGLIT_RUNTIME_CHANNEL || 'canary').trim(),
        AGLIT_UPDATE_CHANNEL: (process.env.AGLIT_UPDATE_CHANNEL || 'canary').trim(),
        AGLIT_DISABLE_STARTUP_PORT_CLEANUP: (
          process.env.AGLIT_DISABLE_STARTUP_PORT_CLEANUP || '1'
        ).trim(),
        SERVER_PORT: targetPorts.serverPort,
        REMOTE_ACCESS_SERVER_PORT: targetPorts.remoteAccessPort,
        REMOTE_CHAT_PORT: targetPorts.remoteChatPort,
        REMOTE_WEBHOOK_PORT: targetPorts.remoteWebhookPort,
        ELECTRON_BRIDGE_PORT: targetPorts.bridgePort,
        AGLIT_SMOKE_ELECTRON_BRIDGE_PORT: targetPorts.bridgePort,
        AGLIT_ALLOW_MULTIPLE_INSTANCES: (process.env.AGLIT_ALLOW_MULTIPLE_INSTANCES || '1').trim(),
      },
      detached: process.platform !== 'win32',
      stdio: 'ignore',
    });
    launchedTargetApp.unref();
    targetAppPid = Number(launchedTargetApp.pid || 0) || targetAppPid;
    if (targetIsSmokeUserData && !keepLaunchedCanaryOnExit) {
      registerLaunchedAppCleanup();
    }
    const targetIpcConfigPath = path.join(targetUserData, 'ipc', 'sdk-ipc.json');
    const targetReady = await waitForFile(targetIpcConfigPath, launchTimeoutMs);
    if (!targetReady) {
      fail(
        `target canary IPC not found at ${targetIpcConfigPath} after launch (timeout ${launchTimeoutMs}ms)`
      );
    }
    const startupPid = readLatestStartupProfilePid(targetUserData);
    if (!targetAppPid && startupPid) {
      targetAppPid = startupPid;
    }
    if (targetAppPid) {
      ok(`target canary app pid resolved to ${targetAppPid}`);
    } else {
      ok('target canary app pid could not be resolved; worker will use fallback targeting');
    }
  }

  const removedControllerSessions = removeStaleSmokeSessionDirs(controllerUserData);
  if (removedControllerSessions > 0) {
    ok(
      `removed ${removedControllerSessions} stale smoke session folder(s) from controller userData`
    );
  }
  if (dedicatedTargetMode) {
    const removedTargetSessions = removeStaleSmokeSessionDirs(targetUserData);
    if (removedTargetSessions > 0) {
      ok(`removed ${removedTargetSessions} stale smoke session folder(s) from target userData`);
    }
  }

  await terminateStaleSmokeMcpProcesses();

  const workerPath = path.join(__dirname, 'smoke-prod-canary-worker.js');
  const workerTimeoutMs = Math.max(
    60_000,
    Number.parseInt((process.env.AGLIT_SMOKE_WORKER_TIMEOUT_MS || '900000').trim(), 10) || 900_000
  );

  const worker = spawnSync(process.execPath, [workerPath], {
    env: {
      ...process.env,
      AGLIT_SMOKE_DEDICATED_TARGET_MODE: dedicatedTargetMode ? '1' : '0',
      AGLIT_SDK_IPC_CONFIG_PATH: ipcConfigPath,
      AGLIT_SDK_IPC_DIR: path.join(controllerUserData, 'ipc'),
      AGLIT_USER_DATA_PATH: controllerUserData,
      AGLIT_SMOKE_USER_DATA_PATH: controllerUserData,
      ...(dedicatedTargetMode ? { AGLIT_SMOKE_TARGET_USER_DATA_PATH: targetUserData } : {}),
      ...(targetAppPid ? { AGLIT_SMOKE_TARGET_APP_PID: String(targetAppPid) } : {}),
      // In dedicated target mode, keep chat control in the prod controller app.
      ...(dedicatedTargetMode
        ? {
            AGLIT_SMOKE_APP_EXEC_PATH: '',
            AGLIT_SMOKE_OPEN_DEFAULT_HANDLER: '1',
            AGLIT_SMOKE_PREFER_BRIDGE_OPEN: (
              process.env.AGLIT_SMOKE_FORCE_BRIDGE_OPEN || '0'
            ).trim(),
          }
        : {}),
      AGLIT_SDK_XPC_ONLY: '0',
      AGLIT_SDK_BYPASS_XPC: '1',
      AGLIT_SMOKE_REQUIRE_BRIDGE_OPEN: (dedicatedTargetMode
        ? process.env.AGLIT_SMOKE_FORCE_BRIDGE_OPEN || '0'
        : process.env.AGLIT_SMOKE_REQUIRE_BRIDGE_OPEN || '1'
      ).trim(),
      SERVER_PORT: (
        process.env.AGLIT_SMOKE_CONTROLLER_SERVER_PORT ||
        process.env.SERVER_PORT ||
        (dedicatedTargetMode ? '0' : targetPorts.serverPort) ||
        '0'
      ).trim(),
      ELECTRON_BRIDGE_PORT: controllerBridgePort,
      AGLIT_SMOKE_ELECTRON_BRIDGE_PORT: controllerBridgePort,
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
      AGLIT_SMOKE_PROVIDER_OAUTH_LLM_TIMEOUT_MS: (
        process.env.AGLIT_SMOKE_PROVIDER_OAUTH_LLM_TIMEOUT_MS || '600000'
      ).trim(),
      // Server port is auto-discovered by the worker via startup-profile.jsonl
      AGLIT_SMOKE_SERVER_PORT: (
        process.env.AGLIT_SMOKE_CONTROLLER_SERVER_PORT ||
        process.env.AGLIT_SMOKE_SERVER_PORT ||
        (dedicatedTargetMode ? '0' : targetPorts.serverPort) ||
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
  if (
    launchedTargetApp &&
    !keepLaunchedCanaryOnExit &&
    (targetIsSmokeUserData || dedicatedTargetMode)
  ) {
    await stopLaunchedAppAndWait(launchedTargetApp);
  }
  ok('PASS');
}

main().catch(err => fail(err && err.stack ? err.stack : String(err)));
