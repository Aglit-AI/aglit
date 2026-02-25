#!/usr/bin/env node

/**
 * Production canary smoke test that launches the packaged app and validates:
 * - SDK IPC is available
 * - Kokoro TTS via p1_avatar action=speak (file output)
 * - Whisper STT via p1_office tool=transcribe (file mode)
 * - Provider OAuth login terminal flow reaches browser OAuth, clicks Google+authorize, and completes login for Gemini, Claude, and Codex
 * - Voice websocket Whisper path (direct /voice/ws audio streaming -> transcription)
 * - Wake-word smart summon path (direct /voice/ws -> wake_word_detected)
 * - JS custom tools execute in production and can call nested tools via @aglit-ai/sdk
 *
 * This is intentionally E2E: it talks to the running app via @aglit-ai/sdk IPC, not via repo internals.
 *
 * Inputs:
 * - AGLIT_SMOKE_APP_RESOURCES_ROOT: <App>.app/Contents/Resources (mac) or .../resources (win/linux unpacked)
 * - AGLIT_SMOKE_APP_EXEC_PATH: Path to the packaged app executable (optional on mac if resources root is provided)
 * - AGLIT_SMOKE_USER_DATA_PATH: UserData dir to use (optional; will be created if missing)
 * - AGLIT_RUNTIME_ASSET_BASE_URL: file://.../runtime-assets (recommended to avoid network)
 * - AGLIT_SMOKE_OAUTH_PROVIDERS: defaults to gemini,claude,codex
 * - AGLIT_SMOKE_RESET_PROVIDER_AUTH / AGLIT_SMOKE_RESET_HOST_PROVIDER_AUTH: defaults to 1
 * - AGLIT_SMOKE_OAUTH_REQUIRE_RETRY_LAUNCH: defaults to 1
 * - AGLIT_SMOKE_OAUTH_REQUIRE_PROMPT_EVIDENCE: defaults to 1
 * - AGLIT_SMOKE_OAUTH_REQUIRE_CLICK_EVIDENCE: defaults to 1
 * - AGLIT_SMOKE_OAUTH_AUTO_COMPLETE: defaults to 1
 * - AGLIT_SMOKE_REQUIRE_PROVIDER_OAUTH_LLM_E2E: defaults to 1 (setup chat drives OAuth + hello per provider)
 * - AGLIT_SMOKE_REQUIRE_PROVIDER_CHAT_E2E: defaults to 1
 * - AGLIT_SMOKE_REQUIRE_BROWSER_YAHOO_CANARY: defaults to 1
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn, spawnSync } = require('child_process');

function fail(message) {
  console.error(`\n[smoke-prod-canary] FAIL: ${message}`);
  process.exit(1);
}

function ok(message) {
  console.log(`[smoke-prod-canary] OK: ${message}`);
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function fileExists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

const NATIVE_HOST_MANIFEST_NAMES = [
  'com.aglit.ai.chrome_bridge.dev.json',
  'com.aglit.ai.chrome_bridge.prod.json',
  'com.aglit.ai.chrome_bridge.json',
];
const SMOKE_NATIVE_HOST_PORT_RANGE = { start: 49311, end: 49319 };

function getNativeMessagingHostDirs() {
  if (process.platform === 'darwin') {
    const base = path.join(os.homedir(), 'Library', 'Application Support');
    return [
      path.join(base, 'Google', 'Chrome', 'NativeMessagingHosts'),
      path.join(base, 'Google', 'Chrome Beta', 'NativeMessagingHosts'),
      path.join(base, 'Google', 'Chrome Canary', 'NativeMessagingHosts'),
      path.join(base, 'Chromium', 'NativeMessagingHosts'),
    ];
  }

  if (process.platform === 'linux') {
    const base = path.join(os.homedir(), '.config');
    return [
      path.join(base, 'google-chrome', 'NativeMessagingHosts'),
      path.join(base, 'google-chrome-beta', 'NativeMessagingHosts'),
      path.join(base, 'google-chrome-unstable', 'NativeMessagingHosts'),
      path.join(base, 'chromium', 'NativeMessagingHosts'),
    ];
  }

  return [];
}

function snapshotNativeHostManifests() {
  const snapshot = [];
  const dirs = getNativeMessagingHostDirs();
  for (const dir of dirs) {
    for (const manifestName of NATIVE_HOST_MANIFEST_NAMES) {
      const manifestPath = path.join(dir, manifestName);
      const exists = fileExists(manifestPath);
      snapshot.push({
        manifestPath,
        existed: exists,
        content: exists ? fs.readFileSync(manifestPath, 'utf8') : null,
      });
    }
  }
  return snapshot;
}

function restoreNativeHostManifests(snapshot) {
  if (!Array.isArray(snapshot) || snapshot.length === 0) {
    return;
  }

  for (const entry of snapshot) {
    try {
      if (!entry.existed) {
        if (fileExists(entry.manifestPath)) {
          fs.rmSync(entry.manifestPath, { force: true });
        }
        continue;
      }

      ensureDir(path.dirname(entry.manifestPath));
      fs.writeFileSync(entry.manifestPath, entry.content || '', 'utf8');
    } catch (error) {
      console.warn(
        `[smoke-prod-canary] WARN: Failed to restore native host manifest ${entry.manifestPath}:`,
        error?.message || error
      );
    }
  }
}

function normalizePathForMatching(candidatePath) {
  if (!candidatePath || typeof candidatePath !== 'string') {
    return '';
  }
  return candidatePath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function getDefaultUserDataPathForApp(appName) {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', appName);
  }
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || process.env.LOCALAPPDATA || os.homedir();
    return path.join(base, appName);
  }
  return path.join(os.homedir(), '.config', appName);
}

function getCanonicalNativeHostScriptPathForManifest(manifestPath) {
  const manifestName = path.basename(manifestPath || '').toLowerCase();
  const isDevManifest = manifestName.includes('.dev.json');
  const appName = isDevManifest ? 'Aglit AI (Dev)' : 'Aglit AI';
  const userDataPath = getDefaultUserDataPathForApp(appName);
  const scriptName =
    process.platform === 'win32' ? 'chrome-native-host.bat' : 'chrome-native-host.sh';
  return path.join(userDataPath, 'chrome-native-host', scriptName);
}

function maybeRepairSmokeManifestLeak(smokeUserData) {
  const normalizedSmokeUserData = normalizePathForMatching(smokeUserData);
  const smokeMarkers = ['aglit-smoke-release-userdata', 'aglit-smoke-canary-userdata'];
  const dirs = getNativeMessagingHostDirs();

  for (const dir of dirs) {
    for (const manifestName of NATIVE_HOST_MANIFEST_NAMES) {
      const manifestPath = path.join(dir, manifestName);
      if (!fileExists(manifestPath)) {
        continue;
      }
      try {
        const raw = fs.readFileSync(manifestPath, 'utf8');
        const manifest = JSON.parse(raw);
        if (!manifest || typeof manifest !== 'object') {
          continue;
        }
        const currentPath =
          typeof manifest.path === 'string' ? normalizePathForMatching(manifest.path) : '';
        const pointsToSmoke =
          smokeMarkers.some(marker => currentPath.includes(marker)) ||
          (normalizedSmokeUserData && currentPath.includes(normalizedSmokeUserData));
        if (!pointsToSmoke) {
          continue;
        }

        const canonicalPath = getCanonicalNativeHostScriptPathForManifest(manifestPath);
        if (!fileExists(canonicalPath)) {
          console.warn(
            `[smoke-prod-canary] WARN: native host manifest leaked to smoke path but canonical script is missing for ${manifestPath}: ${canonicalPath}`
          );
          continue;
        }
        manifest.path = canonicalPath;
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
        ok(
          `restored native host manifest path after smoke run: ${manifestPath} -> ${canonicalPath}`
        );
      } catch (error) {
        console.warn(
          `[smoke-prod-canary] WARN: Failed to repair native host manifest ${manifestPath}:`,
          error?.message || error
        );
      }
    }
  }
}

function terminateLingeringSmokeNativeHosts(smokeUserData) {
  const normalizedSmokeUserData = (smokeUserData || '').replace(/\\/g, '/').toLowerCase();
  const smokeMarkers = ['aglit-smoke-release-userdata', 'aglit-smoke-canary-userdata'];

  if (process.platform === 'win32') {
    const escapedPath = normalizedSmokeUserData.replace(/'/g, "''");
    const markerCondition = smokeMarkers
      .map(marker => `$cmdLower.Contains('${marker}')`)
      .join(' -or ');
    const pathCondition = escapedPath ? `$cmdLower.Contains('${escapedPath}')` : '$false';
    const script = `
$smokePorts = ${SMOKE_NATIVE_HOST_PORT_RANGE.start}..${SMOKE_NATIVE_HOST_PORT_RANGE.end}
$portPids = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
  Where-Object { $smokePorts -contains $_.LocalPort } |
  Select-Object -ExpandProperty OwningProcess -Unique)
$targets = Get-CimInstance Win32_Process | Where-Object {
  $cmd = $_.CommandLine
  $cmdLower = if ($cmd) { $cmd.ToLowerInvariant() } else { '' }
  $isSmokePortPid = $portPids -contains $_.ProcessId
  if (${pathCondition}) { return $true }
  if (${markerCondition}) { return $true }
  if ($isSmokePortPid) { return $true }
  return $false
}
$targetPids = @($targets | Select-Object -ExpandProperty ProcessId -Unique)
foreach ($pid in $targetPids) {
  try { Stop-Process -Id $pid -Force -ErrorAction SilentlyContinue } catch {}
}
$targetPids -join ','
`;
    const winResult = spawnSync('powershell', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (winResult.status !== 0) {
      console.warn(
        `[smoke-prod-canary] WARN: failed to terminate lingering smoke native-host processes on Windows: ${
          (winResult.stderr || winResult.stdout || '').trim() || `exit=${winResult.status}`
        }`
      );
      return;
    }
    const killedPids = (winResult.stdout || '')
      .split(/[,\s]+/)
      .map(token => token.trim())
      .filter(Boolean);
    if (killedPids.length > 0) {
      ok(`terminated lingering smoke native-host processes: ${killedPids.join(', ')}`);
    }
    return;
  }

  const psResult = spawnSync('ps', ['-ax', '-o', 'pid=,command='], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (psResult.status !== 0) {
    console.warn(
      `[smoke-prod-canary] WARN: failed to enumerate processes for smoke cleanup: ${
        (psResult.stderr || psResult.stdout || '').trim() || `exit=${psResult.status}`
      }`
    );
    return;
  }

  const targetPids = new Set();
  const processMap = new Map();
  const lines = (psResult.stdout || '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    const match = line.match(/^(\d+)\s+(.+)$/);
    if (!match) {
      continue;
    }
    const pid = Number.parseInt(match[1], 10);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) {
      continue;
    }
    const command = match[2];
    processMap.set(pid, command);
    const normalizedCommand = command.replace(/\\/g, '/').toLowerCase();
    const matchesPath = normalizedSmokeUserData
      ? normalizedCommand.includes(normalizedSmokeUserData)
      : false;
    const matchesMarker = smokeMarkers.some(marker => normalizedCommand.includes(marker));
    if (!matchesPath && !matchesMarker) {
      continue;
    }
    targetPids.add(pid);
  }

  const lsofResult = spawnSync(
    'lsof',
    [
      '-nP',
      `-iTCP:${SMOKE_NATIVE_HOST_PORT_RANGE.start}-${SMOKE_NATIVE_HOST_PORT_RANGE.end}`,
      '-sTCP:LISTEN',
      '-t',
    ],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  if (lsofResult.status === 0) {
    const pidsFromPorts = (lsofResult.stdout || '')
      .split('\n')
      .map(line => Number.parseInt(line.trim(), 10))
      .filter(pid => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
    for (const pid of pidsFromPorts) {
      targetPids.add(pid);
    }
  } else if (lsofResult.status !== 1) {
    console.warn(
      `[smoke-prod-canary] WARN: failed to inspect smoke native-host port range ${SMOKE_NATIVE_HOST_PORT_RANGE.start}-${SMOKE_NATIVE_HOST_PORT_RANGE.end}: ${
        (lsofResult.stderr || lsofResult.stdout || '').trim() || `exit=${lsofResult.status}`
      }`
    );
  }

  if (targetPids.size === 0) {
    return;
  }

  for (const pid of targetPids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {}
  }
  for (const pid of targetPids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
  const terminated = [...targetPids].sort((a, b) => a - b);
  const details = terminated.map(pid => {
    const command = processMap.get(pid);
    if (!command) {
      return String(pid);
    }
    return `${pid} (${command.slice(0, 120)})`;
  });
  ok(`terminated lingering smoke processes: ${details.join(', ')}`);
}

function terminateLingeringSmokeAppProcesses() {
  const smokeMarkers = ['aglit-smoke-canary-userdata', 'aglit-smoke-release-'];

  if (process.platform === 'win32') {
    const markerCondition = smokeMarkers
      .map(marker => `$cmdLower.Contains('${marker}')`)
      .join(' -or ');
    const script = `
$targets = Get-CimInstance Win32_Process | Where-Object {
  $cmd = $_.CommandLine
  $cmdLower = if ($cmd) { $cmd.ToLowerInvariant() } else { '' }
  if (${markerCondition}) { return $true }
  return $false
}
$targetPids = @($targets | Select-Object -ExpandProperty ProcessId -Unique)
foreach ($pid in $targetPids) {
  try { Stop-Process -Id $pid -Force -ErrorAction SilentlyContinue } catch {}
}
$targetPids -join ','
`;
    const winResult = spawnSync('powershell', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (winResult.status !== 0) {
      console.warn(
        `[smoke-prod-canary] WARN: failed to terminate lingering smoke app processes on Windows: ${
          (winResult.stderr || winResult.stdout || '').trim() || `exit=${winResult.status}`
        }`
      );
      return;
    }
    const killedPids = (winResult.stdout || '')
      .split(/[,\s]+/)
      .map(token => token.trim())
      .filter(Boolean);
    if (killedPids.length > 0) {
      ok(`terminated lingering smoke app processes: ${killedPids.join(', ')}`);
    }
    return;
  }

  const psResult = spawnSync('ps', ['-ax', '-o', 'pid=,command='], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (psResult.status !== 0) {
    console.warn(
      `[smoke-prod-canary] WARN: failed to enumerate processes for smoke app cleanup: ${
        (psResult.stderr || psResult.stdout || '').trim() || `exit=${psResult.status}`
      }`
    );
    return;
  }

  const targetPids = [];
  const lines = (psResult.stdout || '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    const match = line.match(/^(\d+)\s+(.+)$/);
    if (!match) {
      continue;
    }
    const pid = Number.parseInt(match[1], 10);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) {
      continue;
    }
    const command = match[2].toLowerCase();
    if (!smokeMarkers.some(marker => command.includes(marker))) {
      continue;
    }
    targetPids.push(pid);
  }

  if (targetPids.length === 0) {
    return;
  }

  for (const pid of targetPids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {}
  }
  for (const pid of targetPids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
  ok(`terminated lingering smoke app processes: ${targetPids.join(', ')}`);
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForFile(targetPath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fileExists(targetPath)) return true;
    await sleep(200);
  }
  return false;
}

async function pickFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : null;
      server.close(() => resolve(port));
    });
  });
}

function resolveMacAppExecFromResources(resourcesRoot) {
  const appBundlePath = path.resolve(resourcesRoot, '..', '..'); // .../<App>.app
  const execName = 'Aglit AI';
  return path.join(appBundlePath, 'Contents', 'MacOS', execName);
}

function resolveWindowsExecFromResources(resourcesRoot) {
  // resourcesRoot is typically .../win-unpacked/resources
  const unpackedRoot = path.resolve(resourcesRoot, '..');
  return path.join(unpackedRoot, 'Aglit AI.exe');
}

function resolveLinuxExecFromResources(resourcesRoot) {
  // For linux-unpacked, executable is usually at .. (sibling of resources). Name varies by productName.
  const unpackedRoot = path.resolve(resourcesRoot, '..');
  const candidates = [
    path.join(unpackedRoot, 'Aglit AI'),
    path.join(unpackedRoot, 'aglit-ai'),
    path.join(unpackedRoot, 'AglitAI'),
  ];
  for (const c of candidates) {
    if (fileExists(c)) return c;
  }
  return null;
}

function resolveBundledNodeRuntime(resourcesRoot) {
  const executableName = process.platform === 'win32' ? 'node.exe' : 'node';
  const candidates = [
    path.join(resourcesRoot, 'runtime', executableName),
    path.join(resourcesRoot, 'app.asar.unpacked', 'runtime', executableName),
    path.join(resourcesRoot, 'app.asar.unpacked', 'dist-electron', 'runtime', executableName),
    path.join(resourcesRoot, 'app', 'dist-electron', 'runtime', executableName),
  ];
  return candidates.find(fileExists) || '';
}

function resolveBundledExtractVenvsScript(resourcesRoot) {
  const candidates = [
    path.join(
      resourcesRoot,
      'app.asar.unpacked',
      'dist-electron',
      'desktop-app',
      'scripts',
      'extract-bundled-venvs.js'
    ),
  ];
  return candidates.find(fileExists) || '';
}

function runBundledVenvExtraction({ resourcesRoot, smokeUserData, runtimeAssetBaseUrl }) {
  const nodePath = resolveBundledNodeRuntime(resourcesRoot);
  const scriptPath = resolveBundledExtractVenvsScript(resourcesRoot);
  if (!nodePath || !scriptPath) {
    fail(
      `cannot prepare Windows legacy canary state; missing runtime node/script (node=${nodePath || 'missing'}, script=${scriptPath || 'missing'})`
    );
  }

  const extractionEnv = {
    ...process.env,
    NODE_ENV: 'production',
    AGLIT_USER_DATA_PATH: smokeUserData,
    AGLIT_AI_PATH: resourcesRoot,
    ...(runtimeAssetBaseUrl ? { AGLIT_RUNTIME_ASSET_BASE_URL: runtimeAssetBaseUrl } : {}),
  };
  const seeded = spawnSync(nodePath, [scriptPath], {
    env: extractionEnv,
    cwd: os.tmpdir(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (seeded.status !== 0) {
    const detail = `${seeded.stderr || ''}${seeded.stdout || ''}`.trim().slice(-2000);
    fail(
      `failed to seed bundled venvs for Windows legacy canary (exit=${seeded.status}): ${detail}`
    );
  }
}

function poisonWindowsPyvenvCfg(smokeUserData, venvName) {
  const venvPath = path.join(smokeUserData, 'python-venvs', 'win32', venvName);
  const cfgPath = path.join(venvPath, 'pyvenv.cfg');
  if (!fileExists(cfgPath)) {
    return false;
  }

  const legacyPython = 'C:\\Legacy\\Python311\\python.exe';
  const legacyHome = 'C:\\Legacy\\Python311';
  const legacyCommand = `${legacyPython} -m venv ${venvPath}`;
  const lines = fs.readFileSync(cfgPath, 'utf8').replace(/\r/g, '').split('\n');
  const rewritten = [];
  let sawHome = false;
  let sawExecutable = false;
  let sawCommand = false;

  for (const line of lines) {
    const trimmed = line.trim().toLowerCase();
    if (trimmed.startsWith('home =')) {
      rewritten.push(`home = ${legacyHome}`);
      sawHome = true;
      continue;
    }
    if (trimmed.startsWith('executable =')) {
      rewritten.push(`executable = ${legacyPython}`);
      sawExecutable = true;
      continue;
    }
    if (trimmed.startsWith('command =')) {
      rewritten.push(`command = ${legacyCommand}`);
      sawCommand = true;
      continue;
    }
    rewritten.push(line);
  }
  if (!sawHome) rewritten.push(`home = ${legacyHome}`);
  if (!sawExecutable) rewritten.push(`executable = ${legacyPython}`);
  if (!sawCommand) rewritten.push(`command = ${legacyCommand}`);

  fs.writeFileSync(cfgPath, `${rewritten.filter(Boolean).join('\n')}\n`, 'utf8');
  return true;
}

function shouldSimulateWindowsLegacyVenvCanary() {
  if (process.platform !== 'win32') {
    return false;
  }
  return (process.env.AGLIT_SMOKE_WINDOWS_LEGACY_VENV_CANARY || '1').trim() !== '0';
}

async function main() {
  const resourcesRoot = (process.env.AGLIT_SMOKE_APP_RESOURCES_ROOT || '').trim();
  if (!resourcesRoot) {
    fail(
      'AGLIT_SMOKE_APP_RESOURCES_ROOT is required (e.g. /Applications/Aglit AI.app/Contents/Resources)'
    );
  }
  const resolvedResourcesRoot = path.resolve(resourcesRoot);
  if (!fileExists(resolvedResourcesRoot)) {
    fail(`resources root not found at ${resolvedResourcesRoot}`);
  }

  const runtimeAssetBaseUrl = (process.env.AGLIT_RUNTIME_ASSET_BASE_URL || '').trim();
  if (!runtimeAssetBaseUrl) {
    console.warn(
      '[smoke-prod-canary] WARN: AGLIT_RUNTIME_ASSET_BASE_URL is not set (may download runtime assets from network).'
    );
  }

  const overrideUserData = (process.env.AGLIT_SMOKE_USER_DATA_PATH || '').trim();
  const smokeUserData = overrideUserData
    ? path.resolve(overrideUserData)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-smoke-canary-userdata-'));
  ensureDir(smokeUserData);

  const ipcDir = path.join(smokeUserData, 'ipc');
  ensureDir(ipcDir);
  const ipcConfigPath = path.join(ipcDir, 'sdk-ipc.json');

  const serverPort = await pickFreePort();
  if (!serverPort) fail('failed to resolve a free SERVER_PORT');
  const remoteAccessPort = await pickFreePort();
  if (!remoteAccessPort) fail('failed to resolve a free REMOTE_ACCESS_SERVER_PORT');
  const remoteChatPort = await pickFreePort();
  if (!remoteChatPort) fail('failed to resolve a free REMOTE_CHAT_PORT');

  let appExecPath = (process.env.AGLIT_SMOKE_APP_EXEC_PATH || '').trim();
  if (!appExecPath) {
    if (process.platform === 'darwin') {
      appExecPath = resolveMacAppExecFromResources(resolvedResourcesRoot);
    } else if (process.platform === 'win32') {
      appExecPath = resolveWindowsExecFromResources(resolvedResourcesRoot);
    } else {
      appExecPath = resolveLinuxExecFromResources(resolvedResourcesRoot) || '';
    }
  }
  if (!appExecPath) {
    fail('Could not resolve app exec path; set AGLIT_SMOKE_APP_EXEC_PATH explicitly.');
  }
  appExecPath = path.resolve(appExecPath);
  if (!fileExists(appExecPath)) {
    fail(`app executable not found at ${appExecPath}`);
  }

  const env = {
    ...process.env,
    NODE_ENV: 'production',
    // Canary should never emit GA traffic.
    AGLIT_DISABLE_GOOGLE_ANALYTICS: '1',
    // Canary should never emit Cloudflare Web Analytics traffic.
    AGLIT_DISABLE_CLOUDFLARE_ANALYTICS: '1',
    // Keep smoke deterministic by default: deep-link OAuth callbacks must route
    // into the existing instance instead of spawning competing app servers.
    // Set AGLIT_SMOKE_ALLOW_MULTIPLE_INSTANCES=1 only when explicitly needed.
    AGLIT_ALLOW_MULTIPLE_INSTANCES:
      (process.env.AGLIT_SMOKE_ALLOW_MULTIPLE_INSTANCES || '').trim() === '1' ? '1' : '0',
    // Never kill other running instances during smoke startup (including the user's production app).
    AGLIT_DISABLE_STARTUP_PORT_CLEANUP: '1',
    // Avoid binding remote-access ports during smoke tests.
    AGLIT_REMOTE_ACCESS_ENABLED: '0',
    // Keep SDK IPC on socket/pipe for automated smoke runs (XPC may require interactive approval).
    AGLIT_SDK_XPC_ONLY: '0',
    AGLIT_SDK_ROTATE_TOKEN_ON_START: '1',
    // Isolated state so smoke runs behave like a fresh customer machine.
    AGLIT_USER_DATA_PATH: smokeUserData,
    AGLIT_SDK_IPC_DIR: ipcDir,
    AGLIT_SDK_IPC_CONFIG_PATH: ipcConfigPath,
    // Ensure runtime asset downloads resolve to the staged release assets when provided.
    ...(runtimeAssetBaseUrl ? { AGLIT_RUNTIME_ASSET_BASE_URL: runtimeAssetBaseUrl } : {}),
    // First MLX boot can be slow on some machines (Metal compilation / model copy). Keep bounded but generous.
    AGLIT_KOKORO_MLX_STARTUP_TIMEOUT_MS:
      process.env.AGLIT_KOKORO_MLX_STARTUP_TIMEOUT_MS || '600000',
    // Keep idle container eviction fast for smoke validation.
    AGLIT_CONTAINER_IDLE_TIMEOUT_MS: process.env.AGLIT_CONTAINER_IDLE_TIMEOUT_MS || '45000',
    // Disable warm container pooling for deterministic idle-eviction validation.
    AGLIT_CONTAINER_WARM_ENABLED: process.env.AGLIT_CONTAINER_WARM_ENABLED || '0',
    AGLIT_DESKTOP_CONTAINER_PREWARM: process.env.AGLIT_DESKTOP_CONTAINER_PREWARM || '0',
    // Point app resource discovery at the packaged bundle resources.
    AGLIT_AI_PATH: resolvedResourcesRoot,
    // Avoid port conflicts with any other local instance.
    SERVER_PORT: String(serverPort),
    PORT: String(serverPort),
    REMOTE_ACCESS_SERVER_PORT: String(remoteAccessPort),
    REMOTE_CHAT_PORT: String(remoteChatPort),
  };

  const nativeHostManifestSnapshot = snapshotNativeHostManifests();
  const smokeNativeHostPortFile = path.join(smokeUserData, 'logs', 'chrome-native-host.port');
  try {
    fs.rmSync(smokeNativeHostPortFile, { force: true });
  } catch {}
  terminateLingeringSmokeAppProcesses();
  terminateLingeringSmokeNativeHosts(smokeUserData);

  if (shouldSimulateWindowsLegacyVenvCanary()) {
    ok('preparing Windows legacy pyvenv.cfg canary state');
    runBundledVenvExtraction({
      resourcesRoot: resolvedResourcesRoot,
      smokeUserData,
      runtimeAssetBaseUrl,
    });
    let poisoned = 0;
    poisoned += poisonWindowsPyvenvCfg(smokeUserData, 'whisper') ? 1 : 0;
    poisoned += poisonWindowsPyvenvCfg(smokeUserData, 'kokoro-tts') ? 1 : 0;
    if (poisoned === 0) {
      fail('failed to create simulated stale pyvenv.cfg state for whisper/kokoro-tts');
    }
    ok(`simulated stale pyvenv.cfg for ${poisoned} Windows venv(s)`);
  }

  ok(`launching packaged app: ${appExecPath}`);
  // IMPORTANT: run with a cwd that is NOT inside the repo. Many path resolvers include
  // fallback probes like ./dist-electron which can cause the packaged app to accidentally
  // use local dev artifacts and hide production packaging bugs.
  const child = spawn(appExecPath, [`--user-data-dir=${smokeUserData}`], {
    env,
    cwd: path.dirname(appExecPath),
    stdio: ['ignore', 'ignore', 'ignore'],
  });

  const cleanup = async () => {
    try {
      if (child.exitCode !== null) return;
      if (process.platform === 'win32') {
        // Best-effort recursive kill on Windows.
        const { execSync } = require('child_process');
        execSync(`taskkill /F /PID ${child.pid} /T`, { stdio: 'ignore' });
        return;
      }
      child.kill('SIGTERM');
      await sleep(2000);
      if (child.exitCode === null) {
        child.kill('SIGKILL');
      }
    } catch {}
  };

  process.on('SIGINT', () => cleanup().finally(() => process.exit(1)));
  process.on('SIGTERM', () => cleanup().finally(() => process.exit(1)));

  try {
    const gotConfig = await waitForFile(ipcConfigPath, 120_000);
    if (!gotConfig) {
      fail(`SDK IPC config did not appear after 120s at ${ipcConfigPath}`);
    }
    ok('SDK IPC config present');

    // Run the canary checks from a separate Node process. In-process SDK IPC calls can wedge
    // while this parent process is supervising Electron startup.
    const workerPath = path.join(__dirname, 'smoke-prod-canary-worker.js');
    const workerTimeoutMs = Math.max(
      60_000,
      Number.parseInt((process.env.AGLIT_SMOKE_WORKER_TIMEOUT_MS || '1800000').trim(), 10) ||
        1_800_000
    );
    const worker = spawnSync(process.execPath, [workerPath], {
      env: {
        ...process.env,
        AGLIT_SDK_IPC_CONFIG_PATH: ipcConfigPath,
        AGLIT_SDK_IPC_DIR: ipcDir,
        AGLIT_USER_DATA_PATH: smokeUserData,
        AGLIT_SMOKE_USER_DATA_PATH: smokeUserData,
        AGLIT_SMOKE_APP_RESOURCES_ROOT: resolvedResourcesRoot,
        AGLIT_SMOKE_SERVER_PORT: String(serverPort),
        AGLIT_SDK_XPC_ONLY: '0',
        AGLIT_SDK_BYPASS_XPC: '1',
        AGLIT_SMOKE_OAUTH_PROVIDERS: (
          process.env.AGLIT_SMOKE_OAUTH_PROVIDERS || 'gemini,claude,codex'
        ).trim(),
        AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN: (
          process.env.AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN || '1'
        ).trim(),
        AGLIT_SMOKE_RESET_PROVIDER_AUTH: (
          process.env.AGLIT_SMOKE_RESET_PROVIDER_AUTH || '1'
        ).trim(),
        AGLIT_SMOKE_RESET_HOST_PROVIDER_AUTH: (
          process.env.AGLIT_SMOKE_RESET_HOST_PROVIDER_AUTH || '1'
        ).trim(),
        AGLIT_SMOKE_RESET_CLAUDE_KEYCHAIN: (
          process.env.AGLIT_SMOKE_RESET_CLAUDE_KEYCHAIN ||
          (process.platform === 'darwin' ? '1' : '0')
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
        AGLIT_SMOKE_OAUTH_AUTO_COMPLETE: (
          process.env.AGLIT_SMOKE_OAUTH_AUTO_COMPLETE || '1'
        ).trim(),
        AGLIT_SMOKE_OAUTH_AUTOMATION_TIMEOUT_MS: (
          process.env.AGLIT_SMOKE_OAUTH_AUTOMATION_TIMEOUT_MS || ''
        ).trim(),
        AGLIT_SMOKE_REQUIRE_PROVIDER_CHAT_E2E: (
          process.env.AGLIT_SMOKE_REQUIRE_PROVIDER_CHAT_E2E || '1'
        ).trim(),
        AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN_STATUS_AFTER_LLM_E2E: (
          process.env.AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN_STATUS_AFTER_LLM_E2E || '1'
        ).trim(),
        AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN_STATUS: (
          process.env.AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN_STATUS || '1'
        ).trim(),
        AGLIT_SMOKE_REQUIRE_BROWSER_YAHOO_CANARY: (
          process.env.AGLIT_SMOKE_REQUIRE_BROWSER_YAHOO_CANARY || '1'
        ).trim(),
        AGLIT_SMOKE_REQUIRE_IDLE_CONTAINER_EVICTION_CANARY: (
          process.env.AGLIT_SMOKE_REQUIRE_IDLE_CONTAINER_EVICTION_CANARY || '1'
        ).trim(),
        AGLIT_CONTAINER_IDLE_TIMEOUT_MS: (env.AGLIT_CONTAINER_IDLE_TIMEOUT_MS || '45000').trim(),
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

    ok('PASS');
  } finally {
    await cleanup();
    terminateLingeringSmokeAppProcesses();
    terminateLingeringSmokeNativeHosts(smokeUserData);
    restoreNativeHostManifests(nativeHostManifestSnapshot);
    maybeRepairSmokeManifestLeak(smokeUserData);
  }
}

main().catch(err => fail(err && err.stack ? err.stack : String(err)));
