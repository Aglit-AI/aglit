#!/usr/bin/env node

/**
 * Worker for smoke-prod-canary.js.
 *
 * Runs canary checks in a separate Node process against an already-running packaged app.
 * Required env:
 * - AGLIT_SDK_IPC_CONFIG_PATH
 * - AGLIT_SMOKE_USER_DATA_PATH (or AGLIT_USER_DATA_PATH)
 * - AGLIT_SMOKE_SERVER_PORT
 *
 * Optional env:
 * - AGLIT_SMOKE_OAUTH_PROVIDERS (default: gemini,claude,codex)
 * - AGLIT_SMOKE_OAUTH_PROVIDER (legacy single-provider override)
 * - AGLIT_SMOKE_OAUTH_MODE (default: relogin)
 * - AGLIT_SMOKE_OAUTH_TIMEOUT_MS
 * - AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN (default: 1)
 * - AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN_STATUS (default: 1; when 1, require CLI auth-status flip during OAuth stage)
 * - AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN_STATUS_AFTER_LLM_E2E (default: 1; when 1, fail LLM OAuth canary if CLI status does not flip even after hello succeeds)
 * - AGLIT_SMOKE_PROVIDER_LOGIN_TIMEOUT_MS
 * - AGLIT_SMOKE_RESET_PROVIDER_AUTH (default: 1)
 * - AGLIT_SMOKE_RESET_HOST_PROVIDER_AUTH (default: 0)
 * - AGLIT_SMOKE_RESET_CLAUDE_KEYCHAIN (default: 0)
 * - AGLIT_SMOKE_OAUTH_REQUIRE_RETRY_LAUNCH (default: 1)
 * - AGLIT_SMOKE_OAUTH_REQUIRE_PROMPT_EVIDENCE (default: 1)
 * - AGLIT_SMOKE_OAUTH_REQUIRE_CLICK_EVIDENCE (default: 1)
 * - AGLIT_SMOKE_OAUTH_AUTO_COMPLETE (default: 1)
 * - AGLIT_SMOKE_OAUTH_ALLOW_NAVIGATE_FALLBACK (default: 0; when 1, allow direct browser navigate from terminal URL)
 * - AGLIT_SMOKE_OAUTH_AUTOMATION_TIMEOUT_MS
 * - AGLIT_SMOKE_OAUTH_CANARY_ONLY=1 (skip all checks except provider OAuth via windowed chat)
 * - AGLIT_SMOKE_SKIP_OAUTH_CANARY=1 (bypass OAuth canary entirely)
 * - AGLIT_SMOKE_REQUIRE_SETUP_CHAT_BOOTSTRAP_CANARY (default: 1)
 * - AGLIT_SMOKE_SETUP_CHAT_PROVIDER (optional provider override for bootstrap chat)
 * - AGLIT_SMOKE_SETUP_CHAT_TIMEOUT_MS
 * - AGLIT_SMOKE_SETUP_CHAT_PROMPT (optional explicit bootstrap prompt)
 * - AGLIT_SMOKE_REQUIRE_PROVIDER_OAUTH_LLM_E2E (default: 1; when 1, rely on setup chat to complete each provider OAuth and hello E2E)
 * - AGLIT_SMOKE_PROVIDER_OAUTH_LLM_TIMEOUT_MS
 * - AGLIT_SMOKE_REQUIRE_PROVIDER_CHAT_E2E (default: 1)
 * - AGLIT_SMOKE_PROVIDER_CHAT_ATTEMPTS / AGLIT_SMOKE_<PROVIDER>_CHAT_ATTEMPTS
 * - AGLIT_SMOKE_PROVIDER_CHAT_TIMEOUT_MS / AGLIT_SMOKE_<PROVIDER>_CHAT_TIMEOUT_MS
 * - AGLIT_SMOKE_GEMINI_CHAT_ATTEMPTS / AGLIT_SMOKE_GEMINI_CHAT_TIMEOUT_MS (legacy fallback)
 * - AGLIT_SMOKE_REQUIRE_BROWSER_YAHOO_CANARY (default: 1)
 * - AGLIT_SMOKE_REQUIRE_SECURITY_PROFILE_CANARY (default: 1)
 * - AGLIT_SMOKE_REQUIRE_IDLE_CONTAINER_EVICTION_CANARY (default: 1)
 * - AGLIT_SMOKE_SECURITY_CANARY_ONLY=1 (run only security profile canary + checks)
 * - AGLIT_SMOKE_TERMINAL_CONTAINER_RUNTIME (optional: podman override for security canary)
 * - AGLIT_SMOKE_GEMINI_CHAT_CANARY_ONLY=1
 * - AGLIT_SMOKE_SKIP_APPROVAL_CANARY=1
 * - AGLIT_SMOKE_APPROVAL_CANARY_ONLY=1
 * - AGLIT_SMOKE_REQUIRE_NATIVE_HOST_MANIFEST_STABILITY (default: 1)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const net = require('net');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const WebSocket = require('ws');
const { createLocalClient, executeTool, closeLocalSdkIpcConnections } = require('@aglit-ai/sdk');

const FALLBACK_PROVIDER_AUTH_SEQUENCES = {
  login: {
    claude: ['', '', '', '', '/login', ''],
    codex: ['', '/login', 'login'],
    gemini: ['', '', '/auth', ''],
    qwen: ['', '', '', '/auth', ''],
  },
  relogin: {
    claude: ['', '', '', '', '/login', ''],
    codex: ['', '/logout', '', '/login', 'login'],
    gemini: ['', '', '/auth', ''],
    qwen: ['', '', '', '/auth', ''],
  },
};

const PROVIDER_AUTH_SEQUENCES = (() => {
  try {
    return require('../shared/provider-auth-sequences.json');
  } catch (error) {
    console.warn(
      `[smoke-prod-canary-worker] WARN: failed to load shared provider auth sequences (${error && error.message ? error.message : String(error)}); using fallback`
    );
    return FALLBACK_PROVIDER_AUTH_SEQUENCES;
  }
})();

const NATIVE_HOST_MANIFEST_NAMES = [
  'com.aglit.ai.chrome_bridge.dev.json',
  'com.aglit.ai.chrome_bridge.prod.json',
  'com.aglit.ai.chrome_bridge.json',
];

function fail(message) {
  console.error(`\n[smoke-prod-canary-worker] FAIL: ${message}`);
  try {
    closeLocalSdkIpcConnections();
  } catch {}
  process.exit(1);
}

function ok(message) {
  console.log(`[smoke-prod-canary-worker] OK: ${message}`);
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

function readLatestStartupProfilePid(userDataPath) {
  if (!userDataPath || typeof userDataPath !== 'string') {
    return null;
  }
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

function parseJsonObjectSafe(text) {
  if (typeof text !== 'string') {
    return null;
  }
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function resolveCanaryAppTargetHints({ agentId, sessionId, smokeUserData }) {
  const hints = {
    appId: 'ai.aglit.desktop',
    pid: readLatestStartupProfilePid(smokeUserData),
    windowId: '',
  };
  try {
    const response = await executeTool({
      agentId,
      timeoutMs: 45_000,
      request: {
        jsonrpc: '2.0',
        id: `smoke-canary-app-hints-${Date.now()}`,
        params: {
          name: 'p1_desktop',
          arguments: {
            action: 'view',
            appId: hints.appId,
            includeMemories: false,
            includeScriptingInfo: false,
            x_aglit_ai_tool_reason: 'Smoke: resolve canary app target hints',
          },
        },
        context: { agentId, sessionId },
      },
    });
    const result = extractCallToolResult(response);
    if (!result || result.isError) {
      return hints;
    }
    const parsed = parseJsonObjectSafe(extractJsonText(result));
    if (!parsed) {
      return hints;
    }
    const availableWindows = Array.isArray(parsed.availableWindows) ? parsed.availableWindows : [];
    const windows = Array.isArray(parsed.windows) ? parsed.windows : [];
    const candidateWindowId =
      (availableWindows[0] && String(availableWindows[0].id || '').trim()) ||
      (windows[0] && String(windows[0].windowId || '').trim()) ||
      '';
    if (candidateWindowId) {
      hints.windowId = candidateWindowId;
    }
  } catch {
    // Best-effort only; prompt can still run without window hints.
  }
  return hints;
}

function normalizePathForComparison(candidatePath) {
  if (!candidatePath || typeof candidatePath !== 'string') {
    return '';
  }
  return candidatePath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function isSmokeUserDataPath(candidatePath) {
  const normalized = normalizePathForComparison(candidatePath);
  if (!normalized) {
    return false;
  }
  return (
    normalized.includes('aglit-smoke-release-userdata') ||
    normalized.includes('aglit smoke release userdata') ||
    normalized.includes('aglit-smoke-canary-userdata') ||
    normalized.includes('aglit smoke canary userdata')
  );
}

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

  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || process.env.APPDATA || os.homedir();
    return [path.join(base, 'Google', 'Chrome', 'User Data', 'NativeMessagingHosts')];
  }

  return [];
}

function assertSmokeDidNotMutateNativeHostManifests(smokeUserDataPath) {
  const enabled = getEnvInteger('AGLIT_SMOKE_REQUIRE_NATIVE_HOST_MANIFEST_STABILITY', 1, {
    min: 0,
    max: 1,
  });
  if (enabled !== 1) {
    return;
  }

  const normalizedSmokeUserData = normalizePathForComparison(smokeUserDataPath);
  if (!normalizedSmokeUserData) {
    return;
  }

  const leakedManifests = [];
  for (const dir of getNativeMessagingHostDirs()) {
    if (!fileExists(dir)) {
      continue;
    }
    for (const manifestName of NATIVE_HOST_MANIFEST_NAMES) {
      const manifestPath = path.join(dir, manifestName);
      if (!fileExists(manifestPath)) {
        continue;
      }
      try {
        const raw = fs.readFileSync(manifestPath, 'utf8');
        const parsed = JSON.parse(raw);
        const targetPath =
          parsed && typeof parsed.path === 'string' ? normalizePathForComparison(parsed.path) : '';
        if (!targetPath) {
          continue;
        }
        if (targetPath.includes(normalizedSmokeUserData) || isSmokeUserDataPath(targetPath)) {
          leakedManifests.push({
            manifestPath,
            targetPath,
          });
        }
      } catch (error) {
        fail(
          `Chrome extension connectivity canary failed to parse native-host manifest ${manifestPath}: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
    }
  }

  if (leakedManifests.length > 0) {
    const details = leakedManifests
      .slice(0, 6)
      .map(entry => `${entry.manifestPath} -> ${entry.targetPath}`)
      .join('; ');
    fail(
      `Chrome extension connectivity canary detected native-host manifest path leak into smoke userData: ${details}`
    );
  }
}

function parseRelativeImportSpecifiers(sourceText) {
  const specs = new Set();
  const patterns = [
    /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/g,
    /import\(\s*['"](\.[^'"]+)['"]\s*\)/g,
    /require\(\s*['"](\.[^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(sourceText))) {
      if (match[1]) specs.add(match[1]);
    }
  }
  return Array.from(specs);
}

function resolveRelativeImportPath(fromFilePath, specifier) {
  const base = path.resolve(path.dirname(fromFilePath), specifier);
  const ext = path.extname(base).toLowerCase();
  const candidates =
    ext.length > 0 ? [base] : [`${base}.js`, `${base}.json`, path.join(base, 'index.js')];
  for (const candidate of candidates) {
    if (fileExists(candidate)) return candidate;
  }
  return null;
}

function findMissingRelativeJsModules(entryFilePath) {
  const missing = [];
  const visited = new Set();
  const queue = [entryFilePath];

  while (queue.length > 0) {
    const currentFilePath = queue.pop();
    if (!currentFilePath || visited.has(currentFilePath)) continue;
    visited.add(currentFilePath);

    if (!fileExists(currentFilePath)) {
      missing.push({
        from: currentFilePath,
        specifier: '(entry)',
        expectedPath: currentFilePath,
      });
      continue;
    }

    let sourceText = '';
    try {
      sourceText = fs.readFileSync(currentFilePath, 'utf8');
    } catch {
      continue;
    }

    const relativeSpecifiers = parseRelativeImportSpecifiers(sourceText);
    for (const specifier of relativeSpecifiers) {
      const resolvedPath = resolveRelativeImportPath(currentFilePath, specifier);
      if (!resolvedPath) {
        missing.push({
          from: currentFilePath,
          specifier,
          expectedPath: path.resolve(path.dirname(currentFilePath), specifier),
        });
        continue;
      }
      if (resolvedPath.endsWith('.js') && !visited.has(resolvedPath)) {
        queue.push(resolvedPath);
      }
    }
  }

  return missing;
}

function assertBundledCustomToolRuntimeModules(resourcesRoot, toolIds) {
  const webToolsRoot = path.join(resourcesRoot, 'action-tools', 'web-tools');
  if (!fileExists(webToolsRoot)) {
    fail(`packaged web-tools directory missing for runtime module checks: ${webToolsRoot}`);
  }

  for (const toolId of toolIds) {
    const toolRoot = path.join(webToolsRoot, toolId);
    if (!fileExists(toolRoot)) {
      fail(`packaged custom tool directory missing: ${toolRoot}`);
    }

    const metadataPath = path.join(toolRoot, 'metadata.json');
    if (!fileExists(metadataPath)) {
      fail(`packaged custom tool metadata missing: ${metadataPath}`);
    }

    let entryPoint = 'main.js';
    try {
      const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
      if (metadata && typeof metadata.entryPoint === 'string' && metadata.entryPoint.trim()) {
        entryPoint = metadata.entryPoint.trim();
      }
    } catch (error) {
      fail(
        `failed to parse packaged custom tool metadata for ${toolId}: ${error instanceof Error ? error.message : String(error)}`
      );
    }

    const entryPath = path.join(toolRoot, entryPoint);
    const missingModules = findMissingRelativeJsModules(entryPath);
    if (missingModules.length > 0) {
      const details = missingModules
        .slice(0, 6)
        .map(item => {
          const fromRel = path.relative(toolRoot, item.from) || path.basename(item.from);
          const expectedRel = path.relative(toolRoot, item.expectedPath) || item.expectedPath;
          return `${fromRel} -> ${item.specifier} (expected ${expectedRel})`;
        })
        .join('; ');
      fail(`packaged custom tool module graph invalid for ${toolId}: ${details}`);
    }
  }

  ok(`packaged custom tool module graph check passed (${toolIds.join(', ')})`);
}

function getFileMtimeMs(filePath) {
  try {
    return fs.statSync(filePath).mtimeMs || 0;
  } catch {
    return 0;
  }
}

function readTextFileSafe(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

function getGeminiAuthArtifactMtimeMs(smokeUserData) {
  if (!smokeUserData) {
    return 0;
  }
  const dirs = [path.join(smokeUserData, '.gemini')];
  const files = ['oauth_creds.json', 'google_accounts.json'];
  let latestMtime = 0;
  for (const dir of dirs) {
    for (const file of files) {
      latestMtime = Math.max(latestMtime, getFileMtimeMs(path.join(dir, file)));
    }
  }
  return latestMtime;
}

function getSmokeGeminiCliPathHint() {
  const resourcesRoot = (process.env.AGLIT_SMOKE_APP_RESOURCES_ROOT || '').trim();
  if (!resourcesRoot) {
    return '';
  }
  try {
    return path.join(
      path.resolve(resourcesRoot),
      'app.asar.unpacked',
      'node_modules',
      '@google',
      'gemini-cli',
      'dist',
      'index.js'
    );
  } catch {
    return '';
  }
}

function listGeminiCliProcesses() {
  if (process.platform === 'win32') {
    return [];
  }
  const hintPath = getSmokeGeminiCliPathHint();
  try {
    const result = spawnSync('ps', ['-axo', 'pid=,args='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (result.status !== 0 || typeof result.stdout !== 'string') {
      return [];
    }
    return result.stdout
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => {
        const match = line.match(/^(\d+)\s+(.+)$/);
        if (!match) return null;
        const pid = Number(match[1]);
        const args = match[2];
        if (!Number.isInteger(pid) || pid <= 0 || !args) {
          return null;
        }
        return { pid, args };
      })
      .filter(Boolean)
      .filter(entry => entry.args.includes('@google/gemini-cli/dist/index.js'))
      .filter(entry => !hintPath || entry.args.includes(hintPath));
  } catch {
    return [];
  }
}

function getGeminiCliProcessCount() {
  return listGeminiCliProcesses().length;
}

async function terminateGeminiCliProcesses(reason = 'cleanup') {
  if (process.platform === 'win32') {
    return 0;
  }
  const processes = listGeminiCliProcesses();
  if (processes.length === 0) {
    return 0;
  }
  console.warn(
    `[smoke-prod-canary-worker] WARN: terminating ${processes.length} Gemini CLI process(es) after ${reason}: ${processes
      .map(entry => entry.pid)
      .join(', ')}`
  );
  for (const entry of processes) {
    try {
      process.kill(entry.pid, 'SIGTERM');
    } catch {}
  }
  await sleep(800);
  const survivors = listGeminiCliProcesses().filter(entry =>
    processes.some(processInfo => processInfo.pid === entry.pid)
  );
  for (const entry of survivors) {
    try {
      process.kill(entry.pid, 'SIGKILL');
    } catch {}
  }
  return processes.length;
}

function extractJsonText(result) {
  const content = result && Array.isArray(result.content) ? result.content : [];
  return content
    .filter(c => c && c.type === 'text' && typeof c.text === 'string')
    .map(c => c.text)
    .join('\n');
}

function extractCallToolResult(response) {
  const result = response && response.data && response.data.result ? response.data.result : null;
  if (!result || typeof result !== 'object') {
    return result;
  }
  const meta = result._meta && typeof result._meta === 'object' ? result._meta : null;
  if (meta && meta.agentToolError === true && result.isError !== true) {
    result.isError = true;
  }
  return result;
}

function extractDeferredToolUseFilePath(callToolResult) {
  if (!callToolResult || typeof callToolResult !== 'object') {
    return '';
  }
  const meta =
    callToolResult._meta && typeof callToolResult._meta === 'object' ? callToolResult._meta : null;
  if (meta && typeof meta.toolUseFilePath === 'string' && meta.toolUseFilePath.trim()) {
    return meta.toolUseFilePath.trim();
  }
  const text = extractJsonText(callToolResult);
  const match = text.match(/^\s*Result file:\s*(.+)\s*$/im);
  return match && match[1] ? match[1].trim() : '';
}

async function waitForDeferredToolResult({ toolUseFilePath, timeoutMs, pollMs = 400 }) {
  const deadline = Date.now() + Math.max(1_000, timeoutMs);
  while (Date.now() < deadline) {
    const toolUseEntry = readJsonObjectFileSafe(toolUseFilePath);
    const metadata =
      toolUseEntry && typeof toolUseEntry.metadata === 'object' ? toolUseEntry.metadata : null;
    const isExecuting = metadata ? metadata.isExecuting === true : false;
    const response =
      toolUseEntry && toolUseEntry.response && typeof toolUseEntry.response === 'object'
        ? toolUseEntry.response
        : null;
    if (!isExecuting && response) {
      return response;
    }
    await sleep(Math.max(100, pollMs));
  }
  throw new Error(
    `Timed out waiting for deferred tool result after ${Math.round(
      Math.max(1_000, timeoutMs) / 1000
    )}s`
  );
}

async function resolveDeferredToolResultIfNeeded({ callToolResult, timeoutMs }) {
  if (!callToolResult || typeof callToolResult !== 'object' || callToolResult.isError !== true) {
    return callToolResult;
  }

  const meta =
    callToolResult._meta && typeof callToolResult._meta === 'object' ? callToolResult._meta : null;
  const isDeferred = Boolean(meta && meta.deferred === true && meta.isExecuting === true);
  if (!isDeferred) {
    return callToolResult;
  }

  const toolUseFilePath = extractDeferredToolUseFilePath(callToolResult);
  if (!toolUseFilePath || !fileExists(toolUseFilePath)) {
    return callToolResult;
  }

  return await waitForDeferredToolResult({ toolUseFilePath, timeoutMs });
}

function readJsonObjectFileSafe(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function listPendingApprovalIdsFromStorage(smokeUserData) {
  if (!smokeUserData) {
    return [];
  }
  const approvalsPath = path.join(smokeUserData, 'tool-approvals.json');
  const parsed = readJsonObjectFileSafe(approvalsPath);
  return Object.entries(parsed)
    .filter(([, value]) => {
      if (!value || typeof value !== 'object') {
        return false;
      }
      return value.status === 'pending';
    })
    .map(([id]) => id)
    .filter(Boolean);
}

async function promiseSettledWithin(promise, timeoutMs) {
  const settled = Symbol('settled');
  const pending = Symbol('pending');
  const outcome = await Promise.race([
    Promise.resolve(promise).then(
      () => settled,
      () => settled
    ),
    sleep(Math.max(1, timeoutMs)).then(() => pending),
  ]);
  return outcome === settled;
}

async function awaitWithTimeout(promise, timeoutMs, label) {
  const durationMs = Math.max(1_000, Number(timeoutMs) || 1_000);
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${durationMs}ms`));
        }, durationMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

async function waitForIpcHealth(local, timeoutMs) {
  const totalTimeoutMs = Math.max(5_000, Number(timeoutMs) || 120_000);
  const deadline = Date.now() + totalTimeoutMs;
  let attempt = 0;
  let lastError = null;

  while (Date.now() < deadline) {
    attempt += 1;
    const remainingMs = Math.max(1_000, deadline - Date.now());
    const attemptTimeoutMs = Math.min(10_000, remainingMs);
    try {
      await awaitWithTimeout(
        local.GET('/system/health'),
        attemptTimeoutMs,
        `IPC GET /system/health attempt ${attempt}`
      );
      return;
    } catch (error) {
      lastError = error;
      if (Date.now() >= deadline) {
        break;
      }
      await sleep(Math.min(2_000, Math.max(300, Math.floor(remainingMs / 10))));
    }
  }

  const reason =
    lastError instanceof Error
      ? lastError.message
      : lastError
        ? String(lastError)
        : 'unknown error';
  throw new Error(`IPC GET /system/health timed out after ${totalTimeoutMs}ms (${reason})`);
}

function extractToolIdsFromListPayload(payload) {
  const candidates = [];
  if (Array.isArray(payload)) {
    candidates.push(...payload);
  } else if (payload && typeof payload === 'object') {
    if (Array.isArray(payload.tools)) candidates.push(...payload.tools);
    if (Array.isArray(payload.customTools)) candidates.push(...payload.customTools);
    if (payload.data && typeof payload.data === 'object' && Array.isArray(payload.data.tools)) {
      candidates.push(...payload.data.tools);
    }
    if (
      payload.data &&
      typeof payload.data === 'object' &&
      Array.isArray(payload.data.customTools)
    ) {
      candidates.push(...payload.data.customTools);
    }
    if (Array.isArray(payload.items)) candidates.push(...payload.items);
  }

  const ids = new Set();
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (typeof candidate === 'string') {
      ids.add(candidate);
      continue;
    }
    if (typeof candidate.id === 'string') {
      ids.add(candidate.id);
      continue;
    }
    if (candidate.tool && typeof candidate.tool.id === 'string') {
      ids.add(candidate.tool.id);
      continue;
    }
    if (typeof candidate.toolId === 'string') {
      ids.add(candidate.toolId);
      continue;
    }
  }
  return ids;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function unwrapResponseBody(response) {
  if (!response || typeof response !== 'object') {
    return response;
  }
  if (Object.prototype.hasOwnProperty.call(response, 'data')) {
    return response.data;
  }
  return response;
}

function unwrapSuccessData(response) {
  const body = unwrapResponseBody(response);
  if (!body || typeof body !== 'object') {
    return body;
  }
  if (Object.prototype.hasOwnProperty.call(body, 'data')) {
    return body.data;
  }
  return body;
}

function getEnvTimeoutMs(name, fallbackMs) {
  const raw = process.env[name];
  if (!raw) return fallbackMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallbackMs;
  return Math.floor(parsed);
}

function getEnvInteger(name, fallbackValue, { min = 0, max = Number.POSITIVE_INFINITY } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallbackValue;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    return fallbackValue;
  }
  const intValue = Math.floor(parsed);
  if (intValue < min || intValue > max) {
    return fallbackValue;
  }
  return intValue;
}

function commandExists(command) {
  const checker = process.platform === 'win32' ? 'where' : 'which';
  try {
    const result = spawnSync(checker, [command], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 8_000,
    });
    return result.status === 0;
  } catch {
    return false;
  }
}

function runCommandStatus(command, args, timeoutMs = 20_000) {
  try {
    const result = spawnSync(command, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: timeoutMs,
    });
    return {
      status: typeof result.status === 'number' ? result.status : -1,
      stdout: typeof result.stdout === 'string' ? result.stdout : '',
      stderr: typeof result.stderr === 'string' ? result.stderr : '',
      error: result.error ? String(result.error.message || result.error) : '',
    };
  } catch (error) {
    return {
      status: -1,
      stdout: '',
      stderr: '',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function detectContainerRuntimeForSecurityCanary() {
  const preferredRuntime = (process.env.AGLIT_SMOKE_TERMINAL_CONTAINER_RUNTIME || '')
    .trim()
    .toLowerCase();
  const candidates = preferredRuntime ? [preferredRuntime] : ['podman'];
  const diagnostics = [];

  for (const runtime of candidates) {
    if (runtime !== 'podman') {
      if (runtime === 'docker') {
        diagnostics.push(
          'docker runtime override requested, but docker backend is currently disabled in ContainerBackendManager'
        );
      } else {
        diagnostics.push(`unsupported runtime override "${runtime}"`);
      }
      continue;
    }

    if (!commandExists(runtime)) {
      diagnostics.push(`${runtime}: cli not found`);
      continue;
    }

    if (runtime === 'podman') {
      let infoResult = runCommandStatus('podman', ['info'], 20_000);
      if (infoResult.status !== 0) {
        // Best effort: start the machine once before failing.
        runCommandStatus('podman', ['machine', 'start'], 90_000);
        infoResult = runCommandStatus('podman', ['info'], 20_000);
      }
      if (infoResult.status === 0) {
        return { runtime: 'podman', diagnostics: diagnostics.join('; ') };
      }
      diagnostics.push(
        `podman unavailable (${(infoResult.stderr || infoResult.error || infoResult.stdout || 'unknown').trim().slice(0, 220)})`
      );
    }
  }

  return { runtime: '', diagnostics: diagnostics.join('; ') };
}

function listPodmanAgentContainers(agentId) {
  if (!agentId || !commandExists('podman')) {
    return [];
  }
  const encodedAgentId = Buffer.from(String(agentId), 'utf8').toString('base64');
  const result = runCommandStatus(
    'podman',
    [
      'ps',
      '-a',
      '--filter',
      `label=aglit.container.agent_b64=${encodedAgentId}`,
      '--format',
      '{{.Names}}',
    ],
    20_000
  );
  if (result.status !== 0) {
    return [];
  }
  return String(result.stdout || '')
    .trim()
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
}

async function waitForPodmanAgentContainerEviction(agentId, timeoutMs) {
  const started = Date.now();
  const pollMs = 1_000;
  let lastContainers = [];
  while (Date.now() - started <= timeoutMs) {
    const containers = listPodmanAgentContainers(agentId);
    lastContainers = containers;
    if (containers.length === 0) {
      return { evicted: true, elapsedMs: Date.now() - started, containers: [] };
    }
    await sleep(pollMs);
  }
  return { evicted: false, elapsedMs: Date.now() - started, containers: lastContainers };
}

function readWavPcm(filePath) {
  const wavData = fs.readFileSync(filePath);
  if (wavData.length < 44) {
    throw new Error(`WAV file too short: ${filePath}`);
  }
  if (wavData.toString('ascii', 0, 4) !== 'RIFF' || wavData.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`Invalid WAV file format: ${filePath}`);
  }

  let offset = 12;
  let dataOffset = 0;
  let dataSize = 0;
  let sampleRate = 16_000;

  while (offset + 8 <= wavData.length) {
    const chunkId = wavData.toString('ascii', offset, offset + 4);
    const chunkSize = wavData.readUInt32LE(offset + 4);
    if (chunkId === 'fmt ') {
      sampleRate = wavData.readUInt32LE(offset + 12);
    } else if (chunkId === 'data') {
      dataOffset = offset + 8;
      dataSize = chunkSize;
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  if (!dataOffset || !dataSize) {
    throw new Error(`Could not find WAV data chunk: ${filePath}`);
  }
  return {
    pcm: wavData.subarray(dataOffset, dataOffset + dataSize),
    sampleRate,
  };
}

async function streamPcmToWebSocket(
  ws,
  pcm,
  sampleRate,
  trailingSilenceMs = 1200,
  realtimeFactor = 1
) {
  const samplesPerFrame = 4096;
  const frameBytes = samplesPerFrame * 2;
  const frameDurationMs = (samplesPerFrame / sampleRate) * 1000;
  const paceMs = Math.max(5, Math.round(frameDurationMs * Math.max(0.1, realtimeFactor)));
  for (let offset = 0; offset + frameBytes <= pcm.length; offset += frameBytes) {
    ws.send(pcm.subarray(offset, offset + frameBytes));
    await sleep(paceMs);
  }

  if (trailingSilenceMs > 0) {
    const silenceSamples = Math.ceil((trailingSilenceMs / 1000) * sampleRate);
    const silenceFrames = Math.ceil(silenceSamples / samplesPerFrame);
    const silenceFrame = Buffer.alloc(frameBytes);
    for (let i = 0; i < silenceFrames; i += 1) {
      ws.send(silenceFrame);
      await sleep(paceMs);
    }
  }
}

function summarizeVoiceEvents(events) {
  return events
    .slice(-6)
    .map(e => {
      const suffix = [];
      if (typeof e.wakeWord === 'string' && e.wakeWord) suffix.push(`wakeWord=${e.wakeWord}`);
      if (typeof e.text === 'string' && e.text) suffix.push(`text="${e.text.slice(0, 60)}"`);
      if (e.fromWakeWord === true) suffix.push('fromWakeWord=true');
      if (typeof e.reason === 'string' && e.reason) suffix.push(`reason=${e.reason}`);
      return suffix.length > 0 ? `${e.type} (${suffix.join(', ')})` : e.type;
    })
    .join(' | ');
}

function resolveSessionIdFromInitResponse(response) {
  const body = unwrapResponseBody(response);
  const successData = unwrapSuccessData(response);
  const candidates = [successData, body];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') {
      continue;
    }
    if (typeof candidate.sessionId === 'string' && candidate.sessionId.trim().length > 0) {
      return candidate.sessionId.trim();
    }
  }
  return '';
}

async function ensureWakeWordRouteCanarySession({ local, smokeUserData, agentId }) {
  let sessionId = '';
  try {
    const initResponse = await local.POST('/agents/{agentId}/sessions/init', {
      params: { path: { agentId } },
      body: {},
    });
    sessionId = resolveSessionIdFromInitResponse(initResponse);
  } catch (error) {
    throw new Error(
      `failed to initialize wake-word route canary session: ${
        error && error.message ? error.message : String(error)
      }`
    );
  }

  if (!sessionId) {
    throw new Error('wake-word route canary could not resolve sessionId from /sessions/init');
  }

  const sessionDir = path.join(smokeUserData, 'agents', agentId, 'sessions', sessionId);
  const configPath = path.join(sessionDir, 'session-config.json');
  ensureDir(sessionDir);

  let existingConfig = {};
  if (fileExists(configPath)) {
    try {
      const raw = fs.readFileSync(configPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        existingConfig = parsed;
      }
    } catch {}
  }

  const nowIso = new Date().toISOString();
  const nextConfig = {
    ...existingConfig,
    awaitingUserMessage: true,
    hiddenUntilUserMessage: true,
    updatedAt: nowIso,
  };
  // Mark as unclaimed so resolveAwaitingPrewarmRoute can treat this as a fallback target.
  delete nextConfig.prewarmClaimedAt;
  fs.writeFileSync(configPath, `${JSON.stringify(nextConfig, null, 2)}\n`, 'utf8');

  return { sessionId, configPath };
}

async function canConnectTcp({ host, port, timeoutMs = 1500 }) {
  if (!host || !Number.isInteger(port) || port <= 0) {
    return false;
  }
  return await new Promise(resolve => {
    const socket = net.createConnection({ host, port });
    const done = ok => {
      socket.removeAllListeners();
      try {
        socket.destroy();
      } catch {}
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      done(true);
    });
    socket.once('error', () => {
      clearTimeout(timer);
      done(false);
    });
    socket.once('timeout', () => {
      clearTimeout(timer);
      done(false);
    });
  });
}

async function runNodePtySetupCanary({ local }) {
  const marker = `AGLIT_NODE_PTY_CANARY_${Date.now()}`;
  const lineBreak = process.platform === 'win32' ? '\r\n' : '\n';
  const timeoutMs = getEnvTimeoutMs('AGLIT_SMOKE_NODE_PTY_TIMEOUT_MS', 15_000);
  const markerRegex = new RegExp(`(?:^|\\n)${escapeRegExp(marker)}(?:\\n|$)`);

  let windowId = '';
  try {
    const created = await local.POST('/system/setup/terminal', { body: {} });
    const terminalData = unwrapSuccessData(created);
    const candidateWindowId =
      terminalData && typeof terminalData.windowId === 'string'
        ? terminalData.windowId
        : terminalData && typeof terminalData.sessionId === 'string'
          ? terminalData.sessionId
          : '';
    if (!candidateWindowId) {
      fail('node-pty canary could not resolve setup terminal windowId');
    }
    windowId = candidateWindowId;
  } catch (error) {
    fail(
      `node-pty canary failed to create setup terminal: ${error && error.message ? error.message : String(error)}`
    );
  }

  try {
    await local.POST('/system/setup/terminal/{windowId}/input', {
      params: { path: { windowId } },
      body: { data: `echo ${marker}${lineBreak}` },
    });
  } catch (error) {
    fail(
      `node-pty canary failed to write terminal input for ${windowId}: ${error && error.message ? error.message : String(error)}`
    );
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const history = await local.GET('/system/setup/terminal/{windowId}/history', {
        params: { path: { windowId }, query: { sessionId: windowId } },
      });
      const historyData = unwrapSuccessData(history);
      const content =
        historyData && typeof historyData.content === 'string' ? historyData.content : '';
      const normalizedContent = normalizeTerminalText(content);
      if (markerRegex.test(normalizedContent)) {
        const ttyCheck = await verifySetupTerminalTty({ local, windowId, timeoutMs });
        if (!ttyCheck.ok) {
          fail(
            `node-pty canary did not provide interactive stdin/stdout tty (windowId=${windowId}). detail="${ttyCheck.detail}"`
          );
        }
        ok(`node-pty setup terminal canary passed (${windowId})`);
        return;
      }
    } catch {
      // Retry until timeout.
    }
    await sleep(250);
  }

  fail(
    `node-pty canary timed out waiting for terminal output marker in setup history (windowId=${windowId})`
  );
}

async function runWindowsTerminalGpuCanary({ local }) {
  if (process.platform !== 'win32') {
    return;
  }

  const marker = `AGLIT_WINDOWS_GPU_CANARY_${Date.now()}`;
  const lineBreak = '\r\n';
  const timeoutMs = getEnvTimeoutMs('AGLIT_SMOKE_WINDOWS_GPU_TIMEOUT_MS', 25_000);

  let windowId = '';
  try {
    const created = await local.POST('/system/setup/terminal', { body: {} });
    const terminalData = unwrapSuccessData(created);
    const candidateWindowId =
      terminalData && typeof terminalData.windowId === 'string'
        ? terminalData.windowId
        : terminalData && typeof terminalData.sessionId === 'string'
          ? terminalData.sessionId
          : '';
    if (!candidateWindowId) {
      fail('windows GPU canary could not resolve setup terminal windowId');
    }
    windowId = candidateWindowId;
  } catch (error) {
    fail(
      `windows GPU canary failed to create setup terminal: ${error && error.message ? error.message : String(error)}`
    );
  }

  const command =
    `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "` +
    `$gpu = (Get-CimInstance Win32_VideoController | Select-Object -First 1 -ExpandProperty Name); ` +
    `if ([string]::IsNullOrWhiteSpace($gpu)) { $gpu = 'UNKNOWN_GPU' }; ` +
    `Write-Output '${marker}:GPU=' + $gpu; ` +
    `Write-Output '${marker}:PS=' + $PSVersionTable.PSVersion.ToString()"`;

  try {
    await writeSetupTerminalInput({ local, windowId, data: `${command}${lineBreak}` });
  } catch (error) {
    fail(
      `windows GPU canary failed to write probe command for ${windowId}: ${error && error.message ? error.message : String(error)}`
    );
  }

  const deadline = Date.now() + timeoutMs;
  let lastText = '';
  while (Date.now() < deadline) {
    try {
      const content = await readSetupTerminalHistory({ local, windowId });
      lastText = normalizeTerminalText(content);
      const hasGpu = lastText.includes(`${marker}:GPU=`);
      const hasPs = lastText.includes(`${marker}:PS=`);
      if (hasGpu && hasPs) {
        ok(`windows terminal gpu/powershell canary passed (${windowId})`);
        return;
      }

      const hasPowerShellFailure =
        lastText.includes("'powershell' is not recognized as an internal or external command") ||
        lastText.includes('Get-CimInstance : The term') ||
        lastText.includes('The term "Get-CimInstance" is not recognized');
      if (hasPowerShellFailure) {
        fail(
          `windows GPU canary failed PowerShell probe (windowId=${windowId}). terminalTail="${lastText.slice(-1000)}"`
        );
      }
    } catch {
      // Retry until timeout.
    }
    await sleep(250);
  }

  fail(
    `windows GPU canary timed out waiting for probe marker (windowId=${windowId}). terminalTail="${lastText.slice(-1000)}"`
  );
}

async function verifySetupTerminalTty({ local, windowId, timeoutMs }) {
  const marker = `AGLIT_NODE_PTY_TTY_${Date.now()}`;
  const lineBreak = process.platform === 'win32' ? '\r\n' : '\n';
  const command =
    process.platform === 'win32'
      ? `node -e "console.log('${marker}', process.stdin.isTTY, process.stdout.isTTY)"`
      : `printf '${marker} '; if [ -t 0 ]; then printf 'true '; else printf 'false '; fi; if [ -t 1 ]; then printf 'true'; else printf 'false'; fi; printf '\\n'`;

  try {
    await writeSetupTerminalInput({ local, windowId, data: `${command}${lineBreak}` });
  } catch (error) {
    return {
      ok: false,
      detail: `failed to write tty probe command: ${error && error.message ? error.message : String(error)}`,
    };
  }

  const deadline = Date.now() + Math.min(Math.max(timeoutMs, 5_000), 20_000);
  let lastText = '';
  while (Date.now() < deadline) {
    try {
      const content = await readSetupTerminalHistory({ local, windowId });
      lastText = normalizeTerminalText(content);
      const ttyMatch = new RegExp(`${marker}\\s+(true|false)\\s+(true|false)`, 'i').exec(lastText);
      if (ttyMatch) {
        const stdinTty = ttyMatch[1].toLowerCase() === 'true';
        const stdoutTty = ttyMatch[2].toLowerCase() === 'true';
        if (stdinTty && stdoutTty) {
          return { ok: true, detail: `${marker} true true` };
        }
        return { ok: false, detail: `${marker} ${ttyMatch[1]} ${ttyMatch[2]}` };
      }
      if (
        process.platform === 'win32' &&
        (lastText.includes("'node' is not recognized as an internal or external command") ||
          lastText.includes('node: command not found'))
      ) {
        return { ok: false, detail: 'node command not found in setup terminal PATH' };
      }
    } catch {
      // Retry until timeout.
    }
    await sleep(250);
  }
  return {
    ok: false,
    detail: `tty probe timeout. terminalTail="${lastText.slice(-800)}"`,
  };
}

function stripAnsiSequences(value) {
  if (typeof value !== 'string' || value.length === 0) {
    return '';
  }
  return value
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b[@-_]/g, '');
}

function normalizeTerminalText(value) {
  return stripAnsiSequences(typeof value === 'string' ? value : '')
    .replace(/\r/g, '\n')
    .replace(/\u0000/g, '')
    .trim();
}

function escapeTerminalForLog(value) {
  return (typeof value === 'string' ? value : '')
    .replace(/\\/g, '\\\\')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\u001b/g, '\\u001b')
    .replace(/\u0007/g, '\\u0007')
    .replace(/\u0000/g, '');
}

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractUrlsFromText(value) {
  const text = normalizeTerminalText(value);
  if (!text) {
    return [];
  }
  const matches = text.match(/https?:\/\/[^\s<>"'`]+/gi) || [];
  const cleaned = matches.map(url => url.replace(/[),.;]+$/g, '').trim()).filter(Boolean);
  return Array.from(new Set(cleaned));
}

function extractUrlsFromRawTerminalText(value) {
  if (typeof value !== 'string' || value.length === 0) {
    return [];
  }
  const oscMatches = Array.from(value.matchAll(/\u001b]8;;([^\u0007]+)\u0007/gi))
    .map(match => (typeof match[1] === 'string' ? match[1].trim() : ''))
    .filter(Boolean);
  const inlineMatches = value.match(/https?:\/\/[^\s<>"'`\u001b\u0007]+/gi) || [];
  const cleaned = [...oscMatches, ...inlineMatches]
    .map(url => url.replace(/[),.;]+$/g, '').trim())
    .filter(Boolean);
  return Array.from(new Set(cleaned));
}

function getProviderOAuthHostHints(providerId) {
  switch ((providerId || '').toLowerCase()) {
    case 'google':
    case 'gemini':
      return ['accounts.google.com', 'codeassist.google.com', 'oauth2.googleapis.com'];
    case 'openai':
    case 'codex':
      return ['chatgpt.com', 'auth.openai.com', 'openai.com'];
    case 'anthropic':
    case 'claude':
      return ['claude.ai', 'console.anthropic.com', 'api.anthropic.com'];
    case 'qwen':
      return ['chat.qwen.ai', 'www.aliyun.com', 'aliyun.com'];
    default:
      return [];
  }
}

function getProviderOAuthRecoveryUrl(providerId) {
  const normalizedProvider = normalizeOAuthProviderId(providerId);
  if (normalizedProvider === 'gemini') {
    // Fresh Gemini auth entrypoint; avoids stale accounts.google.com consent URLs
    // that can return Error 400 when replayed from terminal history.
    return 'https://codeassist.google.com/auth';
  }
  return '';
}

function isLikelyStaleGoogleConsentUrl(candidateUrl) {
  if (typeof candidateUrl !== 'string' || candidateUrl.trim().length === 0) {
    return false;
  }
  try {
    const parsed = new URL(candidateUrl.trim());
    const host = parsed.host.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    return host === 'accounts.google.com' && pathname.includes('/signin/oauth/consent');
  } catch {
    return false;
  }
}

function isLikelyOauthErrorTitle(title) {
  const normalizedTitle = String(title || '')
    .trim()
    .toLowerCase();
  if (!normalizedTitle) {
    return false;
  }
  return (
    normalizedTitle.includes('error 400') ||
    normalizedTitle.includes('bad request') ||
    normalizedTitle.includes('access blocked') ||
    normalizedTitle.includes('oauth error')
  );
}

function isLikelyStaleOauthContext({ url, title }) {
  const normalizedUrl = String(url || '').trim();
  if (isLikelyStaleGoogleConsentUrl(normalizedUrl)) {
    return true;
  }
  if (isLikelyOauthErrorTitle(title)) {
    return true;
  }
  if (!normalizedUrl) {
    return false;
  }
  try {
    const parsed = new URL(normalizedUrl);
    const host = parsed.host.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    const errorParam = parsed.searchParams.get('error');
    if (host === 'accounts.google.com' && pathname.includes('/signin/oauth/error')) {
      return true;
    }
    if (host === 'accounts.google.com' && typeof errorParam === 'string' && errorParam.length > 0) {
      return true;
    }
  } catch {
    // Ignore malformed URLs.
  }
  return false;
}

function collectProviderOauthPromptEvidence(providerId, historyText, matchedUrl) {
  const normalizedProvider = normalizeOAuthProviderId(providerId);
  const text = normalizeTerminalText(historyText).toLowerCase();
  const hasMatchedUrl = typeof matchedUrl === 'string' && matchedUrl.trim().length > 0;

  if (normalizedProvider === 'claude') {
    const sawGooglePrompt =
      /select\s*login\s*method/i.test(text) ||
      /claude\s*account\s*with\s*subscription/i.test(text) ||
      /continue\s*with\s*google/i.test(text) ||
      /sign\s*in\s*with\s*google/i.test(text);
    const sawAuthorizePrompt =
      hasMatchedUrl || /authorize|oauth|open\s*your\s*browser|claude\.ai|anthropic/i.test(text);
    return { sawGooglePrompt, sawAuthorizePrompt };
  }

  if (normalizedProvider === 'gemini') {
    const sawGooglePrompt =
      /login\s*with\s*google/i.test(text) ||
      /how\s*would\s*you\s*like\s*to\s*authenticate/i.test(text) ||
      /opening\s*authentication\s*page\s*in\s*your\s*browser/i.test(text) ||
      /continue\s*with\s*google/i.test(text);
    const sawAuthorizePrompt =
      hasMatchedUrl ||
      /authorize|oauth|accounts\.google\.com|codeassist\.google\.com|opening\s*authentication\s*page\s*in\s*your\s*browser|do\s*you\s*want\s*to\s*continue\?\s*\[y\/n\]/i.test(
        text
      );
    return { sawGooglePrompt, sawAuthorizePrompt };
  }

  if (normalizedProvider === 'codex') {
    const sawGooglePrompt = false;
    const sawAuthorizePrompt =
      hasMatchedUrl ||
      /authorize|oauth|auth\.openai\.com|open\s*(this\s*)?url|open\s*your\s*browser|chatgpt/i.test(
        text
      );
    return { sawGooglePrompt, sawAuthorizePrompt };
  }

  return {
    sawGooglePrompt: false,
    sawAuthorizePrompt: hasMatchedUrl || /authorize|oauth|open\s*your\s*browser/i.test(text),
  };
}

function urlMatchesHostHints(url, hostHints) {
  if (!url || !Array.isArray(hostHints) || hostHints.length === 0) {
    return false;
  }
  try {
    const parsed = new URL(url);
    const host = parsed.host.toLowerCase();
    return hostHints.some(hint => host === hint || host.endsWith(`.${hint}`));
  } catch {
    return false;
  }
}

function resolveWindowIdFromTerminalInitResponse(response) {
  const successData = unwrapSuccessData(response);
  const body = unwrapResponseBody(response);
  const candidates = [successData, body];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') {
      continue;
    }
    if (typeof candidate.windowId === 'string' && candidate.windowId.trim().length > 0) {
      return candidate.windowId.trim();
    }
    if (typeof candidate.sessionId === 'string' && candidate.sessionId.trim().length > 0) {
      return candidate.sessionId.trim();
    }
  }
  return '';
}

function resolveLaunchCommandFromTerminalInitResponse(response) {
  const successData = unwrapSuccessData(response);
  const body = unwrapResponseBody(response);
  const candidates = [successData, body];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') {
      continue;
    }
    if (typeof candidate.command === 'string' && candidate.command.trim().length > 0) {
      return candidate.command.trim();
    }
  }
  return '';
}

function normalizeOAuthProviderId(value) {
  const normalized = String(value || '')
    .trim()
    .toLowerCase();
  if (!normalized) {
    return '';
  }
  if (normalized === 'google') {
    return 'gemini';
  }
  if (normalized === 'openai') {
    return 'codex';
  }
  if (normalized === 'anthropic') {
    return 'claude';
  }
  return normalized;
}

const SUPPORTED_PROVIDER_SHELL_CANARY_IDS = new Set(['gemini', 'codex', 'claude', 'qwen']);

function parseProviderIdList(raw, fallbackRaw = '') {
  const source = String(raw || '').trim() || String(fallbackRaw || '').trim();
  if (!source) {
    return [];
  }
  const providers = [];
  for (const token of source.split(',')) {
    const normalized = normalizeOAuthProviderId(token);
    if (!normalized || !SUPPORTED_PROVIDER_SHELL_CANARY_IDS.has(normalized)) {
      continue;
    }
    if (!providers.includes(normalized)) {
      providers.push(normalized);
    }
  }
  return providers;
}

async function launchProviderLoginTerminal({
  local,
  setupHost,
  setupPort,
  providerId,
  requestedMode,
  headlessNoShell,
}) {
  const body = { mode: requestedMode, ...(headlessNoShell ? { headlessNoShell: true } : {}) };
  if (setupHost && Number.isInteger(setupPort) && setupPort > 0) {
    return await requestJsonOverHttp({
      host: setupHost,
      port: setupPort,
      method: 'POST',
      pathname: `/system/setup/providers/${encodeURIComponent(providerId)}/login-terminal`,
      body,
    });
  }
  return await local.POST('/system/setup/providers/{providerId}/login-terminal', {
    params: { path: { providerId } },
    body,
  });
}

function extractProviderIdsFromSetupResponse(response) {
  const successData = unwrapSuccessData(response);
  const body = unwrapResponseBody(response);
  const candidates = [successData, body];
  const providers = [];
  for (const candidate of candidates) {
    const entries =
      candidate && candidate.data && Array.isArray(candidate.data.providers)
        ? candidate.data.providers
        : Array.isArray(candidate && candidate.providers)
          ? candidate.providers
          : null;
    if (!entries) {
      continue;
    }
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      const entryId =
        typeof entry.id === 'string'
          ? entry.id
          : typeof entry.providerId === 'string'
            ? entry.providerId
            : '';
      const normalized = normalizeOAuthProviderId(entryId);
      if (!normalized || !SUPPORTED_PROVIDER_SHELL_CANARY_IDS.has(normalized)) {
        continue;
      }
      if (!providers.includes(normalized)) {
        providers.push(normalized);
      }
    }
  }
  return providers;
}

async function fetchSetupAvailableProviderIds({ local, setupHost, setupPort }) {
  if (setupHost && Number.isInteger(setupPort) && setupPort > 0) {
    const response = await requestJsonOverHttp({
      host: setupHost,
      port: setupPort,
      method: 'GET',
      pathname: '/system/setup/providers/available',
    });
    return extractProviderIdsFromSetupResponse(response);
  }
  const response = await local.GET('/system/setup/providers/available');
  return extractProviderIdsFromSetupResponse(response);
}

async function resolveProviderShellCanaryProviders({ local, setupHost, setupPort }) {
  const envProviders = parseProviderIdList(process.env.AGLIT_SMOKE_PROVIDER_SHELL_CANARY_PROVIDERS);
  if (envProviders.length > 0) {
    return envProviders;
  }

  try {
    const discovered = await fetchSetupAvailableProviderIds({ local, setupHost, setupPort });
    if (discovered.length > 0) {
      return discovered;
    }
  } catch (error) {
    ok(
      `provider shell launch canary could not list setup providers; using fallback list (${
        error && error.message ? error.message : String(error)
      })`
    );
  }

  return parseProviderIdList('', 'gemini,codex,claude');
}

async function cleanupSetupTerminalWindow({ local, windowId }) {
  if (!windowId) {
    return;
  }
  const lineBreak = process.platform === 'win32' ? '\r\n' : '\r';
  const cleanupInputs = ['\u0003', '\u0003', `exit${lineBreak}`];
  for (const payload of cleanupInputs) {
    try {
      await writeSetupTerminalInput({ local, windowId, data: payload });
    } catch {
      // Ignore cleanup write failures.
    }
    await sleep(120);
  }
}

async function runProviderShellLaunchCanary({ local, setupHost, setupPort }) {
  if ((process.env.AGLIT_SMOKE_SKIP_PROVIDER_SHELL_CANARY || '').trim() === '1') {
    ok('skipping provider shell launch canary (AGLIT_SMOKE_SKIP_PROVIDER_SHELL_CANARY=1)');
    return;
  }

  const providers = await resolveProviderShellCanaryProviders({ local, setupHost, setupPort });
  if (providers.length === 0) {
    return;
  }

  const timeoutMs = getEnvTimeoutMs(
    'AGLIT_SMOKE_PROVIDER_SHELL_CANARY_TIMEOUT_MS',
    process.platform === 'win32' ? 15_000 : 8_000
  );
  const shellErrorPattern =
    /unexpected token|fullyqualifiederrorid\s*:\s*unexpectedtoken|is not recognized as an internal or external command|command not found|the term .+ is not recognized/i;

  for (const providerId of providers) {
    let windowId = '';
    let launchCommand = '';
    const isGeminiProvider = providerId === 'google' || providerId === 'gemini';
    const geminiProcessBaselineCount = isGeminiProvider ? getGeminiCliProcessCount() : 0;
    try {
      const loginResponse = await launchProviderLoginTerminal({
        local,
        setupHost,
        setupPort,
        providerId,
        requestedMode: 'login',
        headlessNoShell: false,
      });
      windowId = resolveWindowIdFromTerminalInitResponse(loginResponse);
      launchCommand = resolveLaunchCommandFromTerminalInitResponse(loginResponse);
    } catch (error) {
      fail(
        `provider shell launch canary failed to launch ${providerId}: ${
          error && error.message ? error.message : String(error)
        }`
      );
    }

    if (!windowId) {
      fail(`provider shell launch canary missing windowId for provider=${providerId}`);
    }

    if (process.platform === 'win32' && launchCommand) {
      const looksBareQuotedExec = /^\s*"[A-Za-z]:\\[^"]+"\s+"[A-Za-z]:\\[^"]+"/.test(launchCommand);
      const hasPowerShellCallOperator = /^\s*&\s+"/.test(launchCommand);
      if (looksBareQuotedExec && !hasPowerShellCallOperator) {
        await cleanupSetupTerminalWindow({ local, windowId });
        fail(
          `provider shell launch canary detected non-PowerShell-safe launch command for ${providerId}: ${launchCommand}`
        );
      }
    }

    const scan = await waitForSetupTerminalPattern({
      local,
      windowId,
      pattern: shellErrorPattern,
      timeoutMs,
    });

    await cleanupSetupTerminalWindow({ local, windowId });
    if (isGeminiProvider) {
      const settleDeadline = Date.now() + 2500;
      while (Date.now() < settleDeadline) {
        if (getGeminiCliProcessCount() <= geminiProcessBaselineCount) {
          break;
        }
        await sleep(200);
      }
      if (getGeminiCliProcessCount() > geminiProcessBaselineCount) {
        await terminateGeminiCliProcesses('provider shell launch canary cleanup');
      }
    }

    if (scan.matched) {
      const preview = normalizeTerminalText(scan.content || '').slice(-1200);
      fail(
        `provider shell launch canary detected shell parse/execution error for ${providerId}. terminalTail="${preview}"`
      );
    }

    ok(`provider shell launch canary passed (${providerId})`);
  }
}

async function runChromeExtensionConnectivityCanary({ setupHost, setupPort }) {
  const enabled = getEnvInteger('AGLIT_SMOKE_REQUIRE_CHROME_EXTENSION_CONNECTED', 1, {
    min: 0,
    max: 1,
  });
  if (enabled !== 1) {
    ok(
      'skipping Chrome extension connectivity canary (AGLIT_SMOKE_REQUIRE_CHROME_EXTENSION_CONNECTED=0)'
    );
    return;
  }

  if (!setupHost || !Number.isInteger(setupPort) || setupPort <= 0) {
    fail('Chrome extension connectivity canary requires a valid setup endpoint host/port');
  }

  try {
    await requestJsonOverHttp({
      host: setupHost,
      port: setupPort,
      method: 'POST',
      pathname: '/system/chrome-extension-ensure',
      body: {},
    });
  } catch (error) {
    fail(
      `Chrome extension connectivity canary failed to ensure extension bridge: ${
        error && error.message ? error.message : String(error)
      }`
    );
  }

  let statusResponse = null;
  try {
    statusResponse = await requestJsonOverHttp({
      host: setupHost,
      port: setupPort,
      method: 'GET',
      pathname: '/system/chrome-extension-status',
    });
  } catch (error) {
    fail(
      `Chrome extension connectivity canary failed to query extension status: ${
        error && error.message ? error.message : String(error)
      }`
    );
  }

  const status =
    statusResponse && typeof statusResponse === 'object' && statusResponse.data
      ? statusResponse.data
      : statusResponse;

  if (!status || typeof status !== 'object') {
    fail('Chrome extension connectivity canary received an invalid status payload');
  }

  const blockers = [];
  if (!status.chromeInstalled) {
    blockers.push('chromeInstalled=false');
  }
  if (!status.extensionInstalled) {
    blockers.push('extensionInstalled=false');
  }
  if (status.connected !== true) {
    blockers.push('connected=false');
  }
  if (status.userScriptsSupported === false) {
    blockers.push('userScriptsSupported=false');
  }
  if (status.userScriptsEnabled === false) {
    blockers.push('userScriptsEnabled=false');
  }

  if (blockers.length > 0) {
    const details = JSON.stringify({
      status: status.status || null,
      extensionId: status.extensionId || null,
      extensionProfile: status.extensionProfile || null,
      chromeInstalled: Boolean(status.chromeInstalled),
      extensionInstalled: Boolean(status.extensionInstalled),
      connected: Boolean(status.connected),
      userScriptsSupported:
        typeof status.userScriptsSupported === 'boolean' ? status.userScriptsSupported : null,
      userScriptsEnabled:
        typeof status.userScriptsEnabled === 'boolean' ? status.userScriptsEnabled : null,
      userScriptsConfigured:
        typeof status.userScriptsConfigured === 'boolean' ? status.userScriptsConfigured : null,
      userScriptsLastError:
        typeof status.userScriptsLastError === 'string' ? status.userScriptsLastError : null,
      nativeHostManifestExists:
        typeof status.nativeHostManifestExists === 'boolean'
          ? status.nativeHostManifestExists
          : null,
      nativeHostManifestPath:
        typeof status.nativeHostManifestPath === 'string' ? status.nativeHostManifestPath : null,
    });
    fail(`Chrome extension connectivity canary failed (${blockers.join(', ')}). status=${details}`);
  }

  const smokeUserDataPath = (
    process.env.AGLIT_SMOKE_USER_DATA_PATH ||
    process.env.AGLIT_USER_DATA_PATH ||
    ''
  ).trim();
  assertSmokeDidNotMutateNativeHostManifests(smokeUserDataPath);

  ok(
    `Chrome extension connectivity canary passed (extensionId=${status.extensionId || 'unknown'}, profile=${status.extensionProfile || 'unknown'})`
  );
}

async function requestJsonOverHttp({ host, port, method, pathname, body, timeoutMs = 30_000 }) {
  if (!host || !Number.isInteger(port) || port <= 0) {
    throw new Error('invalid HTTP endpoint');
  }
  if (!method || !pathname) {
    throw new Error('invalid HTTP request arguments');
  }

  return await new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body);
    const request = http.request(
      {
        host,
        port,
        path: pathname,
        method,
        headers: {
          Accept: 'application/json',
          ...(payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
              }
            : {}),
        },
      },
      response => {
        const chunks = [];
        response.on('data', chunk => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        });
        response.on('end', () => {
          const rawBody = Buffer.concat(chunks).toString('utf8').trim();
          let parsedBody = null;
          if (rawBody) {
            try {
              parsedBody = JSON.parse(rawBody);
            } catch {
              parsedBody = { raw: rawBody };
            }
          }
          const statusCode = response.statusCode || 0;
          if (statusCode >= 200 && statusCode < 300) {
            resolve(parsedBody || {});
            return;
          }
          const detail =
            parsedBody && typeof parsedBody.error === 'string'
              ? parsedBody.error
              : rawBody || `HTTP ${statusCode}`;
          reject(new Error(`HTTP ${statusCode}: ${detail}`));
        });
      }
    );

    request.on('error', error => reject(error));
    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error(`request timeout after ${timeoutMs}ms`));
    });
    if (payload) {
      request.write(payload);
    }
    request.end();
  });
}

async function readSetupTerminalHistory({ local, windowId }) {
  const history = await awaitWithTimeout(
    local.GET('/system/setup/terminal/{windowId}/history', {
      params: { path: { windowId }, query: { sessionId: windowId } },
    }),
    getEnvTimeoutMs('AGLIT_SMOKE_SETUP_TERMINAL_IO_TIMEOUT_MS', 15_000),
    `setup terminal history read (${windowId})`
  );
  const historyData = unwrapSuccessData(history);
  return historyData && typeof historyData.content === 'string' ? historyData.content : '';
}

async function writeSetupTerminalInput({ local, windowId, data }) {
  await awaitWithTimeout(
    local.POST('/system/setup/terminal/{windowId}/input', {
      params: { path: { windowId } },
      body: { data },
    }),
    getEnvTimeoutMs('AGLIT_SMOKE_SETUP_TERMINAL_IO_TIMEOUT_MS', 15_000),
    `setup terminal input write (${windowId})`
  );
}

async function waitForSetupTerminalPattern({ local, windowId, pattern, timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  let lastHistory = '';
  while (Date.now() < deadline) {
    try {
      const content = await readSetupTerminalHistory({ local, windowId });
      lastHistory = content;
      if (pattern.test(normalizeTerminalText(content))) {
        return { matched: true, content };
      }
    } catch {
      // Retry.
    }
    await sleep(300);
  }
  return { matched: false, content: lastHistory };
}

async function waitForSetupTerminalStreamMatch({ host, port, windowId, timeoutMs, matcher }) {
  if (!host || !Number.isInteger(port) || port <= 0) {
    return { matched: false, match: null, content: '', error: 'invalid-endpoint' };
  }
  if (!windowId || typeof matcher !== 'function') {
    return { matched: false, match: null, content: '', error: 'invalid-args' };
  }

  return await new Promise(resolve => {
    let settled = false;
    let lastText = '';
    let sseBuffer = '';
    let request = null;
    let response = null;
    let timer = null;
    const targetPath = `/system/setup/terminal/${encodeURIComponent(windowId)}/stream`;

    const finish = result => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      try {
        if (request) {
          request.destroy();
        }
      } catch {}
      try {
        if (response) {
          response.destroy();
        }
      } catch {}
      resolve({
        matched: result && result.matched === true,
        match: result && result.match ? result.match : null,
        content: typeof result?.content === 'string' ? result.content : lastText,
        error: typeof result?.error === 'string' ? result.error : '',
      });
    };

    request = http.request(
      {
        host,
        port,
        path: targetPath,
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        },
      },
      res => {
        response = res;
        if ((res.statusCode || 0) >= 400) {
          const statusText = typeof res.statusCode === 'number' ? String(res.statusCode) : 'error';
          finish({ matched: false, content: lastText, error: `http-${statusText}` });
          return;
        }

        res.setEncoding('utf8');
        res.on('data', chunk => {
          if (!chunk) {
            return;
          }

          sseBuffer += String(chunk).replace(/\r\n/g, '\n');
          let boundaryIndex = sseBuffer.indexOf('\n\n');
          while (boundaryIndex !== -1) {
            const eventBlock = sseBuffer.slice(0, boundaryIndex);
            sseBuffer = sseBuffer.slice(boundaryIndex + 2);

            const dataLines = eventBlock
              .split('\n')
              .filter(line => line.startsWith('data:'))
              .map(line => line.slice(5).trimStart());

            if (dataLines.length > 0) {
              const payloadText = dataLines.join('\n');
              try {
                const parsed = JSON.parse(payloadText);
                if (parsed && parsed.type === 'data' && typeof parsed.data === 'string') {
                  const decoded = Buffer.from(parsed.data, 'base64').toString('utf8');
                  if (decoded) {
                    lastText = `${lastText}${decoded}`;
                    if (lastText.length > 65536) {
                      lastText = lastText.slice(-65536);
                    }
                    const normalized = normalizeTerminalText(lastText);
                    const match = matcher(normalized, lastText);
                    if (match) {
                      finish({ matched: true, match, content: lastText });
                      return;
                    }
                  }
                }
              } catch {
                // Ignore malformed SSE payloads and continue scanning.
              }
            }

            boundaryIndex = sseBuffer.indexOf('\n\n');
          }
        });

        res.on('end', () => {
          finish({ matched: false, content: lastText, error: 'stream-ended' });
        });

        res.on('error', error => {
          finish({
            matched: false,
            content: lastText,
            error: error && error.message ? error.message : String(error),
          });
        });
      }
    );

    request.on('error', error => {
      finish({
        matched: false,
        content: lastText,
        error: error && error.message ? error.message : String(error),
      });
    });
    request.end();

    timer = setTimeout(() => {
      finish({ matched: false, content: lastText, error: 'timeout' });
    }, timeoutMs);
    timer.unref?.();
  });
}

function resolveProviderOAuthKickoffCommands(providerId, mode) {
  const normalizedProvider = normalizeOAuthProviderId(providerId);
  const sequenceMode = mode === 'relogin' ? 'relogin' : 'login';
  const sharedModeConfig =
    PROVIDER_AUTH_SEQUENCES && typeof PROVIDER_AUTH_SEQUENCES === 'object'
      ? PROVIDER_AUTH_SEQUENCES[sequenceMode]
      : null;
  const sequence =
    sharedModeConfig &&
    typeof sharedModeConfig === 'object' &&
    Array.isArray(sharedModeConfig[normalizedProvider])
      ? sharedModeConfig[normalizedProvider]
      : null;
  if (Array.isArray(sequence) && sequence.length > 0) {
    return sequence;
  }
  return [''];
}

async function sendProviderOAuthKickoffSequence({ local, windowId, providerId, mode }) {
  const normalizedProvider = normalizeOAuthProviderId(providerId);
  const isGeminiLike = normalizedProvider === 'google' || normalizedProvider === 'gemini';
  const isClaudeLike = normalizedProvider === 'anthropic' || normalizedProvider === 'claude';
  const lineBreak = isClaudeLike ? '\r' : process.platform === 'win32' ? '\r\n' : '\r';
  const commands = resolveProviderOAuthKickoffCommands(providerId, mode);
  const baseDelayMs = process.platform === 'win32' ? 260 : 180;
  const stepDelayMs = process.platform === 'win32' ? 420 : 300;

  for (let index = 0; index < commands.length; index += 1) {
    const command = commands[index];
    const payload = command ? `${command}${lineBreak}` : lineBreak;
    await sleep(baseDelayMs + index * stepDelayMs);
    try {
      await writeSetupTerminalInput({ local, windowId, data: payload });
    } catch {
      // Ignore single-step send failures and continue attempting the sequence.
    }
  }

  if (!isClaudeLike && isGeminiLike && process.platform === 'win32') {
    await sleep(baseDelayMs + commands.length * stepDelayMs + 700);
    try {
      await writeSetupTerminalInput({ local, windowId, data: lineBreak });
    } catch {
      // Ignore trailing enter send failure.
    }
  }
}

async function maybeHandleClaudeLoginPrompts({ local, windowId, plainHistory, state }) {
  if (!state || typeof state !== 'object') {
    return;
  }
  const lowered = String(plainHistory || '').toLowerCase();
  const compact = lowered.replace(/\s+/g, '');
  const now = Date.now();
  const canSend = now - (state.lastInputAtMs || 0) >= 1200;
  if (!canSend) {
    return;
  }

  const sendEnter = async reason => {
    await writeSetupTerminalInput({ local, windowId, data: '\r' });
    state.lastInputAtMs = Date.now();
    ok(`provider OAuth canary auto-confirmed Claude prompt (${reason})`);
  };

  if (
    !state.themeConfirmed &&
    (compact.includes('choosethetextstylethatlooksbestwithyourterminal') ||
      compact.includes('syntaxhighlightingavailableonlyinnativebuild'))
  ) {
    state.themeConfirmed = true;
    await sendEnter('theme');
    return;
  }

  if (
    !state.loginChoiceConfirmed &&
    (lowered.includes('select login method') ||
      lowered.includes('claude account with subscription') ||
      compact.includes('selectloginmethod') ||
      compact.includes('claudeaccountwithsubscription'))
  ) {
    state.loginChoiceConfirmed = true;
    await sendEnter('login-method');
    return;
  }

  if (
    !state.googleChoiceConfirmed &&
    (lowered.includes('continue with google') ||
      lowered.includes('sign in with google') ||
      compact.includes('continuewithgoogle') ||
      compact.includes('signinwithgoogle'))
  ) {
    state.googleChoiceConfirmed = true;
    await sendEnter('google-choice');
  }
}

function getProviderAuthResetPaths(providerId, smokeUserData) {
  const normalizedProvider = normalizeOAuthProviderId(providerId);
  if (!smokeUserData) {
    return [];
  }
  if (normalizedProvider === 'gemini') {
    return [path.join(smokeUserData, '.gemini')];
  }
  if (normalizedProvider === 'claude') {
    return [path.join(smokeUserData, 'claude'), path.join(smokeUserData, '.claude')];
  }
  if (normalizedProvider === 'codex') {
    return [
      path.join(smokeUserData, 'codex-home'),
      path.join(smokeUserData, '.codex'),
      path.join(smokeUserData, '.config', 'codex'),
      path.join(smokeUserData, '.codex-home'),
    ];
  }
  if (normalizedProvider === 'qwen') {
    return [
      path.join(smokeUserData, 'qwen-home'),
      path.join(smokeUserData, '.qwen'),
      path.join(smokeUserData, '.config', 'qwen'),
    ];
  }
  return [];
}

function getHostProviderAuthResetPaths(providerId) {
  const normalizedProvider = normalizeOAuthProviderId(providerId);
  const homeDir = os.homedir();
  if (!homeDir) {
    return [];
  }
  if (normalizedProvider === 'gemini') {
    return [];
  }
  if (normalizedProvider === 'claude') {
    return [path.join(homeDir, '.claude'), path.join(homeDir, '.claude.json')];
  }
  if (normalizedProvider === 'codex') {
    const paths = [
      path.join(homeDir, '.codex'),
      path.join(homeDir, '.config', 'codex'),
      path.join(homeDir, '.codex-home'),
    ];
    if (process.platform === 'darwin') {
      paths.push(path.join(homeDir, 'Library', 'Application Support', 'codex'));
    }
    return paths;
  }
  if (normalizedProvider === 'qwen') {
    return [path.join(homeDir, '.qwen'), path.join(homeDir, '.config', 'qwen')];
  }
  return [];
}

function resetClaudeMacKeychainCredential() {
  if (process.platform !== 'darwin') {
    return;
  }
  const username = (() => {
    try {
      return os.userInfo().username || '';
    } catch {
      return '';
    }
  })();
  if (!username) {
    return;
  }
  const result = spawnSync(
    'security',
    ['delete-generic-password', '-s', 'Claude Code-credentials', '-a', username],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  if (result.status === 0) {
    ok('provider OAuth canary removed macOS Claude keychain credential');
    return;
  }
  const detail = `${result.stderr || ''}${result.stdout || ''}`.toLowerCase();
  if (detail.includes('could not be found') || detail.includes('item not found')) {
    return;
  }
  console.warn(
    `[smoke-prod-canary-worker] WARN: failed to clear Claude keychain credential: ${
      (result.stderr || result.stdout || '').trim() || `exit=${result.status}`
    }`
  );
}

function resetProviderAuthState({ providerId, smokeUserData }) {
  const resetHostProviderAuth =
    getEnvInteger('AGLIT_SMOKE_RESET_HOST_PROVIDER_AUTH', 0, { min: 0, max: 1 }) === 1;
  const resetClaudeKeychain =
    process.platform === 'darwin' &&
    getEnvInteger('AGLIT_SMOKE_RESET_CLAUDE_KEYCHAIN', 0, { min: 0, max: 1 }) === 1;
  const removed = [];
  const candidates = Array.from(
    new Set([
      ...getProviderAuthResetPaths(providerId, smokeUserData),
      ...(resetHostProviderAuth ? getHostProviderAuthResetPaths(providerId) : []),
    ])
  );
  for (const candidate of candidates) {
    if (!candidate || !fileExists(candidate)) {
      continue;
    }
    try {
      fs.rmSync(candidate, { recursive: true, force: true });
      removed.push(candidate);
    } catch (error) {
      fail(
        `provider OAuth canary failed to reset auth path for ${providerId}: ${candidate} (${
          error && error.message ? error.message : String(error)
        })`
      );
    }
  }
  if (
    normalizeOAuthProviderId(providerId) === 'claude' &&
    resetHostProviderAuth &&
    resetClaudeKeychain
  ) {
    resetClaudeMacKeychainCredential();
  }
  if (removed.length > 0) {
    ok(
      `provider OAuth canary reset auth state for ${providerId}: ${removed
        .map(entry => `${entry}`)
        .join(', ')}`
    );
  }
}

async function fetchCliAuthStatusSnapshot({ local, setupHost, setupPort }) {
  if (setupHost && Number.isInteger(setupPort) && setupPort > 0) {
    return await requestJsonOverHttp({
      host: setupHost,
      port: setupPort,
      method: 'GET',
      pathname: '/system/cli-auth-status',
    });
  }
  return await local.GET('/system/cli-auth-status');
}

function isProviderLoggedInFromCliSnapshot(providerId, snapshot) {
  const status = unwrapResponseBody(snapshot) || {};
  const normalizedProvider = normalizeOAuthProviderId(providerId);
  if (normalizedProvider === 'gemini') {
    return Boolean(status.geminiCodeLoggedIn);
  }
  if (normalizedProvider === 'claude') {
    return Boolean(status.claudeCodeLoggedIn);
  }
  if (normalizedProvider === 'codex') {
    return Boolean(status.codexLoggedIn);
  }
  if (normalizedProvider === 'qwen') {
    return Boolean(status.qwenLoggedIn);
  }
  return false;
}

function getProviderEvidencePaths(providerId, snapshot) {
  const status = unwrapResponseBody(snapshot) || {};
  const normalizedProvider = normalizeOAuthProviderId(providerId);
  if (normalizedProvider === 'gemini') {
    return Array.isArray(status.geminiCodeEvidencePaths) ? status.geminiCodeEvidencePaths : [];
  }
  if (normalizedProvider === 'claude') {
    return Array.isArray(status.claudeCodeEvidencePaths) ? status.claudeCodeEvidencePaths : [];
  }
  if (normalizedProvider === 'codex') {
    return Array.isArray(status.codexEvidencePaths) ? status.codexEvidencePaths : [];
  }
  if (normalizedProvider === 'qwen') {
    return Array.isArray(status.qwenEvidencePaths) ? status.qwenEvidencePaths : [];
  }
  return [];
}

function isFilesystemEvidencePath(value) {
  if (typeof value !== 'string') {
    return false;
  }
  const candidate = value.trim();
  if (!candidate) {
    return false;
  }
  if (candidate.startsWith('Environment variable:')) {
    return false;
  }
  if (path.isAbsolute(candidate)) {
    return true;
  }
  // Windows absolute path support when canary runs cross-platform.
  return /^[a-zA-Z]:[\\/]/.test(candidate);
}

function cleanupProviderEvidencePaths(providerId, evidencePaths) {
  const removed = [];
  for (const evidencePath of evidencePaths) {
    if (!isFilesystemEvidencePath(evidencePath)) {
      continue;
    }
    if (!fileExists(evidencePath)) {
      continue;
    }
    try {
      fs.rmSync(evidencePath, { recursive: true, force: true });
      removed.push(evidencePath);
    } catch (error) {
      console.warn(
        `[smoke-prod-canary-worker] WARN: failed to remove lingering ${providerId} evidence path ${evidencePath}: ${
          error && error.message ? error.message : String(error)
        }`
      );
    }
  }
  if (removed.length > 0) {
    ok(
      `provider OAuth canary removed lingering ${providerId} evidence paths: ${removed.join(', ')}`
    );
  }
}

async function ensureProviderLoggedOutBeforeOauthLaunch({
  local,
  setupHost,
  setupPort,
  providerId,
  smokeUserData,
  maxAttempts = 4,
}) {
  let lastSnapshot = null;
  let lastEvidence = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    resetProviderAuthState({ providerId, smokeUserData });
    await sleep(300 + attempt * 150);
    const snapshot = await fetchCliAuthStatusSnapshot({ local, setupHost, setupPort });
    lastSnapshot = snapshot;
    if (!isProviderLoggedInFromCliSnapshot(providerId, snapshot)) {
      return {
        loggedOut: true,
        snapshot,
        evidence: [],
        attempts: attempt,
      };
    }
    const evidence = getProviderEvidencePaths(providerId, snapshot);
    lastEvidence = evidence;
    cleanupProviderEvidencePaths(providerId, evidence);
    if (attempt < maxAttempts) {
      ok(
        `provider OAuth canary reset attempt ${attempt}/${maxAttempts} still reported logged-in for ${providerId}; retrying`
      );
      await sleep(350 + attempt * 150);
    }
  }
  return {
    loggedOut: false,
    snapshot: lastSnapshot,
    evidence: lastEvidence,
    attempts: maxAttempts,
  };
}

async function waitForProviderLoginCompletion({
  local,
  setupHost,
  setupPort,
  providerId,
  timeoutMs,
}) {
  const deadline = Date.now() + timeoutMs;
  let lastSnapshot = null;
  while (Date.now() < deadline) {
    try {
      const snapshot = await fetchCliAuthStatusSnapshot({ local, setupHost, setupPort });
      lastSnapshot = snapshot;
      if (isProviderLoggedInFromCliSnapshot(providerId, snapshot)) {
        return { loggedIn: true, snapshot };
      }
    } catch {
      // Ignore transient status read failures and continue polling.
    }
    await sleep(2000);
  }
  return { loggedIn: false, snapshot: lastSnapshot };
}

function extractToolMeta(callToolResult) {
  if (!callToolResult || typeof callToolResult !== 'object') {
    return {};
  }
  const meta =
    callToolResult._meta && typeof callToolResult._meta === 'object' ? callToolResult._meta : null;
  return meta || {};
}

function summarizeToolFailure(callToolResult) {
  if (!callToolResult || typeof callToolResult !== 'object') {
    return 'No tool result returned';
  }
  const text = extractJsonText(callToolResult).trim();
  if (text) {
    return text.slice(0, 800);
  }
  return callToolResult.isError ? 'Tool returned isError=true' : 'Tool failed without text output';
}

function extractReturnValueFromBrowserResult(callToolResult) {
  const meta = extractToolMeta(callToolResult);
  if (Object.prototype.hasOwnProperty.call(meta, 'returnValue')) {
    return meta.returnValue;
  }
  const structuredResponse =
    meta.structuredResponse && typeof meta.structuredResponse === 'object'
      ? meta.structuredResponse
      : null;
  if (structuredResponse && Object.prototype.hasOwnProperty.call(structuredResponse, 'result')) {
    return structuredResponse.result;
  }
  return null;
}

function normalizeWindowIdValue(value) {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return '';
}

function normalizeTabIdValue(value) {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return null;
}

function extractArrayFromBrowserMeta(meta, key) {
  if (!meta || typeof meta !== 'object') {
    return [];
  }
  if (Array.isArray(meta[key])) {
    return meta[key];
  }
  const returnValue =
    meta.returnValue && typeof meta.returnValue === 'object' ? meta.returnValue : null;
  if (returnValue && Array.isArray(returnValue[key])) {
    return returnValue[key];
  }
  const structuredResponse =
    meta.structuredResponse && typeof meta.structuredResponse === 'object'
      ? meta.structuredResponse
      : null;
  if (structuredResponse && Array.isArray(structuredResponse[key])) {
    return structuredResponse[key];
  }
  return [];
}

async function executeBrowserAction({
  agentId,
  sessionId,
  action,
  args = {},
  timeoutMs = 120_000,
  reason,
}) {
  const hardTimeoutMs = Math.max(5_000, Number(timeoutMs) || 120_000);
  let timeoutHandle = null;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      reject(new Error(`p1_browser ${action} hard-timeout after ${hardTimeoutMs}ms`));
    }, hardTimeoutMs + 3_000);
    timeoutHandle.unref?.();
  });

  const response = await Promise.race([
    executeTool({
      agentId,
      timeoutMs: hardTimeoutMs,
      request: {
        jsonrpc: '2.0',
        id: `smoke-browser-${action}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
        params: {
          name: 'p1_browser',
          arguments: {
            action,
            ...args,
            x_aglit_ai_tool_reason:
              reason || `Smoke: OAuth canary browser action (${action}) for provider auth`,
          },
        },
        context: { agentId, sessionId },
      },
    }),
    timeoutPromise,
  ]).finally(() => {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  });

  const result = extractCallToolResult(response);
  if (!result || result.isError) {
    throw new Error(`p1_browser ${action} failed: ${summarizeToolFailure(result)}`);
  }
  return result;
}

function resolveWindowIdFromBrowserResult(callToolResult) {
  const meta = extractToolMeta(callToolResult);
  const directMetaWindowId = normalizeWindowIdValue(meta.windowId);
  if (directMetaWindowId) {
    return directMetaWindowId;
  }
  const returnValue =
    meta.returnValue && typeof meta.returnValue === 'object' ? meta.returnValue : null;
  const returnValueWindowId = normalizeWindowIdValue(returnValue && returnValue.windowId);
  if (returnValueWindowId) {
    return returnValueWindowId;
  }
  const structuredResponse =
    meta.structuredResponse && typeof meta.structuredResponse === 'object'
      ? meta.structuredResponse
      : null;
  const structuredWindowId = normalizeWindowIdValue(
    structuredResponse && structuredResponse.windowId
  );
  if (structuredWindowId) {
    return structuredWindowId;
  }
  return '';
}

function parseListedBrowsers(callToolResult) {
  const meta = extractToolMeta(callToolResult);
  const entries = extractArrayFromBrowserMeta(meta, 'browsers');
  return entries
    .map(entry => ({
      windowId: normalizeWindowIdValue(entry && entry.windowId),
      url: entry && typeof entry.url === 'string' ? entry.url.trim() : '',
      title: entry && typeof entry.title === 'string' ? entry.title.trim() : '',
      runtime: entry && typeof entry.runtime === 'string' ? entry.runtime.trim() : '',
    }))
    .filter(entry => Boolean(entry.windowId));
}

function resolveSoleBrowserWindowFallback(
  browsers,
  { providerId, matchedUrl, hostHints, stageLabel }
) {
  if (!Array.isArray(browsers) || browsers.length !== 1) {
    return '';
  }
  const onlyBrowser = browsers[0];
  if (!onlyBrowser || !onlyBrowser.windowId) {
    return '';
  }
  const hasUrl = typeof onlyBrowser.url === 'string' && onlyBrowser.url.trim().length > 0;
  if (hasUrl) {
    return '';
  }

  const hostHintPreview = Array.isArray(hostHints)
    ? hostHints
        .filter(hint => typeof hint === 'string' && hint.trim())
        .slice(0, 3)
        .join(', ')
    : '';
  ok(
    `provider OAuth canary using sole browser session fallback for ${providerId} (${stageLabel}, windowId=${onlyBrowser.windowId}${
      matchedUrl ? `, matchedUrl=${matchedUrl}` : ''
    }${hostHintPreview ? `, hostHints=${hostHintPreview}` : ''})`
  );
  return onlyBrowser.windowId;
}

function parseListedTabs(callToolResult) {
  const meta = extractToolMeta(callToolResult);
  const entries = extractArrayFromBrowserMeta(meta, 'tabs');
  return entries
    .map(entry => ({
      index:
        entry && Number.isInteger(entry.index) && entry.index >= 0
          ? entry.index
          : Number.isFinite(Number(entry?.index))
            ? Number(entry.index)
            : null,
      tabId: normalizeTabIdValue(entry && entry.tabId),
      isActive: Boolean(entry && entry.isActive === true),
      url: entry && typeof entry.url === 'string' ? entry.url.trim() : '',
      title: entry && typeof entry.title === 'string' ? entry.title.trim() : '',
    }))
    .filter(entry => entry.index !== null || entry.tabId !== null);
}

function selectPreferredOauthBrowser(browsers, hostHints) {
  if (!Array.isArray(browsers) || browsers.length === 0) {
    return null;
  }
  const matching = browsers.filter(entry => urlMatchesHostHints(entry.url, hostHints));
  if (matching.length === 0) {
    return null;
  }
  const freshMatch = matching.find(
    entry => !isLikelyStaleOauthContext({ url: entry.url, title: entry.title })
  );
  return freshMatch || matching[0] || null;
}

function selectPreferredOauthTab(tabs, hostHints) {
  if (!Array.isArray(tabs) || tabs.length === 0) {
    return null;
  }
  const matching = tabs.filter(tab => urlMatchesHostHints(tab.url, hostHints));
  if (matching.length === 0) {
    return null;
  }
  const freshTabs = matching.filter(
    tab => !isLikelyStaleOauthContext({ url: tab.url, title: tab.title })
  );
  if (freshTabs.length > 0) {
    const activeFresh = freshTabs.find(tab => tab.isActive);
    return activeFresh || freshTabs[0] || null;
  }
  const activeAny = matching.find(tab => tab.isActive);
  return activeAny || matching[0] || null;
}

function buildProviderOauthAutomationHostHints(providerId, hostHints, matchedUrl) {
  const hints = new Set();
  if (Array.isArray(hostHints)) {
    for (const hint of hostHints) {
      if (typeof hint === 'string' && hint.trim()) {
        hints.add(hint.trim().toLowerCase());
      }
    }
  }
  const normalizedProvider = normalizeOAuthProviderId(providerId);
  if (
    normalizedProvider === 'gemini' ||
    normalizedProvider === 'claude' ||
    normalizedProvider === 'codex'
  ) {
    hints.add('accounts.google.com');
  }
  if (normalizedProvider === 'codex') {
    hints.add('auth.openai.com');
    hints.add('chatgpt.com');
  }
  if (normalizedProvider === 'claude') {
    hints.add('claude.ai');
  }
  if (typeof matchedUrl === 'string' && matchedUrl.trim()) {
    try {
      const host = new URL(matchedUrl).host.toLowerCase();
      if (host) {
        hints.add(host);
      }
    } catch {
      // Ignore malformed URL hints.
    }
  }
  return Array.from(hints);
}

function buildOAuthClickScript({ patterns, allowAccountFallback }) {
  return `(() => {
    const patterns = ${JSON.stringify(patterns.map(pattern => String(pattern || '').toLowerCase()))};
    const allowAccountFallback = ${allowAccountFallback ? 'true' : 'false'};
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
    const lower = value => normalize(value).toLowerCase();
    const visible = el => {
      if (!(el instanceof HTMLElement)) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      if (el.hasAttribute('disabled')) return false;
      const ariaDisabled = String(el.getAttribute('aria-disabled') || '').toLowerCase();
      if (ariaDisabled === 'true') return false;
      return true;
    };
    const collectLabel = el => normalize(
      el.getAttribute('aria-label') ||
      el.getAttribute('title') ||
      el.getAttribute('value') ||
      el.textContent ||
      ''
    );
    const pageText = lower((document.body && document.body.innerText) || '');
    const currentHost = lower(location.hostname || '');
    const authHostLike = /accounts\\.google\\.com|auth\\.openai\\.com|claude\\.ai|anthropic\\.com|codeassist\\.google\\.com/.test(currentHost);
    const hasEmailInput = authHostLike && Array.from(
      document.querySelectorAll('input[type="email"], input#identifierId, input[name*="email" i], input[autocomplete="username"]')
    ).some(visible);
    const hasPasswordInput = authHostLike && Array.from(document.querySelectorAll('input[type="password"]')).some(visible);
    const chooseAccountPage = /choose an account|select an account|pick an account/.test(pageText);
    const selectors = ['button', 'a', '[role="button"]', 'div[role="button"]', 'input[type="submit"]', 'input[type="button"]'];
    const ranked = [];
    const seen = new Set();
    for (const selector of selectors) {
      let nodes = [];
      try {
        nodes = Array.from(document.querySelectorAll(selector));
      } catch {
        nodes = [];
      }
      for (const node of nodes) {
        if (!(node instanceof HTMLElement) || !visible(node)) continue;
        if (seen.has(node)) continue;
        seen.add(node);
        const label = collectLabel(node);
        const labelLower = lower(label);
        if (!labelLower) continue;
        let score = 0;
        for (const pattern of patterns) {
          if (!pattern) continue;
          if (labelLower.includes(pattern)) {
            score = Math.max(score, pattern.length);
          }
        }
        if (score > 0) {
          ranked.push({
            node,
            selector,
            label,
            score,
            area: node.getBoundingClientRect().width * node.getBoundingClientRect().height,
          });
        }
      }
    }
    if (ranked.length === 0 && allowAccountFallback && chooseAccountPage) {
      const accountSelectors = ['[data-identifier]', '[data-email]', 'div[role="link"]', 'li[role="link"]', 'button', 'a', '[role="button"]'];
      const accountCandidates = [];
      for (const selector of accountSelectors) {
        let nodes = [];
        try {
          nodes = Array.from(document.querySelectorAll(selector));
        } catch {
          nodes = [];
        }
        for (const node of nodes) {
          if (!(node instanceof HTMLElement) || !visible(node)) continue;
          const label = collectLabel(node);
          const identifier = normalize(node.getAttribute('data-identifier') || node.getAttribute('data-email') || '');
          const labelLower = lower(label);
          if (!(labelLower.includes('@') || identifier.includes('@') || labelLower.includes('continue as'))) {
            continue;
          }
          accountCandidates.push({
            node,
            selector,
            label: label || identifier,
            score: labelLower.includes('continue as') ? 200 : labelLower.includes('@') ? 150 : 120,
            area: node.getBoundingClientRect().width * node.getBoundingClientRect().height,
          });
        }
      }
      ranked.push(...accountCandidates);
    }
    ranked.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.area - a.area;
    });
    const topLabels = ranked.slice(0, 5).map(entry => entry.label).filter(Boolean);
    if (ranked.length > 0) {
      const target = ranked[0];
      try {
        target.node.click();
      } catch {}
      return {
        clicked: true,
        label: target.label,
        selector: target.selector,
        url: String(location.href || ''),
        title: String(document.title || ''),
        hasEmailInput,
        hasPasswordInput,
        chooseAccountPage,
        topLabels,
      };
    }
    return {
      clicked: false,
      label: '',
      selector: '',
      url: String(location.href || ''),
      title: String(document.title || ''),
      hasEmailInput,
      hasPasswordInput,
      chooseAccountPage,
      topLabels,
    };
  })()`;
}

function getProviderOAuthClickPlan(providerId) {
  const normalizedProvider = normalizeOAuthProviderId(providerId);
  const plan = [];
  if (
    normalizedProvider === 'gemini' ||
    normalizedProvider === 'claude' ||
    normalizedProvider === 'codex'
  ) {
    const continueWithGooglePatterns = [
      'continue with google',
      'sign in with google',
      'log in with google',
      'login with google',
      'use google',
    ];
    // Gemini frequently renders this as a generic "Sign in" button on the
    // Google first-party OAuth page instead of "Continue with Google".
    if (normalizedProvider === 'gemini') {
      continueWithGooglePatterns.push('sign in', 'signin');
    }
    plan.push({
      name: 'continue_with_google',
      patterns: continueWithGooglePatterns,
      allowAccountFallback: false,
    });
  }
  plan.push({
    name: 'choose_account',
    patterns: ['continue as', 'choose an account', 'select an account', 'pick an account'],
    allowAccountFallback: true,
  });
  plan.push({
    name: 'authorize',
    patterns: [
      'authorize',
      'allow',
      'approve',
      'accept',
      'grant access',
      'continue',
      'yes, continue',
      'continue to app',
    ],
    allowAccountFallback: false,
  });
  return plan;
}

function providerRequiresGoogleButtonClick(providerId) {
  const normalizedProvider = normalizeOAuthProviderId(providerId);
  return (
    normalizedProvider === 'gemini' ||
    normalizedProvider === 'claude' ||
    normalizedProvider === 'codex'
  );
}

function providerRequiresAuthorizeButtonClick(providerId) {
  const normalizedProvider = normalizeOAuthProviderId(providerId);
  return (
    normalizedProvider === 'gemini' ||
    normalizedProvider === 'claude' ||
    normalizedProvider === 'codex'
  );
}

function isProviderOAuthSuccessPage(providerId, pageInfo) {
  const normalizedProvider = normalizeOAuthProviderId(providerId);
  const url = String(pageInfo?.url || '')
    .trim()
    .toLowerCase();
  const title = String(pageInfo?.title || '')
    .trim()
    .toLowerCase();
  if (!url && !title) {
    return false;
  }
  if (normalizedProvider === 'gemini') {
    return (
      url.includes('developers.google.com/gemini-code-assist/auth/auth_success') ||
      title.includes('authentication successful')
    );
  }
  return false;
}

function providerAllowsOauthNavigateFallback(providerId) {
  void providerId;
  return (
    getEnvInteger('AGLIT_SMOKE_OAUTH_ALLOW_NAVIGATE_FALLBACK', 0, {
      min: 0,
      max: 1,
    }) === 1
  );
}

function inferOauthClickKind({ label, intendedStepName }) {
  const normalizedLabel = String(label || '')
    .trim()
    .toLowerCase();
  const stepName = String(intendedStepName || '')
    .trim()
    .toLowerCase();
  if (
    normalizedLabel.includes('continue with google') ||
    normalizedLabel.includes('sign in with google') ||
    normalizedLabel.includes('log in with google') ||
    normalizedLabel.includes('login with google') ||
    normalizedLabel.includes('use google')
  ) {
    return 'continue_with_google';
  }
  if (
    normalizedLabel.includes('continue as') ||
    normalizedLabel.includes('choose an account') ||
    normalizedLabel.includes('select an account') ||
    normalizedLabel.includes('pick an account')
  ) {
    return 'choose_account';
  }
  if (
    normalizedLabel.includes('authorize') ||
    normalizedLabel.includes('allow') ||
    normalizedLabel.includes('approve') ||
    normalizedLabel.includes('accept') ||
    normalizedLabel.includes('grant access') ||
    normalizedLabel.includes('continue to app') ||
    normalizedLabel.includes('yes, continue')
  ) {
    return 'authorize';
  }
  if (
    stepName === 'continue_with_google' ||
    stepName === 'choose_account' ||
    stepName === 'authorize'
  ) {
    return stepName;
  }
  return 'unknown';
}

async function maybeSwitchToOauthTab({ agentId, sessionId, windowId, hostHints }) {
  try {
    const listTabsResult = await executeBrowserAction({
      agentId,
      sessionId,
      action: 'list_tabs',
      args: { windowId },
      timeoutMs: 45_000,
      reason: 'Smoke: list tabs for OAuth tab focus',
    });
    const tabs = parseListedTabs(listTabsResult);
    if (!tabs.length) {
      return;
    }
    const activeMatch = tabs.find(tab => tab.isActive && urlMatchesHostHints(tab.url, hostHints));
    const activeMatchIsFresh = activeMatch
      ? !isLikelyStaleOauthContext({ url: activeMatch.url, title: activeMatch.title })
      : false;
    if (activeMatch && activeMatchIsFresh) {
      return;
    }
    const target = selectPreferredOauthTab(tabs, hostHints);
    if (!target) {
      return;
    }
    if (activeMatch && activeMatch.tabId === target.tabId && activeMatch.index === target.index) {
      return;
    }
    if (target.tabId !== null) {
      await executeBrowserAction({
        agentId,
        sessionId,
        action: 'switch_tab',
        args: { windowId, tabId: target.tabId },
        timeoutMs: 45_000,
        reason: 'Smoke: switch to OAuth tab by tabId',
      });
      return;
    }
    if (target.index !== null && Number.isFinite(target.index)) {
      await executeBrowserAction({
        agentId,
        sessionId,
        action: 'switch_tab',
        args: { windowId, tabIndex: target.index },
        timeoutMs: 45_000,
        reason: 'Smoke: switch to OAuth tab by tab index',
      });
    }
  } catch {
    // Best-effort tab focus; continue even when tab introspection fails.
  }
}

async function attemptProviderOAuthBrowserAutoComplete({
  local,
  setupHost,
  setupPort,
  providerId,
  matchedUrl,
  hostHints,
}) {
  const automationEnabled =
    getEnvInteger('AGLIT_SMOKE_OAUTH_AUTO_COMPLETE', 1, { min: 0, max: 1 }) === 1;
  if (!automationEnabled) {
    return { completed: false, skipped: true, reason: 'oauth-auto-complete-disabled' };
  }

  const timeoutMs = getEnvTimeoutMs(
    'AGLIT_SMOKE_OAUTH_AUTOMATION_TIMEOUT_MS',
    process.platform === 'win32' ? 300_000 : 210_000
  );
  const agentId = 'root-agent';
  const sessionId = `smoke-oauth-browser-${providerId}-${Date.now()}`;
  const oauthHostHints = buildProviderOauthAutomationHostHints(providerId, hostHints, matchedUrl);
  const clickPlan = getProviderOAuthClickPlan(providerId);
  const deadline = Date.now() + timeoutMs;

  let windowId = '';
  let clicks = 0;
  let lastPageInfo = null;
  let actionIndex = 0;
  const clickedStepNames = new Set();
  const clickTrace = [];
  let lastDiscoveryError = '';
  let lastBrowsersSeen = 0;
  let lastMatchCandidates = 0;
  let lastBrowserPreview = '';
  let recoveryNavigateAttempts = 0;

  try {
    const listResult = await executeBrowserAction({
      agentId,
      sessionId,
      action: 'list',
      args: {},
      timeoutMs: 60_000,
      reason: 'Smoke: discover browser sessions for OAuth auto-complete',
    });
    const browsers = parseListedBrowsers(listResult);
    lastBrowsersSeen = browsers.length;
    lastMatchCandidates = browsers.filter(entry =>
      urlMatchesHostHints(entry.url, oauthHostHints)
    ).length;
    lastBrowserPreview = browsers
      .slice(0, 3)
      .map(entry => `${entry.windowId}:${(entry.url || entry.title || 'unknown').slice(0, 160)}`)
      .join(' | ');
    const matchedBrowser = selectPreferredOauthBrowser(browsers, oauthHostHints);
    if (matchedBrowser && matchedBrowser.windowId) {
      windowId = matchedBrowser.windowId;
    } else {
      const soleWindowId = resolveSoleBrowserWindowFallback(browsers, {
        providerId,
        matchedUrl,
        hostHints: oauthHostHints,
        stageLabel: 'initial-list',
      });
      if (soleWindowId) {
        windowId = soleWindowId;
      }
    }
  } catch (error) {
    lastDiscoveryError = error && error.message ? error.message : String(error);
    // Ignore initial list failures; we keep polling for a CLI-opened browser window.
  }

  const browserDiscoveryTimeoutMs = Math.min(
    120_000,
    Math.max(30_000, Math.floor(timeoutMs * 0.4))
  );
  const browserDiscoveryDeadline = Date.now() + browserDiscoveryTimeoutMs;
  while (!windowId && Date.now() < browserDiscoveryDeadline) {
    try {
      const listResult = await executeBrowserAction({
        agentId,
        sessionId,
        action: 'list',
        args: {},
        timeoutMs: 45_000,
        reason: 'Smoke: polling for CLI-opened OAuth browser window',
      });
      const browsers = parseListedBrowsers(listResult);
      lastBrowsersSeen = browsers.length;
      lastMatchCandidates = browsers.filter(entry =>
        urlMatchesHostHints(entry.url, oauthHostHints)
      ).length;
      lastBrowserPreview = browsers
        .slice(0, 3)
        .map(entry => `${entry.windowId}:${(entry.url || entry.title || 'unknown').slice(0, 160)}`)
        .join(' | ');
      const matchedBrowser = selectPreferredOauthBrowser(browsers, oauthHostHints);
      if (matchedBrowser && matchedBrowser.windowId) {
        windowId = matchedBrowser.windowId;
        break;
      }
      const soleWindowId = resolveSoleBrowserWindowFallback(browsers, {
        providerId,
        matchedUrl,
        hostHints: oauthHostHints,
        stageLabel: 'polling-list',
      });
      if (soleWindowId) {
        windowId = soleWindowId;
        break;
      }
    } catch (error) {
      lastDiscoveryError = error && error.message ? error.message : String(error);
      // Keep polling until discovery timeout.
    }
    await sleep(1500);
  }

  if (!windowId) {
    const allowNavigateFallback = providerAllowsOauthNavigateFallback(providerId);
    let fallbackUrl = typeof matchedUrl === 'string' ? matchedUrl.trim() : '';
    if (fallbackUrl && isLikelyStaleOauthContext({ url: fallbackUrl, title: '' })) {
      fallbackUrl = '';
    }
    if (!fallbackUrl) {
      const recoveryUrl = getProviderOAuthRecoveryUrl(providerId);
      if (recoveryUrl) {
        fallbackUrl = recoveryUrl;
        ok(`provider OAuth canary using OAuth recovery URL for ${providerId}: ${recoveryUrl}`);
      }
    }
    if (allowNavigateFallback && fallbackUrl) {
      try {
        const navigateResult = await executeBrowserAction({
          agentId,
          sessionId,
          action: 'navigate',
          args: {
            url: fallbackUrl,
            openInBackground: false,
          },
          timeoutMs: 90_000,
          reason: 'Smoke: attach OAuth browser window from terminal URL fallback',
        });
        const fallbackWindowId = resolveWindowIdFromBrowserResult(navigateResult);
        if (fallbackWindowId) {
          windowId = fallbackWindowId;
          ok(
            `provider OAuth canary opened browser from terminal URL fallback for ${providerId} (windowId=${windowId})`
          );
        } else {
          try {
            const postNavigateList = await executeBrowserAction({
              agentId,
              sessionId,
              action: 'list',
              args: {},
              timeoutMs: 45_000,
              reason: 'Smoke: discover browser session after OAuth navigate fallback',
            });
            const browsers = parseListedBrowsers(postNavigateList);
            lastBrowsersSeen = browsers.length;
            lastMatchCandidates = browsers.filter(entry =>
              urlMatchesHostHints(entry.url, oauthHostHints)
            ).length;
            lastBrowserPreview = browsers
              .slice(0, 3)
              .map(
                entry =>
                  `${entry.windowId}:${(entry.url || entry.title || 'unknown').slice(0, 160)}`
              )
              .join(' | ');
            const matchedBrowser = selectPreferredOauthBrowser(browsers, oauthHostHints);
            if (matchedBrowser && matchedBrowser.windowId) {
              windowId = matchedBrowser.windowId;
              ok(
                `provider OAuth canary selected browser session after navigate fallback for ${providerId} (windowId=${windowId})`
              );
            } else {
              const soleWindowId = resolveSoleBrowserWindowFallback(browsers, {
                providerId,
                matchedUrl: fallbackUrl || matchedUrl,
                hostHints: oauthHostHints,
                stageLabel: 'navigate-fallback-list',
              });
              if (soleWindowId) {
                windowId = soleWindowId;
              }
            }
          } catch {
            // Keep deterministic failure output below.
          }
        }
      } catch {
        // Fall through to deterministic failure below.
      }
    }
  }

  if (!windowId) {
    const matchedUrlHint =
      typeof matchedUrl === 'string' && matchedUrl.trim()
        ? `, terminalUrl=${matchedUrl.trim()}`
        : '';
    const fallbackHint = providerAllowsOauthNavigateFallback(providerId)
      ? ', navigateFallback=attempted'
      : '';
    const noBrowserSessionsHint =
      lastBrowsersSeen === 0
        ? ', browserSessions=0 (extension-not-connected-or-no-open-browser)'
        : '';
    const discoveryHint = lastDiscoveryError
      ? `, listError=${String(lastDiscoveryError).slice(0, 220)}`
      : `, browsersSeen=${lastBrowsersSeen}, matchingBrowsers=${lastMatchCandidates}${
          lastBrowserPreview ? `, browserPreview=${lastBrowserPreview}` : ''
        }${noBrowserSessionsHint}`;
    return {
      completed: false,
      skipped: false,
      clicks,
      windowId: '',
      page: lastPageInfo,
      reason: `oauth-browser-window-not-found-${browserDiscoveryTimeoutMs}ms${matchedUrlHint}${fallbackHint}${discoveryHint}`,
      clickedStepNames: Array.from(clickedStepNames),
      clickTrace,
    };
  }

  while (Date.now() < deadline) {
    const statusSnapshot = await fetchCliAuthStatusSnapshot({ local, setupHost, setupPort }).catch(
      () => null
    );
    if (statusSnapshot && isProviderLoggedInFromCliSnapshot(providerId, statusSnapshot)) {
      return {
        completed: true,
        skipped: false,
        clicks,
        windowId,
        page: lastPageInfo,
        clickedStepNames: Array.from(clickedStepNames),
        clickTrace,
      };
    }

    await maybeSwitchToOauthTab({ agentId, sessionId, windowId, hostHints: oauthHostHints });

    const step = clickPlan[actionIndex] || clickPlan[clickPlan.length - 1];
    const clickScript = buildOAuthClickScript({
      patterns: Array.isArray(step?.patterns) ? step.patterns : [],
      allowAccountFallback: step?.allowAccountFallback === true,
    });
    const jsResult = await executeBrowserAction({
      agentId,
      sessionId,
      action: 'execute_javascript',
      args: {
        windowId,
        code: clickScript,
        timeout: 45_000,
      },
      timeoutMs: 80_000,
      reason: `Smoke: OAuth auto-complete click step (${step?.name || 'unknown'})`,
    });

    const returnValue = extractReturnValueFromBrowserResult(jsResult);
    const pageInfo = returnValue && typeof returnValue === 'object' ? returnValue : {};
    lastPageInfo = pageInfo;
    const pageUrl = typeof pageInfo.url === 'string' ? pageInfo.url : '';
    const pageTitle = typeof pageInfo.title === 'string' ? pageInfo.title : '';

    if (isLikelyStaleOauthContext({ url: pageUrl, title: pageTitle })) {
      const recoveryUrl = getProviderOAuthRecoveryUrl(providerId);
      if (recoveryUrl && recoveryNavigateAttempts < 1) {
        recoveryNavigateAttempts += 1;
        await executeBrowserAction({
          agentId,
          sessionId,
          action: 'navigate',
          args: {
            url: recoveryUrl,
            openInBackground: false,
          },
          timeoutMs: 90_000,
          reason: `Smoke: recover stale OAuth page for ${providerId}`,
        });
        actionIndex = 0;
        await sleep(1400);
        continue;
      }
    }

    if (
      clicks === 0 &&
      pageInfo &&
      pageInfo.clicked !== true &&
      isProviderOAuthSuccessPage(providerId, pageInfo)
    ) {
      if (providerRequiresGoogleButtonClick(providerId)) {
        clickedStepNames.add('continue_with_google');
      }
      if (providerRequiresAuthorizeButtonClick(providerId)) {
        clickedStepNames.add('authorize');
      }
    }

    if (pageInfo && pageInfo.clicked === true) {
      clicks += 1;
      const clickedLabel =
        typeof pageInfo.label === 'string' && pageInfo.label.trim().length > 0
          ? pageInfo.label.trim()
          : '';
      const inferredStepName = inferOauthClickKind({
        label: clickedLabel,
        intendedStepName: step?.name || '',
      });
      if (inferredStepName && inferredStepName !== 'unknown') {
        clickedStepNames.add(inferredStepName);
      }
      clickTrace.push({
        intendedStepName: step?.name || 'unknown',
        inferredStepName,
        label: clickedLabel || 'unknown',
        url: typeof pageInfo.url === 'string' ? pageInfo.url : '',
        title: typeof pageInfo.title === 'string' ? pageInfo.title : '',
      });
      if (actionIndex < clickPlan.length - 1) {
        actionIndex += 1;
      }
      await sleep(1800);
      continue;
    }

    const hasEmailInput = pageInfo && pageInfo.hasEmailInput === true;
    const hasPasswordInput = pageInfo && pageInfo.hasPasswordInput === true;
    const chooseAccountPage = pageInfo && pageInfo.chooseAccountPage === true;
    if ((hasPasswordInput || (hasEmailInput && !chooseAccountPage)) && clicks === 0) {
      return {
        completed: false,
        skipped: false,
        clicks,
        windowId,
        page: pageInfo,
        reason: 'oauth-page-requires-manual-credentials',
        clickedStepNames: Array.from(clickedStepNames),
        clickTrace,
      };
    }

    if (actionIndex < clickPlan.length - 1) {
      actionIndex += 1;
    }
    await sleep(1400);
  }

  return {
    completed: false,
    skipped: false,
    clicks,
    windowId,
    page: lastPageInfo,
    reason: `oauth-auto-complete-timeout-${timeoutMs}ms`,
    clickedStepNames: Array.from(clickedStepNames),
    clickTrace,
  };
}

async function runProviderOAuthLaunchCanary({
  local,
  setupHost,
  setupPort,
  providerIdOverride,
  smokeUserData: smokeUserDataOverride,
}) {
  if ((process.env.AGLIT_SMOKE_SKIP_OAUTH_CANARY || '').trim() === '1') {
    ok('skipping provider OAuth canary (AGLIT_SMOKE_SKIP_OAUTH_CANARY=1)');
    return;
  }

  const providerId = normalizeOAuthProviderId(
    providerIdOverride || process.env.AGLIT_SMOKE_OAUTH_PROVIDER || 'gemini'
  );
  if (!providerId) {
    fail('provider OAuth canary requires a provider id');
  }
  if (!SUPPORTED_PROVIDER_SHELL_CANARY_IDS.has(providerId)) {
    fail(`provider OAuth canary received unsupported provider id: ${providerId}`);
  }
  const shouldResetProviderAuth =
    getEnvInteger('AGLIT_SMOKE_RESET_PROVIDER_AUTH', 1, { min: 0, max: 1 }) === 1;
  const requireProviderLogin =
    getEnvInteger('AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN', 1, { min: 0, max: 1 }) === 1;
  const requireProviderLoginStatus =
    getEnvInteger('AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN_STATUS', 1, { min: 0, max: 1 }) === 1;
  const requireRetryLaunch =
    getEnvInteger('AGLIT_SMOKE_OAUTH_REQUIRE_RETRY_LAUNCH', 1, { min: 0, max: 1 }) === 1;
  const smokeUserData = (
    smokeUserDataOverride ||
    process.env.AGLIT_SMOKE_USER_DATA_PATH ||
    process.env.AGLIT_USER_DATA_PATH ||
    ''
  ).trim();
  const mode = (process.env.AGLIT_SMOKE_OAUTH_MODE || 'relogin').trim().toLowerCase();
  const requestedMode =
    shouldResetProviderAuth || requireProviderLogin
      ? 'login'
      : mode === 'login'
        ? 'login'
        : 'relogin';
  const timeoutMs = getEnvTimeoutMs(
    'AGLIT_SMOKE_OAUTH_TIMEOUT_MS',
    process.platform === 'win32' ? 180_000 : 60_000
  );
  const loginCompletionTimeoutMs = getEnvTimeoutMs(
    'AGLIT_SMOKE_PROVIDER_LOGIN_TIMEOUT_MS',
    process.platform === 'win32' ? 180_000 : 120_000
  );
  const isGeminiProvider = providerId === 'google' || providerId === 'gemini';
  const authArtifactBaselineMs = isGeminiProvider ? getGeminiAuthArtifactMtimeMs(smokeUserData) : 0;
  const geminiProcessBaselineCount = isGeminiProvider ? getGeminiCliProcessCount() : 0;
  if (shouldResetProviderAuth) {
    try {
      const resetResult = await ensureProviderLoggedOutBeforeOauthLaunch({
        local,
        setupHost,
        setupPort,
        providerId,
        smokeUserData,
      });
      if (requireProviderLogin && !resetResult.loggedOut) {
        const evidence = Array.isArray(resetResult.evidence) ? resetResult.evidence : [];
        fail(
          `provider OAuth canary reset was insufficient for ${providerId} after ${resetResult.attempts} attempts: provider is still logged in before launch${
            evidence.length > 0 ? ` (evidence=${evidence.join(', ')})` : ''
          }`
        );
      }
    } catch (error) {
      fail(
        `provider OAuth canary failed to verify pre-launch auth state for ${providerId}: ${
          error && error.message ? error.message : String(error)
        }`
      );
    }
  }

  let windowId = '';
  const openedWindowIds = new Set();
  const cleanupProviderLoginTerminal = async () => {
    if (openedWindowIds.size === 0 && !windowId) {
      return;
    }
    const lineBreak = process.platform === 'win32' ? '\r\n' : '\r';
    const cleanupInputs = ['\u0003', '\u0003', `exit${lineBreak}`];
    const windowsToCleanup =
      openedWindowIds.size > 0 ? Array.from(openedWindowIds) : windowId ? [windowId] : [];
    for (const targetWindowId of windowsToCleanup) {
      if (!targetWindowId) {
        continue;
      }
      for (const payload of cleanupInputs) {
        try {
          await writeSetupTerminalInput({ local, windowId: targetWindowId, data: payload });
        } catch {
          // Ignore cleanup write failures.
        }
        await sleep(120);
      }
    }
    openedWindowIds.clear();
    if (isGeminiProvider) {
      const settleDeadline = Date.now() + 2500;
      while (Date.now() < settleDeadline) {
        if (getGeminiCliProcessCount() <= geminiProcessBaselineCount) {
          break;
        }
        await sleep(200);
      }
      const remaining = getGeminiCliProcessCount();
      if (remaining > geminiProcessBaselineCount) {
        await terminateGeminiCliProcesses('provider OAuth canary cleanup');
      }
    }
  };
  const finishPass = async message => {
    await cleanupProviderLoginTerminal();
    ok(message);
  };
  const oauthHeadlessNoShell =
    (process.env.AGLIT_SMOKE_OAUTH_HEADLESS_NO_SHELL || '').trim() === '1';
  try {
    const loginResponse = await launchProviderLoginTerminal({
      local,
      setupHost,
      setupPort,
      providerId,
      requestedMode,
      headlessNoShell: oauthHeadlessNoShell,
    });
    windowId = resolveWindowIdFromTerminalInitResponse(loginResponse);
    if (windowId) {
      openedWindowIds.add(windowId);
    }
  } catch (error) {
    fail(
      `provider OAuth canary failed to launch ${providerId} login terminal: ${
        error && error.message ? error.message : String(error)
      }`
    );
  }
  if (!windowId) {
    fail(`provider OAuth canary could not resolve terminal windowId for provider=${providerId}`);
  }
  if (requireRetryLaunch) {
    let retryWindowId = '';
    try {
      const retryResponse = await launchProviderLoginTerminal({
        local,
        setupHost,
        setupPort,
        providerId,
        requestedMode,
        headlessNoShell: oauthHeadlessNoShell,
      });
      retryWindowId = resolveWindowIdFromTerminalInitResponse(retryResponse);
      if (retryWindowId) {
        openedWindowIds.add(retryWindowId);
      }
    } catch (error) {
      fail(
        `provider OAuth canary failed to relaunch ${providerId} login terminal for retry: ${
          error && error.message ? error.message : String(error)
        }`
      );
    }
    if (!retryWindowId) {
      fail(
        `provider OAuth canary could not resolve retry terminal windowId for provider=${providerId}`
      );
    }
    if (retryWindowId === windowId) {
      fail(
        `provider OAuth canary retry launch reused the same terminal window for ${providerId} (windowId=${windowId})`
      );
    }
    ok(
      `provider OAuth canary retry launch opened a fresh terminal for ${providerId} (initial=${windowId}, retry=${retryWindowId})`
    );
    windowId = retryWindowId;
  }

  const expectedStubMarker = `AGLIT_TEST_OAUTH_OPENED ${providerId}`;
  const hostHints = getProviderOAuthHostHints(providerId);
  const browserLaunchHintPattern =
    /Attempting to open authentication page in your browser|Opening authentication page in your browser|Do you want to continue\?\s*\[Y\/n\]|Otherwise navigate to:/i;
  const isClaudeProvider = providerId === 'anthropic' || providerId === 'claude';
  const claudePromptState = isClaudeProvider
    ? {
        themeConfirmed: false,
        loginChoiceConfirmed: false,
        googleChoiceConfirmed: false,
        lastInputAtMs: 0,
      }
    : null;
  const allowManualKickoff = true;
  const geminiAuthPromptPattern =
    /How would you like to authenticate for this project\?|Login with Google|Enter Gemini API Key|Code Assist login required|Do you want to continue\?\s*\[Y\/n\]/i;
  const geminiContinuePromptPattern = /Do you want to continue\?\s*\[Y\/n\]/i;
  const readyPattern =
    /AGLIT_TEST_CLI_READY|Type your message or @path\/to\/file|What's the first command\?|\u25c7\s+Ready|How would you like to authenticate|Code Assist login required|Get started/i;
  const readyPhaseTimeoutMs = Math.min(120_000, Math.max(30_000, Math.floor(timeoutMs * 0.8)));

  let readyScan = { matched: false, content: '' };
  if (setupHost && Number.isInteger(setupPort) && setupPort > 0) {
    const streamReadyScan = await waitForSetupTerminalStreamMatch({
      host: setupHost,
      port: setupPort,
      windowId,
      timeoutMs: readyPhaseTimeoutMs,
      matcher: plainText => (readyPattern.test(plainText) ? { reason: 'ready' } : null),
    });
    readyScan = { matched: streamReadyScan.matched, content: streamReadyScan.content || '' };
  }
  if (!readyScan.content) {
    readyScan = await waitForSetupTerminalPattern({
      local,
      windowId,
      pattern: readyPattern,
      timeoutMs: readyPhaseTimeoutMs,
    });
  }

  const readyPhaseRaw = readyScan.content || '';
  const readyPhaseHistory = normalizeTerminalText(readyPhaseRaw);
  const readyPhaseUrls = Array.from(
    new Set([
      ...extractUrlsFromRawTerminalText(readyPhaseRaw),
      ...extractUrlsFromText(readyPhaseRaw),
    ])
  );
  const readyPhaseMatchedUrl =
    hostHints.length > 0
      ? readyPhaseUrls.find(url => urlMatchesHostHints(url, hostHints))
      : readyPhaseUrls.find(url => !!url);
  const readyPhaseHasAuthCommand = /(?:^|\n)\s*\/(?:auth|login)\b/i.test(readyPhaseHistory);
  const readyPhaseHasGeminiAuthPrompt =
    isGeminiProvider && geminiAuthPromptPattern.test(readyPhaseHistory);
  const startupOauthSignalDetected =
    readyPhaseHistory.includes(expectedStubMarker) ||
    browserLaunchHintPattern.test(readyPhaseHistory) ||
    Boolean(readyPhaseMatchedUrl) ||
    readyPhaseHasGeminiAuthPrompt;

  if (!readyScan.matched && startupOauthSignalDetected) {
    if (!requireProviderLogin) {
      await finishPass(
        `provider OAuth canary passed during startup (${providerId}, mode=${requestedMode}${
          readyPhaseMatchedUrl ? `, url=${readyPhaseMatchedUrl}` : ''
        })`
      );
      return;
    }
    ok(
      `provider OAuth canary observed startup OAuth signal for ${providerId}; continuing to enforce click/login verification`
    );
  }

  const authSequenceAlreadyTriggered = readyPhaseHasAuthCommand || readyPhaseHasGeminiAuthPrompt;
  if (allowManualKickoff && !authSequenceAlreadyTriggered) {
    await sendProviderOAuthKickoffSequence({ local, windowId, providerId, mode: requestedMode });
  }

  const shellContextErrorPattern = isClaudeProvider
    ? /'\/login' is not recognized as an internal or external command|\/login: command not found/i
    : /'\/auth' is not recognized as an internal or external command|\/auth: command not found/i;
  const oauthMatch = (plainHistory, rawHistory = '') => {
    if (plainHistory.includes(expectedStubMarker)) {
      return { reason: 'stub-marker' };
    }
    if (shellContextErrorPattern.test(plainHistory)) {
      return { reason: 'shell-context-error' };
    }
    const urls = Array.from(
      new Set([
        ...extractUrlsFromRawTerminalText(rawHistory),
        ...extractUrlsFromText(rawHistory),
        ...extractUrlsFromText(plainHistory),
      ])
    );
    const matchedProviderUrl =
      hostHints.length > 0
        ? urls.find(url => urlMatchesHostHints(url, hostHints))
        : urls.find(url => !!url);
    if (matchedProviderUrl) {
      return {
        reason: hostHints.length > 0 ? 'oauth-url' : 'any-url',
        url: matchedProviderUrl,
      };
    }
    if (browserLaunchHintPattern.test(plainHistory)) {
      return { reason: 'oauth-browser-attempt' };
    }
    if (isGeminiProvider && geminiAuthPromptPattern.test(plainHistory)) {
      return { reason: 'gemini-auth-prompt' };
    }
    return null;
  };

  let matchedUrl = '';
  let matchedReason = '';
  let lastHistory = readyScan.content || '';
  if (startupOauthSignalDetected) {
    matchedReason = readyPhaseMatchedUrl
      ? hostHints.length > 0
        ? 'oauth-url'
        : 'any-url'
      : browserLaunchHintPattern.test(readyPhaseHistory)
        ? 'oauth-browser-attempt'
        : readyPhaseHasGeminiAuthPrompt
          ? 'gemini-auth-prompt'
          : readyPhaseHistory.includes(expectedStubMarker)
            ? 'stub-marker'
            : '';
    matchedUrl = readyPhaseMatchedUrl || '';
  }

  if (setupHost && Number.isInteger(setupPort) && setupPort > 0) {
    let resendTimer = null;
    if (allowManualKickoff && !authSequenceAlreadyTriggered) {
      resendTimer = setTimeout(
        () => {
          sendProviderOAuthKickoffSequence({
            local,
            windowId,
            providerId,
            mode: requestedMode,
          }).catch(() => {});
        },
        Math.floor(timeoutMs / 2)
      );
      resendTimer.unref?.();
    }

    const streamOauthScan = await waitForSetupTerminalStreamMatch({
      host: setupHost,
      port: setupPort,
      windowId,
      timeoutMs,
      matcher: (plainText, rawText) => oauthMatch(plainText, rawText),
    });
    if (resendTimer) {
      clearTimeout(resendTimer);
    }
    if (streamOauthScan.content) {
      lastHistory = streamOauthScan.content;
    }
    if (streamOauthScan.matched && streamOauthScan.match) {
      matchedReason = String(streamOauthScan.match.reason || '');
      if (typeof streamOauthScan.match.url === 'string') {
        matchedUrl = streamOauthScan.match.url;
      }
    }
  }

  if (!matchedReason) {
    let resentAuthSequence = false;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const content = await readSetupTerminalHistory({ local, windowId });
        lastHistory = content;
        const plainHistory = normalizeTerminalText(content);
        if (isClaudeProvider) {
          await maybeHandleClaudeLoginPrompts({
            local,
            windowId,
            plainHistory,
            state: claudePromptState,
          });
        }
        const matched = oauthMatch(plainHistory, content);
        if (matched) {
          matchedReason = matched.reason || '';
          matchedUrl = typeof matched.url === 'string' ? matched.url : '';
          break;
        }
        if (isGeminiProvider) {
          const authCommandSeen = /(?:^|\n)\s*\/auth\b/i.test(plainHistory);
          const authArtifactUpdatedMs = getGeminiAuthArtifactMtimeMs(smokeUserData);
          if (authCommandSeen && authArtifactUpdatedMs > authArtifactBaselineMs) {
            matchedReason = 'auth-artifact-updated';
            break;
          }
        }

        if (
          allowManualKickoff &&
          !resentAuthSequence &&
          Date.now() >= deadline - Math.floor(timeoutMs / 2)
        ) {
          resentAuthSequence = true;
          await sendProviderOAuthKickoffSequence({
            local,
            windowId,
            providerId,
            mode: requestedMode,
          });
        }
      } catch {
        // Retry until timeout.
      }
      await sleep(350);
    }
  }

  if (isGeminiProvider && geminiContinuePromptPattern.test(normalizeTerminalText(lastHistory))) {
    const lineBreak = process.platform === 'win32' ? '\r\n' : '\r';
    try {
      await writeSetupTerminalInput({ local, windowId, data: `y${lineBreak}` });
      ok('provider OAuth canary confirmed Gemini browser launch prompt (Y)');
      await sleep(600);
      try {
        const refreshedHistory = await readSetupTerminalHistory({ local, windowId });
        if (refreshedHistory) {
          lastHistory = refreshedHistory;
        }
      } catch {
        // Continue using the prior terminal history snapshot.
      }
    } catch {
      // Best effort; downstream browser discovery will still validate readiness.
    }
  }

  // Keep the provider terminal alive while enforcing login completion checks.
  // We only send early Ctrl+C when login completion is not required.
  if (!requireProviderLogin) {
    try {
      await writeSetupTerminalInput({ local, windowId, data: '\u0003' });
    } catch {}
  }

  if (matchedReason === 'shell-context-error') {
    const preview = normalizeTerminalText(lastHistory).slice(-5000);
    const rawPreview = escapeTerminalForLog(lastHistory).slice(-5000);
    const commandName = isClaudeProvider ? '/login' : '/auth';
    fail(
      `provider OAuth canary sent ${commandName} while terminal was not in provider CLI state (windowId=${windowId}). terminalTail="${preview}" rawTail="${rawPreview}"`
    );
  }

  if (!matchedReason) {
    const normalizedLastHistory = normalizeTerminalText(lastHistory);
    const rawPreview = escapeTerminalForLog(lastHistory).slice(-5000);
    if (isGeminiProvider) {
      const authCommandSeen = /(?:^|\n)\s*\/auth\b/i.test(normalizedLastHistory);
      const authCommandAtShellPrompt =
        /PS [^\n]*>\s*\/auth\b|(?:^|\n)\s*➜[^\n]*\s\/auth\b|(?:^|\n)\s*[%$#>]\s*\/auth\b/i.test(
          normalizedLastHistory
        );
      const authArtifactUpdatedMs = getGeminiAuthArtifactMtimeMs(smokeUserData);
      const geminiProcessCount = getGeminiCliProcessCount();
      if (authCommandSeen && authArtifactUpdatedMs > authArtifactBaselineMs) {
        if (!requireProviderLogin) {
          await finishPass(
            `provider OAuth canary passed (${providerId}, mode=${requestedMode}, signal=auth-artifact-updated)`
          );
          return;
        }
        matchedReason = 'auth-artifact-updated';
      }

      // Gemini CLI can open the browser auth flow without printing the OAuth URL
      // in terminal output. If /auth was accepted in CLI context and a Gemini CLI
      // process is alive, treat it as a valid launch signal and continue with
      // browser/login completion enforcement.
      if (
        !matchedReason &&
        authCommandSeen &&
        !shellContextErrorPattern.test(normalizedLastHistory) &&
        geminiProcessCount > 0 &&
        !authCommandAtShellPrompt
      ) {
        if (!requireProviderLogin) {
          await finishPass(
            `provider OAuth canary passed (${providerId}, mode=${requestedMode}, signal=auth-command-accepted-cli-context)`
          );
          return;
        }
        matchedReason = 'auth-command-accepted-cli-context';
      }
    }
    const preview = normalizeTerminalText(lastHistory).slice(-5000);
    if (!matchedReason) {
      fail(
        `provider OAuth canary timed out waiting for ${providerId} OAuth URL (windowId=${windowId}). terminalTail="${preview}" rawTail="${rawPreview}"`
      );
    }
  }

  const requirePromptEvidence =
    getEnvInteger('AGLIT_SMOKE_OAUTH_REQUIRE_PROMPT_EVIDENCE', 1, {
      min: 0,
      max: 1,
    }) === 1;
  const skipPromptEvidenceForGeminiCliContext =
    isGeminiProvider &&
    (matchedReason === 'auth-command-accepted-cli-context' ||
      matchedReason === 'auth-artifact-updated');
  if (requirePromptEvidence && !skipPromptEvidenceForGeminiCliContext) {
    const promptEvidence = collectProviderOauthPromptEvidence(providerId, lastHistory, matchedUrl);
    if ((providerId === 'gemini' || providerId === 'claude') && !promptEvidence.sawGooglePrompt) {
      const preview = normalizeTerminalText(lastHistory).slice(-5000);
      fail(
        `provider OAuth canary did not observe Google login prompt for ${providerId}. terminalTail="${preview}"`
      );
    }
    if (!promptEvidence.sawAuthorizePrompt) {
      const preview = normalizeTerminalText(lastHistory).slice(-5000);
      fail(
        `provider OAuth canary did not observe OAuth authorize/browser prompt for ${providerId}. terminalTail="${preview}"`
      );
    }
    ok(
      `provider OAuth canary observed prompt evidence for ${providerId} (googlePrompt=${promptEvidence.sawGooglePrompt ? 'yes' : 'n/a'}, authorizePrompt=yes)`
    );
  } else if (requirePromptEvidence && skipPromptEvidenceForGeminiCliContext) {
    ok(
      `provider OAuth canary skipped terminal prompt-evidence checks for ${providerId} (signal=${matchedReason})`
    );
  }

  if (requireProviderLogin) {
    const requireClickEvidence =
      getEnvInteger('AGLIT_SMOKE_OAUTH_REQUIRE_CLICK_EVIDENCE', 1, {
        min: 0,
        max: 1,
      }) === 1;
    let autoCompleteSummary = '';
    try {
      let autoCompleteResult = await attemptProviderOAuthBrowserAutoComplete({
        local,
        setupHost,
        setupPort,
        providerId,
        matchedUrl,
        hostHints,
      });
      const failedPageBeforeRetry =
        autoCompleteResult.page && typeof autoCompleteResult.page === 'object'
          ? autoCompleteResult.page
          : {};
      const failedPageUrlBeforeRetry =
        typeof failedPageBeforeRetry.url === 'string' ? failedPageBeforeRetry.url : '';
      const failedPageTitleBeforeRetry =
        typeof failedPageBeforeRetry.title === 'string' ? failedPageBeforeRetry.title : '';
      const shouldRetryStaleOauthPage =
        !autoCompleteResult.skipped &&
        !autoCompleteResult.completed &&
        isLikelyStaleOauthContext({
          url: failedPageUrlBeforeRetry,
          title: failedPageTitleBeforeRetry,
        });
      if (shouldRetryStaleOauthPage) {
        ok(
          `provider OAuth canary detected stale OAuth page for ${providerId}; requesting a fresh OAuth launch and retrying once`
        );
        await sendProviderOAuthKickoffSequence({
          local,
          windowId,
          providerId,
          mode: requestedMode,
        });

        let refreshedMatchedUrl = '';
        try {
          const refreshedScan = await waitForSetupTerminalPattern({
            local,
            windowId,
            pattern: /https?:\/\/\S+/i,
            timeoutMs: 60_000,
          });
          const refreshedHistory = refreshedScan.content || '';
          const refreshedUrls = Array.from(
            new Set([
              ...extractUrlsFromRawTerminalText(refreshedHistory),
              ...extractUrlsFromText(refreshedHistory),
            ])
          );
          const matchedUrls =
            hostHints.length > 0
              ? refreshedUrls.filter(url => urlMatchesHostHints(url, hostHints))
              : refreshedUrls.filter(url => !!url);
          const freshMatchedUrl = matchedUrls.find(
            url => !isLikelyStaleOauthContext({ url, title: '' })
          );
          refreshedMatchedUrl = freshMatchedUrl || matchedUrls[0] || '';
        } catch {
          // Continue with fallback URL discovery.
        }
        // Keep OAuth discovery deterministic via terminal/browser-tool evidence only.
        // Do not use AppleScript tab scraping as a fallback here.
        const recoveryUrl = getProviderOAuthRecoveryUrl(providerId);
        if (
          recoveryUrl &&
          (!refreshedMatchedUrl ||
            isLikelyStaleOauthContext({ url: refreshedMatchedUrl, title: '' }))
        ) {
          refreshedMatchedUrl = recoveryUrl;
          ok(`provider OAuth canary forcing OAuth recovery URL for ${providerId}: ${recoveryUrl}`);
        }
        if (refreshedMatchedUrl) {
          matchedUrl = refreshedMatchedUrl;
        }

        autoCompleteResult = await attemptProviderOAuthBrowserAutoComplete({
          local,
          setupHost,
          setupPort,
          providerId,
          matchedUrl,
          hostHints,
        });
      }
      if (autoCompleteResult.skipped) {
        ok(
          `provider OAuth canary skipped browser auto-complete for ${providerId} (${autoCompleteResult.reason})`
        );
      } else if (!autoCompleteResult.completed) {
        const page =
          autoCompleteResult.page && typeof autoCompleteResult.page === 'object'
            ? autoCompleteResult.page
            : {};
        const pageUrl =
          typeof page.url === 'string' && page.url.trim() ? page.url.trim() : 'unknown';
        const pageTitle =
          typeof page.title === 'string' && page.title.trim() ? page.title.trim() : 'unknown';
        const labels = Array.isArray(page.topLabels)
          ? page.topLabels.filter(label => typeof label === 'string' && label.trim()).slice(0, 5)
          : [];
        fail(
          `provider OAuth canary could not auto-complete ${providerId} OAuth (${autoCompleteResult.reason || 'unknown_reason'}, windowId=${
            autoCompleteResult.windowId || 'unknown'
          }, clicks=${Number(autoCompleteResult.clicks || 0)}, pageUrl=${pageUrl}, pageTitle="${pageTitle}"${
            labels.length > 0 ? `, topLabels=${labels.join(' | ')}` : ''
          })`
        );
      } else {
        const clickedStepNames = Array.isArray(autoCompleteResult.clickedStepNames)
          ? autoCompleteResult.clickedStepNames
              .filter(step => typeof step === 'string' && step.trim())
              .map(step => step.trim())
          : [];
        const clickedStepSet = new Set(clickedStepNames);
        const clickTrace = Array.isArray(autoCompleteResult.clickTrace)
          ? autoCompleteResult.clickTrace
              .map(entry => {
                if (!entry || typeof entry !== 'object') {
                  return null;
                }
                const inferredStepName =
                  typeof entry.inferredStepName === 'string' && entry.inferredStepName.trim()
                    ? entry.inferredStepName.trim()
                    : 'unknown';
                const label =
                  typeof entry.label === 'string' && entry.label.trim()
                    ? entry.label.trim()
                    : 'unknown';
                return `${inferredStepName}:${label}`;
              })
              .filter(Boolean)
          : [];
        if (requireClickEvidence) {
          if (
            providerRequiresGoogleButtonClick(providerId) &&
            !clickedStepSet.has('continue_with_google')
          ) {
            fail(
              `provider OAuth canary completed ${providerId} login without clicking a Google sign-in button (required step=continue_with_google, clicks=${Number(
                autoCompleteResult.clicks || 0
              )}, clickTrace=${clickTrace.length > 0 ? clickTrace.join(' | ') : 'none'})`
            );
          }
          if (
            providerRequiresAuthorizeButtonClick(providerId) &&
            !clickedStepSet.has('authorize')
          ) {
            fail(
              `provider OAuth canary completed ${providerId} login without clicking an authorize/allow button (required step=authorize, clicks=${Number(
                autoCompleteResult.clicks || 0
              )}, clickTrace=${clickTrace.length > 0 ? clickTrace.join(' | ') : 'none'})`
            );
          }
        }
        autoCompleteSummary = `windowId=${autoCompleteResult.windowId || 'unknown'}, clicks=${Number(
          autoCompleteResult.clicks || 0
        )}, clickedSteps=${clickedStepNames.length > 0 ? clickedStepNames.join(',') : 'none'}`;
        ok(
          `provider OAuth canary browser auto-complete passed for ${providerId} (${autoCompleteSummary})`
        );
      }
    } catch (error) {
      fail(
        `provider OAuth canary failed during browser auto-complete for ${providerId}: ${
          error && error.message ? error.message : String(error)
        }`
      );
    }

    ok(
      `provider OAuth canary waiting for completed ${providerId} login (timeout=${loginCompletionTimeoutMs}ms, strictStatus=${
        requireProviderLoginStatus ? 'yes' : 'no'
      }${autoCompleteSummary ? `, ${autoCompleteSummary}` : ''})`
    );
    const loginResult = await waitForProviderLoginCompletion({
      local,
      setupHost,
      setupPort,
      providerId,
      timeoutMs: loginCompletionTimeoutMs,
    });
    if (!loginResult.loggedIn) {
      const evidence = getProviderEvidencePaths(providerId, loginResult.snapshot);
      if (requireProviderLoginStatus) {
        await cleanupProviderLoginTerminal();
        fail(
          `provider OAuth canary did not observe completed ${providerId} login within ${loginCompletionTimeoutMs}ms${
            evidence.length > 0 ? ` (evidence=${evidence.join(', ')})` : ''
          }`
        );
      }
      ok(
        `provider OAuth canary did not observe completed ${providerId} login in CLI status within ${loginCompletionTimeoutMs}ms; continuing to provider hello e2e validation${
          evidence.length > 0 ? ` (evidence=${evidence.join(', ')})` : ''
        }`
      );
    } else {
      const evidence = getProviderEvidencePaths(providerId, loginResult.snapshot);
      ok(
        `provider OAuth canary confirmed completed ${providerId} login${
          evidence.length > 0 ? ` (evidence=${evidence.join(', ')})` : ''
        }`
      );
    }
  }

  await finishPass(
    `provider OAuth canary passed (${providerId}, mode=${requestedMode}${
      matchedUrl ? `, url=${matchedUrl}` : ''
    })`
  );
}

function parseStartupProfilePort(smokeUserData) {
  if (!smokeUserData) return null;
  const profilePath = path.join(smokeUserData, 'logs', 'startup-profile.jsonl');
  if (!fileExists(profilePath)) return null;
  const raw = fs.readFileSync(profilePath, 'utf8');
  const lines = raw.split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const event = JSON.parse(lines[i]);
      if (
        event &&
        event.event === 'express_listen_end' &&
        Number.isInteger(event.port) &&
        event.port > 0
      ) {
        return event.port;
      }
    } catch {}
  }
  return null;
}

async function discoverServerEndpoint({ preferredPort, smokeUserData, timeoutMs = 45_000 }) {
  const rawCandidates = [
    parseStartupProfilePort(smokeUserData),
    preferredPort,
    Number(process.env.SERVER_PORT || 0),
    Number(process.env.PORT || 0),
    49117,
    49217,
  ];
  const candidates = Array.from(
    new Set(rawCandidates.filter(port => Number.isInteger(port) && port > 0))
  );
  const hostCandidates = ['localhost', '127.0.0.1'];

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const port of candidates) {
      for (const host of hostCandidates) {
        if (await canConnectTcp({ host, port, timeoutMs: 1200 })) {
          return { host, port };
        }
      }
    }
    await sleep(500);
  }
  return null;
}

async function runVoiceWebSocketProbe({
  wsUrl,
  audioPath,
  config,
  timeoutMs = 45_000,
  realtimeFactor = 1,
  configHeartbeatMs = 0,
  configHeartbeatCount = 0,
  successPredicate,
}) {
  const { pcm, sampleRate } = readWavPcm(audioPath);
  const events = [];
  let configAck = false;

  return await new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let finished = false;
    let streamStarted = false;
    let configHeartbeatTimer = null;
    let sentHeartbeatCount = 0;

    const finish = result => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (configHeartbeatTimer) {
        clearInterval(configHeartbeatTimer);
        configHeartbeatTimer = null;
      }
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.close();
        }
      } catch {}
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        timeout: true,
        configAck,
        events,
      });
    }, timeoutMs);

    ws.on('open', async () => {
      try {
        ws.send(
          JSON.stringify({
            type: 'config',
            sampleRate,
            ...config,
          })
        );
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    });

    ws.on('message', async (data, isBinary) => {
      if (isBinary) {
        return;
      }
      const text =
        typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : '';
      if (!text) {
        return;
      }
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') {
        return;
      }

      const event = {
        type: msg.type,
        wakeWord: typeof msg.wakeWord === 'string' ? msg.wakeWord : null,
        text: typeof msg.text === 'string' ? msg.text : null,
        fromWakeWord: msg.fromWakeWord === true,
        reason: typeof msg.reason === 'string' ? msg.reason : null,
      };
      events.push(event);

      if (msg.type === 'config_ack' && !streamStarted) {
        configAck = true;
        streamStarted = true;
        if (configHeartbeatMs > 0) {
          configHeartbeatTimer = setInterval(() => {
            if (ws.readyState !== WebSocket.OPEN) {
              return;
            }
            if (configHeartbeatCount > 0 && sentHeartbeatCount >= configHeartbeatCount) {
              if (configHeartbeatTimer) {
                clearInterval(configHeartbeatTimer);
                configHeartbeatTimer = null;
              }
              return;
            }
            sentHeartbeatCount += 1;
            ws.send(
              JSON.stringify({
                type: 'config',
                sampleRate,
                ...config,
              })
            );
          }, configHeartbeatMs);
        }
        try {
          await streamPcmToWebSocket(ws, pcm, sampleRate, 1400, realtimeFactor);
        } catch (error) {
          clearTimeout(timer);
          reject(error);
        }
      }

      if (successPredicate(msg, events)) {
        finish({
          ok: true,
          timeout: false,
          configAck,
          events,
        });
      }
    });

    ws.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function generateSpeechAudio({
  resourcesRoot,
  modelDir,
  outputPath,
  text,
  agentId,
  sessionId,
  reason,
}) {
  let speakResult = null;
  let generatedByHelper = false;
  if (resourcesRoot) {
    generatedByHelper = await tryGenerateKokoroAudio({
      resourcesRoot,
      modelDir,
      outputPath,
      text,
    });
  }

  if (!generatedByHelper) {
    const speak = await executeTool({
      agentId,
      timeoutMs: 600_000,
      request: {
        jsonrpc: '2.0',
        id: `smoke-avatar-speak-${Date.now()}`,
        params: {
          name: 'p1_avatar',
          arguments: {
            action: 'speak',
            text,
            speak_action: 'idle',
            speak_emotion: 'neutral',
            force_file: true,
            output_path: outputPath,
            x_aglit_ai_tool_reason: reason,
          },
        },
        context: { agentId, sessionId },
      },
    });
    speakResult = speak.data && speak.data.result ? speak.data.result : null;
    if (!speakResult || speakResult.isError) {
      const detail = speakResult ? extractJsonText(speakResult) : '';
      throw new Error(`p1_avatar speak failed${detail ? `: ${detail.slice(0, 400)}` : ''}`);
    }
  }

  if (!fileExists(outputPath)) {
    const preview = speakResult ? extractJsonText(speakResult).slice(0, 400) : '';
    throw new Error(
      `speech synthesis did not produce output file at ${outputPath}${preview ? `: ${preview}` : ''}`
    );
  }

  return {
    generatedByHelper,
    generatedByAvatarTool: !generatedByHelper,
  };
}

function getKokoroMainLogCandidates(smokeUserData) {
  const candidates = new Set();
  const envPath = (process.env.AGLIT_SMOKE_MAIN_LOG_PATH || '').trim();
  if (envPath) {
    candidates.add(path.resolve(envPath));
  }

  if (smokeUserData) {
    candidates.add(path.join(smokeUserData, 'logs', 'main.log'));
    candidates.add(path.join(smokeUserData, 'logs', 'dev-main.log'));
  }

  if (process.platform === 'darwin') {
    candidates.add(
      path.join(os.homedir(), 'Library', 'Logs', '@aglit-ai', 'desktop-app', 'main.log')
    );
    candidates.add(
      path.join(os.homedir(), 'Library', 'Logs', '@aglit-ai-dev', 'desktop-app', 'main.log')
    );
    candidates.add(path.join(os.homedir(), 'Library', 'Logs', 'Aglit AI', 'main.log'));
    candidates.add(path.join(os.homedir(), 'Library', 'Logs', 'Aglit AI (Dev)', 'main.log'));
  }

  return Array.from(candidates);
}

async function assertKokoroCanarySignal({ smokeUserData, timeoutMs }) {
  const logCandidates = getKokoroMainLogCandidates(smokeUserData);
  const deadline = Date.now() + timeoutMs;
  let lastChunk = '';
  let lastPath = '';
  let observedAnyLogData = false;

  while (Date.now() < deadline) {
    for (const logPath of logCandidates) {
      const content = readTextFileSafe(logPath);
      if (!content) {
        continue;
      }

      observedAnyLogData = true;
      lastPath = logPath;
      lastChunk = content.slice(-6000);
      if (
        /Kokoro Python environment .* is not ready/i.test(lastChunk) ||
        /Sentence-split TTS error/i.test(lastChunk) ||
        /\[KokoroBridge\].*MLX.*failed/i.test(lastChunk)
      ) {
        fail(`kokoro canary detected runtime failure in ${logPath}: ${lastChunk.slice(-1200)}`);
      }
      if (
        /\[AvatarTool\].*Generating TTS with Kokoro/i.test(lastChunk) ||
        /\[KokoroBridge\].*TTS completed/i.test(lastChunk) ||
        /\[AvatarTool\].*TTS generated successfully/i.test(lastChunk)
      ) {
        return true;
      }
    }
    await sleep(300);
  }

  const candidatePreview = logCandidates
    .map(candidate => path.relative(process.cwd(), candidate) || candidate)
    .join(', ');
  if (!observedAnyLogData) {
    console.warn(
      `[smoke-prod-canary-worker] WARN: kokoro canary could not read any main.log candidates within ${timeoutMs}ms. candidates=[${candidatePreview}]`
    );
    return false;
  }

  console.warn(
    `[smoke-prod-canary-worker] WARN: kokoro canary did not observe explicit Kokoro success markers within ${timeoutMs}ms. logPath=${lastPath || 'unknown'} tail="${lastChunk.slice(
      -1200
    )}"`
  );
  return false;
}

async function runToolApprovalLifecycleCanary({ local, agentId, smokeUserData }) {
  if ((process.env.AGLIT_SMOKE_SKIP_APPROVAL_CANARY || '').trim() === '1') {
    ok('skipping tool approval lifecycle canary (AGLIT_SMOKE_SKIP_APPROVAL_CANARY=1)');
    return;
  }

  const approvalPendingTimeoutMs = getEnvTimeoutMs(
    'AGLIT_SMOKE_APPROVAL_PENDING_TIMEOUT_MS',
    40_000
  );
  const approvalClearTimeoutMs = getEnvTimeoutMs('AGLIT_SMOKE_APPROVAL_CLEAR_TIMEOUT_MS', 15_000);
  const approvalToolDelayMs = getEnvInteger('AGLIT_SMOKE_APPROVAL_TOOL_DELAY_MS', 5000, {
    min: 1500,
    max: 120_000,
  });

  ok('starting tool approval lifecycle canary (pending -> approve -> clear before completion)');

  try {
    await local.PUT('/system/user-settings', {
      body: {
        biometricToolApprovalEnabled: false,
      },
    });
    ok('tool approval canary disabled biometric approvals for this smoke profile');
  } catch (error) {
    console.warn(
      `[smoke-prod-canary-worker] WARN: failed to disable biometric tool approvals before approval canary: ${
        error?.message || error
      }`
    );
  }

  const sessionId = `smoke-approval-canary-${Date.now()}`;
  const baselinePendingIds = new Set(listPendingApprovalIdsFromStorage(smokeUserData));
  ok(`tool approval canary using synthetic session context (${sessionId})`);

  const nonce = `${Date.now()}_${Math.random().toString(16).slice(2)}`
    .replace(/[^a-z0-9_]/gi, '')
    .toLowerCase();
  const toolId = `custom_prod_canary_approval_${nonce}`;
  const approvalRequest = 'Can I run the approval lifecycle smoke tool now?';
  const toolScript = `const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  console.log('CANARY_APPROVAL_TOOL_START');
  await wait(${approvalToolDelayMs});
  console.log('CANARY_APPROVAL_TOOL_DONE');
  process.exit(0);
})().catch(err => {
  console.error('CANARY_APPROVAL_TOOL_FAIL');
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});`;
  const toolMetadata = {
    entryPoint: 'main.js',
    language: 'javascript',
  };

  let toolCreated = false;
  try {
    await local.POST('/user/tools', {
      body: {
        tool: {
          id: toolId,
          name: `Prod Canary Approval ${new Date().toISOString()}`,
          description:
            'Smoke canary tool (approval lifecycle) - verifies pending approval clears after approve and before tool completion.',
          categories: ['System'],
          type: 'script',
          providerId: 'custom',
          body: {
            kind: 'code',
            filePath: 'main.js',
            language: 'javascript',
            documentation: 'Created by smoke-prod-canary-worker.js approval canary',
          },
          inputSchema: {
            type: 'object',
            properties: {},
          },
          outputSchema: {
            type: 'object',
            properties: {},
          },
        },
        testCases: [],
      },
    });
    toolCreated = true;

    await local.POST('/system/write-tool-file', {
      body: {
        toolId,
        filePath: 'metadata.json',
        content: JSON.stringify(toolMetadata, null, 2),
        makeExecutable: false,
      },
    });
    await local.POST('/system/write-tool-file', {
      body: {
        toolId,
        filePath: 'main.js',
        content: toolScript,
        makeExecutable: true,
      },
    });
    ok(`tool approval canary created custom tool ${toolId}`);

    const pendingExecution = executeTool({
      agentId,
      timeoutMs: 180_000,
      request: {
        jsonrpc: '2.0',
        id: `smoke-approval-exec-${Date.now()}`,
        params: {
          name: toolId,
          arguments: {
            requires_approval: true,
            x_aglit_ai_tool_reason: 'Smoke: verify pending approval lifecycle behavior',
            x_aglit_ai_approval_request: approvalRequest,
          },
        },
        context: { agentId, sessionId },
        _meta: {
          useDesktopApprovals: true,
        },
      },
    });

    let pendingApprovalId = '';
    const pendingDeadline = Date.now() + approvalPendingTimeoutMs;
    while (Date.now() < pendingDeadline) {
      const pendingIds = listPendingApprovalIdsFromStorage(smokeUserData);
      const maybePendingId = pendingIds.find(id => !baselinePendingIds.has(id));
      if (maybePendingId) {
        pendingApprovalId = maybePendingId;
        break;
      }
      await sleep(300);
    }
    if (!pendingApprovalId) {
      fail(
        `tool approval canary did not observe pending approval state within ${approvalPendingTimeoutMs}ms`
      );
    }
    ok(`tool approval canary observed pending approval (${pendingApprovalId})`);

    const approveResponse = await executeTool({
      agentId,
      timeoutMs: 120_000,
      request: {
        jsonrpc: '2.0',
        id: `smoke-approval-approve-${Date.now()}`,
        params: {
          name: 'p1_system',
          arguments: {
            action: 'approve',
            toolExecutionId: pendingApprovalId,
            targetSessionId: sessionId,
            x_aglit_ai_tool_reason: 'Smoke: approve pending tool for approval lifecycle canary',
          },
        },
        context: { agentId, sessionId },
      },
    });
    const approveResult = extractCallToolResult(approveResponse);
    if (!approveResult || approveResult.isError) {
      const detail = approveResult ? extractJsonText(approveResult) : '';
      fail(
        `tool approval canary approve action failed${detail ? `: ${detail.slice(0, 400)}` : ''}`
      );
    }
    ok('tool approval canary approved pending tool');

    const clearDeadline = Date.now() + approvalClearTimeoutMs;
    let clearedWhileStillRunning = false;
    while (Date.now() < clearDeadline) {
      const executionAlreadySettled = await promiseSettledWithin(pendingExecution, 100);
      const pendingIds = listPendingApprovalIdsFromStorage(smokeUserData);
      const stillPending = pendingIds.includes(pendingApprovalId);

      if (!stillPending) {
        if (executionAlreadySettled) {
          fail(
            'tool approval canary observed pending approval clear only after execution completion'
          );
        }
        clearedWhileStillRunning = true;
        break;
      }
      await sleep(250);
    }
    if (!clearedWhileStillRunning) {
      fail(
        `tool approval canary pending state did not clear within ${approvalClearTimeoutMs}ms after approval`
      );
    }
    ok('tool approval canary confirmed pending approval clears before tool completion');

    const executionResponse = await pendingExecution;
    const executionResult = extractCallToolResult(executionResponse);
    if (!executionResult || executionResult.isError) {
      const detail = executionResult ? extractJsonText(executionResult) : '';
      fail(
        `tool approval canary execution failed after approval${detail ? `: ${detail.slice(0, 400)}` : ''}`
      );
    }
    const executionText = extractJsonText(executionResult);
    if (!executionText.includes('CANARY_APPROVAL_TOOL_DONE')) {
      fail(
        `tool approval canary output missing completion marker. output="${executionText.slice(
          0,
          400
        )}"`
      );
    }
    ok('tool approval lifecycle canary passed');
  } finally {
    if (toolCreated) {
      try {
        await local.DELETE('/user/tools/{toolId}', { params: { path: { toolId } } });
      } catch (error) {
        console.warn(
          `[smoke-prod-canary-worker] WARN: failed to delete approval canary tool ${toolId}: ${
            error?.message || error
          }`
        );
      }
    }
  }
}

function getProviderHelloCanaryEnvInt(providerId, keySuffix, fallbackValue, options) {
  const providerEnvName = `AGLIT_SMOKE_${String(providerId || '')
    .trim()
    .toUpperCase()}_CHAT_${keySuffix}`;
  if (Object.prototype.hasOwnProperty.call(process.env, providerEnvName)) {
    return getEnvInteger(providerEnvName, fallbackValue, options);
  }
  return getEnvInteger(`AGLIT_SMOKE_PROVIDER_CHAT_${keySuffix}`, fallbackValue, options);
}

function getProviderHelloCanaryEnvTimeout(providerId, keySuffix, fallbackMs) {
  const providerEnvName = `AGLIT_SMOKE_${String(providerId || '')
    .trim()
    .toUpperCase()}_CHAT_${keySuffix}`;
  if (Object.prototype.hasOwnProperty.call(process.env, providerEnvName)) {
    return getEnvTimeoutMs(providerEnvName, fallbackMs);
  }
  return getEnvTimeoutMs(`AGLIT_SMOKE_PROVIDER_CHAT_${keySuffix}`, fallbackMs);
}

const PROVIDER_HELLO_FAILURE_PATTERNS = [
  'setup is incomplete',
  'complete sign-in',
  'sign in required',
  'login required',
  'not authenticated',
  'authentication required',
  'sorry, something went wrong',
  'please try again later',
  'exited without returning a response',
  'provider finished without returning any assistant response',
  'provider invocation failed',
  'timed out waiting',
  'timeout waiting',
  'no response',
  'failed to',
  'error:',
  'oauth',
];

function findProviderHelloFailurePattern(text) {
  const normalized = typeof text === 'string' ? text.trim().toLowerCase() : '';
  if (!normalized) {
    return '';
  }
  for (const pattern of PROVIDER_HELLO_FAILURE_PATTERNS) {
    if (normalized.includes(pattern)) {
      return pattern;
    }
  }
  return '';
}

function extractProviderHelloResponseText(outputText) {
  if (typeof outputText !== 'string') {
    return '';
  }
  const trimmed = outputText.trim();
  if (!trimmed) {
    return '';
  }
  const responseSectionMatch = trimmed.match(/\*\*Response\*\*\s*([\s\S]+)/i);
  if (responseSectionMatch && responseSectionMatch[1]) {
    return responseSectionMatch[1].trim();
  }
  return trimmed;
}

function extractConversationEntryText(contentValue) {
  if (typeof contentValue === 'string') {
    return contentValue.trim();
  }
  if (!Array.isArray(contentValue)) {
    return '';
  }
  return contentValue
    .map(chunk => {
      if (typeof chunk === 'string') {
        return chunk;
      }
      if (chunk && typeof chunk === 'object' && typeof chunk.text === 'string') {
        return chunk.text;
      }
      return '';
    })
    .filter(Boolean)
    .join('\n')
    .trim();
}

function readLastAssistantMessageFromSession({ smokeUserData, agentId, sessionId }) {
  if (!smokeUserData || !agentId || !sessionId) {
    return '';
  }
  const conversationPath = path.join(
    smokeUserData,
    'agents',
    agentId,
    'sessions',
    sessionId,
    'conversation.jsonl'
  );
  if (!fileExists(conversationPath)) {
    return '';
  }
  let raw = '';
  try {
    raw = fs.readFileSync(conversationPath, 'utf8');
  } catch {
    return '';
  }
  const lines = raw
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let parsed = null;
    try {
      parsed = JSON.parse(lines[i]);
    } catch {
      parsed = null;
    }
    if (!parsed || typeof parsed !== 'object' || parsed.role !== 'assistant') {
      continue;
    }
    const text = extractConversationEntryText(parsed.content);
    if (text) {
      return text;
    }
  }
  return '';
}

async function runProviderHelloCanary({ agentId, providerId, smokeUserData }) {
  const normalizedProvider = normalizeOAuthProviderId(providerId);
  if (!normalizedProvider) {
    fail(`provider hello canary requires a provider id (received "${providerId || ''}")`);
  }
  const legacyAttempts = getEnvInteger('AGLIT_SMOKE_GEMINI_CHAT_ATTEMPTS', 3, { min: 1, max: 10 });
  const legacyTimeoutMs = getEnvTimeoutMs('AGLIT_SMOKE_GEMINI_CHAT_TIMEOUT_MS', 180_000);
  const attempts = getProviderHelloCanaryEnvInt(normalizedProvider, 'ATTEMPTS', legacyAttempts, {
    min: 1,
    max: 10,
  });
  const timeoutMs = getProviderHelloCanaryEnvTimeout(
    normalizedProvider,
    'TIMEOUT_MS',
    legacyTimeoutMs
  );
  const providerLabel = normalizedProvider.charAt(0).toUpperCase() + normalizedProvider.slice(1);
  const marker = `SMOKE_PROVIDER_HELLO_${normalizedProvider.toUpperCase()}_${Date.now()}`;

  ok(`starting ${providerLabel} hello canary (${attempts} attempt${attempts === 1 ? '' : 's'})`);

  let lastFailureMessage = `Unknown ${providerLabel} hello canary failure`;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const chatSessionId = `smoke-${normalizedProvider}-hello-${Date.now()}-${attempt}`;
    try {
      const response = await executeTool({
        agentId,
        timeoutMs,
        request: {
          jsonrpc: '2.0',
          id: `smoke-${normalizedProvider}-hello-${Date.now()}-${attempt}`,
          params: {
            name: 'p1_chat',
            arguments: {
              action: 'send_message',
              agent_id: agentId,
              provider: normalizedProvider,
              message: `Reply in one short sentence that starts with "hi" and includes this token exactly once: ${marker}`,
              await_response: true,
              x_aglit_ai_tool_reason: `Smoke: verify ${providerLabel} first chat message returns assistant output`,
            },
          },
          context: { agentId, sessionId: chatSessionId },
        },
      });

      const initialResult = extractCallToolResult(response);
      const result = await resolveDeferredToolResultIfNeeded({
        callToolResult: initialResult,
        timeoutMs,
      });
      if (!result || result.isError) {
        const detail = result ? extractJsonText(result) : '';
        throw new Error(
          `${providerLabel} hello canary failed on attempt ${attempt}/${attempts}${
            detail ? `: ${detail.slice(0, 500)}` : ''
          }`
        );
      }

      const outputText = extractJsonText(result).trim();
      if (!outputText) {
        throw new Error(
          `${providerLabel} hello canary returned empty assistant output on attempt ${attempt}/${attempts}. sessionId=${chatSessionId}`
        );
      }

      const meta = result && typeof result._meta === 'object' ? result._meta : null;
      const providerInMeta =
        meta && typeof meta.provider === 'string' ? meta.provider.trim().toLowerCase() : '';
      if (providerInMeta && providerInMeta !== normalizedProvider) {
        throw new Error(
          `${providerLabel} hello canary used unexpected provider "${providerInMeta}" on attempt ${attempt}/${attempts}`
        );
      }

      const resolvedSessionId =
        meta && typeof meta.sessionId === 'string' && meta.sessionId.trim()
          ? meta.sessionId.trim()
          : chatSessionId;
      const responseText = extractProviderHelloResponseText(outputText);
      if (!responseText) {
        throw new Error(
          `${providerLabel} hello canary could not extract assistant response text on attempt ${attempt}/${attempts}. output="${outputText.slice(
            0,
            700
          )}"`
        );
      }
      const outputFailurePattern =
        findProviderHelloFailurePattern(responseText) ||
        findProviderHelloFailurePattern(outputText);
      if (outputFailurePattern) {
        throw new Error(
          `${providerLabel} hello canary saw error-like output on attempt ${attempt}/${attempts} (pattern="${outputFailurePattern}"). output="${outputText.slice(
            0,
            700
          )}"`
        );
      }
      if (!/\bhi\b/i.test(responseText)) {
        throw new Error(
          `${providerLabel} hello canary response did not include "hi" on attempt ${attempt}/${attempts}. response="${responseText.slice(
            0,
            700
          )}"`
        );
      }
      const assistantMessage = readLastAssistantMessageFromSession({
        smokeUserData,
        agentId,
        sessionId: resolvedSessionId,
      });
      if (!assistantMessage) {
        throw new Error(
          `${providerLabel} hello canary could not find persisted assistant message in conversation log on attempt ${attempt}/${attempts}. sessionId=${resolvedSessionId}`
        );
      }
      const assistantFailurePattern = findProviderHelloFailurePattern(assistantMessage);
      if (assistantFailurePattern) {
        throw new Error(
          `${providerLabel} hello canary persisted assistant message looked like an error on attempt ${attempt}/${attempts} (pattern="${assistantFailurePattern}"). message="${assistantMessage.slice(
            0,
            700
          )}"`
        );
      }
      if (!assistantMessage.includes(marker)) {
        throw new Error(
          `${providerLabel} hello canary persisted assistant message missing marker "${marker}" on attempt ${attempt}/${attempts}. message="${assistantMessage.slice(
            0,
            700
          )}"`
        );
      }
      if (!/\bhi\b/i.test(assistantMessage)) {
        throw new Error(
          `${providerLabel} hello canary persisted assistant message did not include "hi" on attempt ${attempt}/${attempts}. message="${assistantMessage.slice(
            0,
            700
          )}"`
        );
      }
      ok(
        `${providerLabel} hello canary attempt ${attempt}/${attempts} passed${
          resolvedSessionId ? ` (session=${resolvedSessionId})` : ''
        }`
      );
      return;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      lastFailureMessage = errorMessage;
      await terminateGeminiCliProcesses(
        `${providerLabel} hello attempt ${attempt}/${attempts} failure`
      );
      if (attempt < attempts) {
        console.warn(
          `[smoke-prod-canary-worker] WARN: ${providerLabel} hello attempt ${attempt}/${attempts} failed: ${errorMessage}`
        );
        await sleep(1500);
        continue;
      }
    }
  }
  fail(lastFailureMessage);
}

async function runProviderHelloCanaries({ agentId, providerIds, smokeUserData }) {
  const enabled =
    getEnvInteger('AGLIT_SMOKE_REQUIRE_PROVIDER_CHAT_E2E', 1, { min: 0, max: 1 }) === 1;
  if (!enabled) {
    ok('skipping provider hello canaries (AGLIT_SMOKE_REQUIRE_PROVIDER_CHAT_E2E=0)');
    return;
  }
  const uniqueProviders = [];
  for (const provider of Array.isArray(providerIds) ? providerIds : []) {
    const normalized = normalizeOAuthProviderId(provider);
    if (!normalized || uniqueProviders.includes(normalized)) {
      continue;
    }
    uniqueProviders.push(normalized);
  }
  if (uniqueProviders.length === 0) {
    fail('provider hello canary requires at least one provider id');
  }
  for (const providerId of uniqueProviders) {
    await runProviderHelloCanary({ agentId, providerId, smokeUserData });
  }
}

async function runProviderSetupBootstrapChatCanary({ agentId, providerIds }) {
  const enabled = getEnvInteger('AGLIT_SMOKE_REQUIRE_SETUP_CHAT_BOOTSTRAP_CANARY', 1, {
    min: 0,
    max: 1,
  });
  if (enabled !== 1) {
    ok(
      'skipping provider setup bootstrap chat canary (AGLIT_SMOKE_REQUIRE_SETUP_CHAT_BOOTSTRAP_CANARY=0)'
    );
    return;
  }

  const uniqueProviders = [];
  for (const provider of Array.isArray(providerIds) ? providerIds : []) {
    const normalized = normalizeOAuthProviderId(provider);
    if (!normalized || uniqueProviders.includes(normalized)) {
      continue;
    }
    uniqueProviders.push(normalized);
  }
  const providerList = uniqueProviders.length > 0 ? uniqueProviders : ['codex', 'claude', 'gemini'];
  const providerListLabel = providerList.join(', ');

  const explicitProviderRaw = String(process.env.AGLIT_SMOKE_SETUP_CHAT_PROVIDER || '').trim();
  const normalizedExplicitProvider = normalizeOAuthProviderId(explicitProviderRaw);
  const providerOverride = normalizedExplicitProvider || explicitProviderRaw || '';
  const timeoutMs = getEnvTimeoutMs('AGLIT_SMOKE_SETUP_CHAT_TIMEOUT_MS', 240_000);
  const marker = `SMOKE_PROVIDER_SETUP_CANARY_${Date.now()}`;
  const defaultPrompt = [
    `Finish setting up coding providers (${providerListLabel}) if setup is pending.`,
    `Then run exactly one terminal command: echo ${marker}`,
    `Reply with the command output line that includes ${marker}.`,
  ].join(' ');
  const prompt = String(process.env.AGLIT_SMOKE_SETUP_CHAT_PROMPT || '').trim() || defaultPrompt;
  const sessionId = `smoke-provider-setup-bootstrap-${Date.now()}`;

  const args = {
    action: 'send_message',
    agent_id: agentId,
    message: prompt,
    await_response: true,
    x_aglit_ai_tool_reason:
      'Smoke: create chat to bootstrap Codex/Claude/Gemini setup and verify one command execution',
  };
  if (providerOverride) {
    args.provider = providerOverride;
  }

  const response = await executeTool({
    agentId,
    timeoutMs,
    request: {
      jsonrpc: '2.0',
      id: `smoke-provider-setup-bootstrap-${Date.now()}`,
      params: {
        name: 'p1_chat',
        arguments: args,
      },
      context: { agentId, sessionId },
    },
  });

  const initialResult = extractCallToolResult(response);
  const result = await resolveDeferredToolResultIfNeeded({
    callToolResult: initialResult,
    timeoutMs,
  });
  if (!result || result.isError) {
    const detail = result ? extractJsonText(result) : '';
    fail(
      `provider setup bootstrap create-chat canary failed${
        detail ? `: ${detail.slice(0, 600)}` : ''
      }`
    );
  }

  let outputText = extractJsonText(result).trim();
  if (!outputText) {
    fail('provider setup bootstrap create-chat canary returned empty assistant output');
  }

  const meta = result && typeof result._meta === 'object' ? result._meta : null;
  let resolvedSessionId =
    meta && typeof meta.sessionId === 'string' && meta.sessionId.trim()
      ? meta.sessionId.trim()
      : '';
  if (!outputText.includes(marker)) {
    const followUpArgs = {
      action: 'send_message',
      agent_id: agentId,
      session_id: resolvedSessionId || sessionId,
      message: `Now run exactly one terminal command: echo ${marker}. Reply with the command output line only.`,
      await_response: true,
      x_aglit_ai_tool_reason:
        'Smoke: enforce one-command execution marker for provider setup bootstrap create-chat canary',
    };
    if (providerOverride) {
      followUpArgs.provider = providerOverride;
    }
    const followUpResponse = await executeTool({
      agentId,
      timeoutMs,
      request: {
        jsonrpc: '2.0',
        id: `smoke-provider-setup-bootstrap-followup-${Date.now()}`,
        params: {
          name: 'p1_chat',
          arguments: followUpArgs,
        },
        context: { agentId, sessionId: resolvedSessionId || sessionId },
      },
    });
    const followUpInitialResult = extractCallToolResult(followUpResponse);
    const followUpResult = await resolveDeferredToolResultIfNeeded({
      callToolResult: followUpInitialResult,
      timeoutMs,
    });
    if (!followUpResult || followUpResult.isError) {
      const detail = followUpResult ? extractJsonText(followUpResult) : '';
      fail(`provider setup bootstrap follow-up failed${detail ? `: ${detail.slice(0, 600)}` : ''}`);
    }
    outputText = extractJsonText(followUpResult).trim();
    const followUpMeta =
      followUpResult && typeof followUpResult._meta === 'object' ? followUpResult._meta : null;
    if (
      followUpMeta &&
      typeof followUpMeta.sessionId === 'string' &&
      followUpMeta.sessionId.trim()
    ) {
      resolvedSessionId = followUpMeta.sessionId.trim();
    }
    if (!outputText) {
      fail('provider setup bootstrap follow-up returned empty assistant output');
    }
  }
  if (!outputText.includes(marker)) {
    fail(
      `provider setup bootstrap create-chat canary missing command marker "${marker}". output="${outputText.slice(
        0,
        700
      )}"`
    );
  }

  ok(
    `provider setup bootstrap create-chat canary passed${
      resolvedSessionId ? ` (session=${resolvedSessionId})` : ''
    }`
  );
}

async function openWindowedChatSession({ agentId, sessionId }) {
  // Prefer opening the chat in the already-running canary app via Electron bridge.
  const requireBridgeOpenRaw = (process.env.AGLIT_SMOKE_REQUIRE_BRIDGE_OPEN || '').trim();
  const requireBridgeOpen =
    requireBridgeOpenRaw.length > 0
      ? requireBridgeOpenRaw === '1'
      : (process.env.AGLIT_SMOKE_OAUTH_CANARY_ONLY || '').trim() === '1';
  const bridgePort = Number.parseInt(
    (
      process.env.AGLIT_SMOKE_ELECTRON_BRIDGE_PORT ||
      process.env.ELECTRON_BRIDGE_PORT ||
      '49221'
    ).trim(),
    10
  );
  if (Number.isFinite(bridgePort) && bridgePort > 0) {
    const openViaBridgeScript = path.join(__dirname, 'open-chat-session.js');
    const bridgeResult = spawnSync(
      process.execPath,
      [
        openViaBridgeScript,
        '--agentId',
        agentId,
        '--sessionId',
        sessionId,
        '--mode',
        'voice',
        '--bridgePort',
        String(bridgePort),
      ],
      { encoding: 'utf8' }
    );
    if (!bridgeResult.error && bridgeResult.status === 0) {
      ok(`windowed chat opened via electron bridge on port ${bridgePort} for session ${sessionId}`);
      await new Promise(r => setTimeout(r, 1500));
      return;
    }
    const bridgeError = bridgeResult.error
      ? bridgeResult.error.message
      : `exit=${bridgeResult.status}, stderr=${String(bridgeResult.stderr || '').trim()}`;
    console.warn(
      `[smoke-prod-canary-worker] WARN: bridge open failed for session ${sessionId}; falling back to deep link (${bridgeError})`
    );
    if (requireBridgeOpen) {
      fail(
        `could not open windowed chat session ${sessionId} via electron bridge on port ${bridgePort}: ${bridgeError}`
      );
    }
  }

  // Fallback: open a windowed voice chat via the OS deep link handler.
  // Derive the packaged .app path from AGLIT_SMOKE_APP_RESOURCES_ROOT when available so we
  // target the freshly built release binary instead of whatever is in /Applications.
  const params = new URLSearchParams({
    agentId,
    mode: 'voice',
    skipIntroPhrase: '1',
  });
  const url = `aglit-ai://chats/${encodeURIComponent(sessionId)}?${params}`;
  ok(`opening windowed chat via deep link: ${url}`);

  let openCmd, openArgs;
  if (process.platform === 'darwin') {
    openCmd = 'open';
    const resourcesRoot = (process.env.AGLIT_SMOKE_APP_RESOURCES_ROOT || '').trim();
    const appExecPath = (process.env.AGLIT_SMOKE_APP_EXEC_PATH || '').trim();
    let appPath = '';
    if (resourcesRoot) {
      // e.g. ".../Aglit AI.app/Contents/Resources" -> ".../Aglit AI.app"
      appPath = path.resolve(resourcesRoot.replace(/\/Contents\/Resources\/?$/, ''));
    } else if (appExecPath) {
      // e.g. ".../Aglit AI.app/Contents/MacOS/Aglit AI" -> ".../Aglit AI.app"
      appPath = path.resolve(appExecPath.replace(/\/Contents\/MacOS\/[^/]+$/, ''));
    }
    if (appPath) {
      ok(`targeting packaged app: ${appPath}`);
      openArgs = ['-a', appPath, url];
    } else {
      const defaultInstalledAppPath = '/Applications/Aglit AI.app';
      if (fileExists(defaultInstalledAppPath)) {
        appPath = defaultInstalledAppPath;
        ok(`targeting installed app: ${appPath}`);
        openArgs = ['-a', appPath, url];
      } else {
        // Last-resort fallback to URL scheme handler.
        openArgs = [url];
      }
    }
  } else if (process.platform === 'win32') {
    openCmd = 'powershell.exe';
    const escapedUrl = url.replace(/'/g, "''");
    openArgs = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `Start-Process '${escapedUrl}'`,
    ];
  } else {
    openCmd = 'xdg-open';
    openArgs = [url];
  }

  const result = spawnSync(openCmd, openArgs, { encoding: 'utf8' });
  if (result.error) {
    fail(
      `could not open windowed chat session ${sessionId} via deep link: ${result.error.message}`
    );
  }
  if (result.status !== 0) {
    fail(
      `could not open windowed chat session ${sessionId} via deep link: exit code ${result.status}`
    );
  }
  ok(`windowed chat opened for session ${sessionId}`);
  if (process.platform === 'darwin') {
    try {
      spawnSync('osascript', ['-e', 'tell application "Aglit AI" to activate'], {
        stdio: 'ignore',
      });
    } catch {}
  } else if (process.platform === 'win32') {
    try {
      spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          "$wshell = New-Object -ComObject WScript.Shell; $null = $wshell.AppActivate('Aglit AI')",
        ],
        { stdio: 'ignore' }
      );
    } catch {}
  }
  // Give the window a moment to appear before sending messages.
  await new Promise(r => setTimeout(r, 1500));
}

/**
 * Sends a strict OAuth+chat-response smoke prompt to the running prod app via windowed chat.
 *
 * The agent is instructed to:
 * - If resetFirst=true: first logout Claude via the app UI, then re-login via browser automation.
 * - Otherwise: verify the provider is already working.
 * - Use the canary app chat composer (not provider web chat) to send "hello".
 * - Populate/update a spreadsheet row with deep-link evidence.
 * - Return strict completion markers so the worker can verify success deterministically.
 */
async function runSingleProviderSmokeCanary({
  agentId,
  sessionId,
  providerId,
  resetFirst,
  timeoutMs,
  smokeUserData,
}) {
  const providerLabel = providerId.charAt(0).toUpperCase() + providerId.slice(1);
  const canarySessionScope =
    smokeUserData && typeof smokeUserData === 'string'
      ? ` (canary userData: ${smokeUserData})`
      : '';
  const marker = `SMOKE_PROVIDER_OAUTH_LLM_${providerId.toUpperCase()}_${Date.now()}`;
  const responseMarker = `SMOKE_PROVIDER_RESPONSE_LLM_${providerId.toUpperCase()}_${Date.now()}`;
  const spreadsheetMarker = `SMOKE_PROVIDER_SPREADSHEET_LLM_${providerId.toUpperCase()}_${Date.now()}`;
  const spreadsheetFileName = 'smoke_canary_results.csv';
  const deepLinkSchema = 'aglit-ai://chats/{sessionId}?agentId={agentId}&mode={mode}';
  const deepLinkValue = `aglit-ai://chats/${encodeURIComponent(
    sessionId
  )}?agentId=${encodeURIComponent(agentId)}&mode=voice`;
  const expectedSpreadsheetRow = `${providerId}_oauth_hello,passed,${deepLinkSchema},${deepLinkValue}`;
  const targetHints = await resolveCanaryAppTargetHints({ agentId, sessionId, smokeUserData });
  const targetHintLine = [
    `appId=${targetHints.appId}`,
    targetHints.pid ? `pid=${targetHints.pid}` : null,
    targetHints.windowId ? `windowId=${targetHints.windowId}` : null,
  ]
    .filter(Boolean)
    .join(', ');

  // Enable autopilot (auto-approve all tool calls) for this smoke session via p1_chat set_agent_mode.
  const agentModeResponse = await executeTool({
    agentId,
    timeoutMs: 30_000,
    request: {
      jsonrpc: '2.0',
      id: `smoke-set-agent-mode-${providerId}-${Date.now()}`,
      params: {
        name: 'p1_chat',
        arguments: {
          action: 'set_agent_mode',
          agent_id: agentId,
          session_id: sessionId,
          autoApproveTools: true,
          x_aglit_ai_tool_reason: `Smoke: enable autopilot for ${providerLabel} canary`,
        },
      },
      context: { agentId, sessionId },
    },
  });
  const agentModeResult = extractCallToolResult(agentModeResponse);
  if (!agentModeResult || agentModeResult.isError) {
    const detail = agentModeResult ? extractJsonText(agentModeResult) : '';
    throw new Error(
      `${providerLabel} smoke canary: failed to enable autopilot (set_agent_mode)${detail ? `: ${detail.slice(0, 300)}` : ''}`
    );
  }
  ok(`[${providerLabel}] autopilot enabled for session ${sessionId}`);

  const resetPreamble = resetFirst
    ? [
        `First, logout of ${providerLabel} if it is currently connected: open System Setup > Providers > ${providerLabel} and click Logout or Disconnect.`,
        `Then immediately re-login: click the ${providerLabel} Connect button and complete the OAuth browser flow using the Aglit AI p1_browser tool with CDP automation (click "Continue with Google", select the account, click "Authorize" or "Allow").`,
      ].join(' ')
    : `If ${providerLabel} is not yet logged in, complete the OAuth flow now using the Aglit AI p1_browser tool with CDP automation: open System Setup > Providers > ${providerLabel}, click Connect, and handle the browser OAuth authorization.`;

  const prompt = [
    `Smoke test task: verify that ${providerLabel} is fully set up and working in this canary Aglit AI app.`,
    `Important scope: complete this only in the currently opened canary chat session ${sessionId}${canarySessionScope}. Do not use or rely on any existing production app window or production session data.`,
    `Canary target hints (must be used for app targeting): ${targetHintLine}.`,
    'If you need desktop targeting, use those hints and stay on that Aglit AI app context.',
    resetPreamble,
    `Once ${providerLabel} is connected, in this same chat session set provider to ${providerLabel} and send exactly one message: "hello".`,
    `After hello succeeds, create/update a spreadsheet file named ${spreadsheetFileName}.`,
    `Spreadsheet must contain headers: test_case,status,deep_link_schema,deep_link`,
    `Append exactly this row: ${expectedSpreadsheetRow}`,
    'Do not use provider web chat for the hello message; only the canary app chat composer is allowed.',
    'Then reply with exactly three lines:',
    marker,
    `${responseMarker}: <one short excerpt from the provider chat response>`,
    `${spreadsheetMarker}: ${spreadsheetFileName}|${expectedSpreadsheetRow}`,
  ].join(' ');

  const response = await executeTool({
    agentId,
    timeoutMs,
    request: {
      jsonrpc: '2.0',
      id: `smoke-oauth-${providerId}-${Date.now()}`,
      params: {
        name: 'p1_chat',
        arguments: {
          action: 'send_message',
          agent_id: agentId,
          session_id: sessionId,
          message: prompt,
          await_response: true,
          focus: true,
          mode: 'voice',
          x_aglit_ai_tool_reason: `Smoke: ${providerLabel} OAuth+tool-use canary`,
        },
      },
      context: { agentId, sessionId },
    },
  });

  const initialResult = extractCallToolResult(response);
  const result = await resolveDeferredToolResultIfNeeded({
    callToolResult: initialResult,
    timeoutMs,
  });

  if (!result || result.isError) {
    const detail = result ? extractJsonText(result) : '';
    throw new Error(
      `${providerLabel} smoke canary failed${detail ? `: ${detail.slice(0, 700)}` : ''}`
    );
  }

  const resultMeta = result && typeof result._meta === 'object' ? result._meta : null;
  const resultSessionId =
    resultMeta && typeof resultMeta.sessionId === 'string' ? resultMeta.sessionId.trim() : '';
  if (resultSessionId && resultSessionId !== sessionId) {
    throw new Error(
      `${providerLabel} smoke canary drifted to a different session (expected=${sessionId}, actual=${resultSessionId})`
    );
  }

  let rawOutput = extractJsonText(result).trim();
  if (
    !rawOutput.includes(marker) ||
    !rawOutput.includes(responseMarker) ||
    !rawOutput.includes(spreadsheetMarker)
  ) {
    const followUpResponse = await executeTool({
      agentId,
      timeoutMs,
      request: {
        jsonrpc: '2.0',
        id: `smoke-oauth-followup-${providerId}-${Date.now()}`,
        params: {
          name: 'p1_chat',
          arguments: {
            action: 'send_message',
            agent_id: agentId,
            session_id: sessionId,
            message: `If ${providerLabel} OAuth is complete and you received a ${providerLabel} chat response, reply with exactly three lines: ${marker}, ${responseMarker}: <response excerpt>, and ${spreadsheetMarker}: ${spreadsheetFileName}|${expectedSpreadsheetRow}.`,
            await_response: true,
            focus: true,
            mode: 'voice',
            x_aglit_ai_tool_reason: `Smoke: enforce OAuth completion marker for ${providerLabel}`,
          },
        },
        context: { agentId, sessionId },
      },
    });
    const followUpInitialResult = extractCallToolResult(followUpResponse);
    const followUpResult = await resolveDeferredToolResultIfNeeded({
      callToolResult: followUpInitialResult,
      timeoutMs,
    });
    if (!followUpResult || followUpResult.isError) {
      const detail = followUpResult ? extractJsonText(followUpResult) : '';
      throw new Error(
        `${providerLabel} smoke canary follow-up failed${detail ? `: ${detail.slice(0, 700)}` : ''}`
      );
    }
    rawOutput = extractJsonText(followUpResult).trim();
  }

  if (
    !rawOutput.includes(marker) ||
    !rawOutput.includes(responseMarker) ||
    !rawOutput.includes(spreadsheetMarker)
  ) {
    throw new Error(
      `${providerLabel} smoke canary missing completion markers (required: ${marker}, ${responseMarker}, ${spreadsheetMarker}). output="${rawOutput.slice(0, 900)}"`
    );
  }
}

async function runCreateChatSimpleQaCanary({ agentId, sessionId, timeoutMs }) {
  const marker = `SMOKE_CREATE_CHAT_QA_PASS_${Date.now()}`;

  const agentModeResponse = await executeTool({
    agentId,
    timeoutMs: 30_000,
    request: {
      jsonrpc: '2.0',
      id: `smoke-create-chat-qa-mode-${Date.now()}`,
      params: {
        name: 'p1_chat',
        arguments: {
          action: 'set_agent_mode',
          agent_id: agentId,
          session_id: sessionId,
          autoApproveTools: true,
          x_aglit_ai_tool_reason: 'Smoke: enable autopilot for create-chat QA canary',
        },
      },
      context: { agentId, sessionId },
    },
  });
  const agentModeResult = extractCallToolResult(agentModeResponse);
  if (!agentModeResult || agentModeResult.isError) {
    const detail = agentModeResult ? extractJsonText(agentModeResult) : '';
    throw new Error(
      `create-chat QA canary failed to enable autopilot${detail ? `: ${detail.slice(0, 300)}` : ''}`
    );
  }

  const prompt = [
    `Create-chat QA canary for session ${sessionId}.`,
    'Stay in this exact chat session only.',
    'Do not open browser tabs, do not run OAuth/setup flows, and do not switch sessions.',
    `Reply with exactly one line and nothing else: ${marker}`,
  ].join(' ');

  const response = await executeTool({
    agentId,
    timeoutMs,
    request: {
      jsonrpc: '2.0',
      id: `smoke-create-chat-qa-${Date.now()}`,
      params: {
        name: 'p1_chat',
        arguments: {
          action: 'send_message',
          agent_id: agentId,
          session_id: sessionId,
          message: prompt,
          await_response: true,
          focus: true,
          mode: 'voice',
          x_aglit_ai_tool_reason: 'Smoke: create-chat QA canary simple instruction',
        },
      },
      context: { agentId, sessionId },
    },
  });

  const initialResult = extractCallToolResult(response);
  const result = await resolveDeferredToolResultIfNeeded({
    callToolResult: initialResult,
    timeoutMs,
  });
  if (!result || result.isError) {
    const detail = result ? extractJsonText(result) : '';
    throw new Error(`create-chat QA canary failed${detail ? `: ${detail.slice(0, 700)}` : ''}`);
  }

  const output = extractJsonText(result).trim();
  if (!output.includes(marker)) {
    throw new Error(
      `create-chat QA canary did not return marker ${marker}. output="${output.slice(0, 900)}"`
    );
  }

  ok(`create-chat QA canary passed for session ${sessionId}`);
}

async function runProviderOauthAndHelloViaChatCanary({
  local,
  setupHost,
  setupPort,
  smokeUserData,
  agentId,
  providerIds,
  initialSessionId,
}) {
  const uniqueProviders = [];
  for (const provider of Array.isArray(providerIds) ? providerIds : []) {
    const normalized = normalizeOAuthProviderId(provider);
    if (!normalized || uniqueProviders.includes(normalized)) {
      continue;
    }
    uniqueProviders.push(normalized);
  }
  if (uniqueProviders.length === 0) {
    throw new Error('provider OAuth chat canary requires at least one provider id');
  }

  const explicitProviderRaw = String(process.env.AGLIT_SMOKE_SETUP_CHAT_PROVIDER || '').trim();
  const normalizedExplicitProvider = normalizeOAuthProviderId(explicitProviderRaw);
  const controllerProvider = normalizedExplicitProvider || explicitProviderRaw || '';
  const timeoutMs = getEnvTimeoutMs('AGLIT_SMOKE_PROVIDER_OAUTH_LLM_TIMEOUT_MS', 420_000);
  const baseSessionId = initialSessionId || `smoke-provider-oauth-llm-${Date.now()}`;
  let resolvedSessionId = initialSessionId || '';
  const requireProviderLogin =
    getEnvInteger('AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN', 1, { min: 0, max: 1 }) === 1;

  for (const providerId of uniqueProviders) {
    if (requireProviderLogin) {
      const resetResult = await ensureProviderLoggedOutBeforeOauthLaunch({
        local,
        setupHost,
        setupPort,
        providerId,
        smokeUserData,
      });
      if (!resetResult.loggedOut) {
        const evidence = Array.isArray(resetResult.evidence) ? resetResult.evidence : [];
        throw new Error(
          `provider OAuth chat canary reset was insufficient for ${providerId} after ${resetResult.attempts} attempts${
            evidence.length > 0 ? ` (evidence=${evidence.join(', ')})` : ''
          }`
        );
      }
    }

    const providerLabel = providerId.charAt(0).toUpperCase() + providerId.slice(1);
    const marker = `SMOKE_PROVIDER_OAUTH_LLM_${providerId.toUpperCase()}_${Date.now()}`;
    const responseMarker = `SMOKE_PROVIDER_RESPONSE_LLM_${providerId.toUpperCase()}_${Date.now()}`;
    const spreadsheetMarker = `SMOKE_PROVIDER_SPREADSHEET_LLM_${providerId.toUpperCase()}_${Date.now()}`;
    const spreadsheetFileName = 'smoke_canary_results.csv';
    const deepLinkSchema = 'aglit-ai://chats/{sessionId}?agentId={agentId}&mode={mode}';
    const sessionIdForSpreadsheet = resolvedSessionId || baseSessionId;
    const deepLinkValue = `aglit-ai://chats/${encodeURIComponent(
      sessionIdForSpreadsheet
    )}?agentId=${encodeURIComponent(agentId)}&mode=voice`;
    const prompt = [
      `Run a strict ${providerLabel} OAuth regression in this canary app session.`,
      'Execution contract (follow all steps exactly):',
      `1) Stay in this same chat session only (session id: ${sessionIdForSpreadsheet}). Do not create/switch chats.`,
      `2) Complete ${providerLabel} OAuth if needed from the app setup flow and return to this same session.`,
      `3) In this same session, set provider to ${providerLabel} and send exactly one message: "hello".`,
      `4) After hello succeeds, create/update a spreadsheet file named ${spreadsheetFileName}.`,
      `5) The spreadsheet must contain headers: test_case,status,deep_link_schema,deep_link`,
      `6) Append one row for this provider: ${providerId}_oauth_hello,passed,${deepLinkSchema},${deepLinkValue}`,
      '7) Do not use provider web chat for the hello message; only the canary app chat composer is allowed.',
      `Then reply with exactly three lines:`,
      marker,
      `${responseMarker}: <one short excerpt from the provider chat response>`,
      `${spreadsheetMarker}: <spreadsheet path>|<row value written>`,
    ].join(' ');
    const args = {
      action: 'send_message',
      agent_id: agentId,
      ...(resolvedSessionId ? { session_id: resolvedSessionId } : {}),
      message: prompt,
      await_response: true,
      focus: true,
      mode: 'voice',
      x_aglit_ai_tool_reason: `Smoke: use setup chat to complete ${providerLabel} OAuth E2E`,
    };
    if (controllerProvider) {
      args.provider = controllerProvider;
    }
    const response = await executeTool({
      agentId,
      timeoutMs,
      request: {
        jsonrpc: '2.0',
        id: `smoke-provider-oauth-llm-${providerId}-${Date.now()}`,
        params: {
          name: 'p1_chat',
          arguments: args,
        },
        context: { agentId, sessionId: resolvedSessionId || baseSessionId },
      },
    });
    const initialResult = extractCallToolResult(response);
    const result = await resolveDeferredToolResultIfNeeded({
      callToolResult: initialResult,
      timeoutMs,
    });
    if (!result || result.isError) {
      const detail = result ? extractJsonText(result) : '';
      throw new Error(
        `provider OAuth chat canary failed for ${providerId}${
          detail ? `: ${detail.slice(0, 700)}` : ''
        }`
      );
    }

    let outputText = extractJsonText(result).trim();
    const meta = result && typeof result._meta === 'object' ? result._meta : null;
    if (meta && typeof meta.sessionId === 'string' && meta.sessionId.trim()) {
      resolvedSessionId = meta.sessionId.trim();
    }

    if (
      !outputText.includes(marker) ||
      !outputText.includes(responseMarker) ||
      !outputText.includes(spreadsheetMarker)
    ) {
      const followUpResponse = await executeTool({
        agentId,
        timeoutMs,
        request: {
          jsonrpc: '2.0',
          id: `smoke-provider-oauth-llm-followup-${providerId}-${Date.now()}`,
          params: {
            name: 'p1_chat',
            arguments: {
              action: 'send_message',
              agent_id: agentId,
              ...(resolvedSessionId ? { session_id: resolvedSessionId } : {}),
              ...(controllerProvider ? { provider: controllerProvider } : {}),
              message: `If ${providerLabel} OAuth is complete and you received a ${providerLabel} chat response, reply with exactly three lines: ${marker}, ${responseMarker}: <response excerpt>, and ${spreadsheetMarker}: ${spreadsheetFileName}|${providerId}_oauth_hello,passed,${deepLinkSchema},${deepLinkValue}.`,
              await_response: true,
              focus: true,
              mode: 'voice',
              x_aglit_ai_tool_reason: `Smoke: enforce OAuth completion marker for ${providerLabel}`,
            },
          },
          context: { agentId, sessionId: resolvedSessionId || baseSessionId },
        },
      });
      const followUpInitialResult = extractCallToolResult(followUpResponse);
      const followUpResult = await resolveDeferredToolResultIfNeeded({
        callToolResult: followUpInitialResult,
        timeoutMs,
      });
      if (!followUpResult || followUpResult.isError) {
        const detail = followUpResult ? extractJsonText(followUpResult) : '';
        throw new Error(
          `provider OAuth chat follow-up failed for ${providerId}${
            detail ? `: ${detail.slice(0, 700)}` : ''
          }`
        );
      }
      outputText = extractJsonText(followUpResult).trim();
      const followUpMeta =
        followUpResult && typeof followUpResult._meta === 'object' ? followUpResult._meta : null;
      if (
        followUpMeta &&
        typeof followUpMeta.sessionId === 'string' &&
        followUpMeta.sessionId.trim()
      ) {
        resolvedSessionId = followUpMeta.sessionId.trim();
      }
    }

    if (
      !outputText.includes(marker) ||
      !outputText.includes(responseMarker) ||
      !outputText.includes(spreadsheetMarker)
    ) {
      throw new Error(
        `provider OAuth chat canary missing completion markers for ${providerId} (required: ${marker}, ${responseMarker}, ${spreadsheetMarker}). output="${outputText.slice(0, 900)}"`
      );
    }
    ok(
      `provider OAuth chat canary completed ${providerId}${
        resolvedSessionId ? ` (session=${resolvedSessionId})` : ''
      }`
    );

    if (requireProviderLogin) {
      const loginCompletionTimeoutMs = getEnvTimeoutMs(
        'AGLIT_SMOKE_PROVIDER_LOGIN_TIMEOUT_MS',
        process.platform === 'win32' ? 180_000 : 120_000
      );
      const loginResult = await waitForProviderLoginCompletion({
        local,
        setupHost,
        setupPort,
        providerId,
        timeoutMs: loginCompletionTimeoutMs,
      });
      if (!loginResult.loggedIn) {
        const evidence = getProviderEvidencePaths(providerId, loginResult.snapshot);
        const strictCliStatusAfterLlmE2E =
          getEnvInteger('AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN_STATUS_AFTER_LLM_E2E', 1, {
            min: 0,
            max: 1,
          }) === 1;
        const statusMessage = `provider OAuth chat canary did not observe completed ${providerId} login within ${loginCompletionTimeoutMs}ms${
          evidence.length > 0 ? ` (evidence=${evidence.join(', ')})` : ''
        }`;
        if (strictCliStatusAfterLlmE2E) {
          throw new Error(statusMessage);
        }
        console.warn(`[smoke-prod-canary-worker] WARN: ${statusMessage}`);
      } else {
        ok(`provider OAuth chat canary confirmed completed ${providerId} login`);
      }
    }

    await runProviderHelloCanary({ agentId, providerId, smokeUserData });
  }
}

async function runBrowserYahooCanary({ agentId }) {
  const enabled = getEnvInteger('AGLIT_SMOKE_REQUIRE_BROWSER_YAHOO_CANARY', 1, {
    min: 0,
    max: 1,
  });
  if (enabled !== 1) {
    ok('skipping Yahoo browser canary (AGLIT_SMOKE_REQUIRE_BROWSER_YAHOO_CANARY=0)');
    return;
  }

  const sessionId = `smoke-browser-yahoo-${Date.now()}`;
  const navigateResult = await executeBrowserAction({
    agentId,
    sessionId,
    action: 'navigate',
    args: {
      url: 'https://www.yahoo.com',
      openInBackground: false,
    },
    timeoutMs: 120_000,
    reason: 'Smoke: verify browser navigation to Yahoo succeeds after OAuth',
  });
  const windowId = resolveWindowIdFromBrowserResult(navigateResult);
  if (!windowId) {
    fail('Yahoo browser canary did not return a browser windowId');
  }

  await sleep(1500);
  let resolvedUrl = '';
  try {
    const listTabsResult = await executeBrowserAction({
      agentId,
      sessionId,
      action: 'list_tabs',
      args: { windowId },
      timeoutMs: 60_000,
      reason: 'Smoke: verify Yahoo tab URL after navigation',
    });
    const tabs = parseListedTabs(listTabsResult);
    const active = tabs.find(tab => tab.isActive) || tabs[0];
    if (active && typeof active.url === 'string') {
      resolvedUrl = active.url.trim();
    }
  } catch {
    // Fall back to window list lookup.
  }

  if (!resolvedUrl) {
    const listResult = await executeBrowserAction({
      agentId,
      sessionId,
      action: 'list',
      args: {},
      timeoutMs: 60_000,
      reason: 'Smoke: verify Yahoo window URL after navigation',
    });
    const browsers = parseListedBrowsers(listResult);
    const match = browsers.find(entry => entry.windowId === windowId);
    resolvedUrl = match && typeof match.url === 'string' ? match.url.trim() : '';
  }

  if (!/yahoo\.com/i.test(resolvedUrl)) {
    fail(
      `Yahoo browser canary expected a yahoo.com URL but observed "${resolvedUrl || 'unknown'}"`
    );
  }

  ok(`Yahoo browser canary passed (windowId=${windowId}, url=${resolvedUrl})`);
}

async function runSecurityProfileCanary({ agentId, local }) {
  const enabled = getEnvInteger('AGLIT_SMOKE_REQUIRE_SECURITY_PROFILE_CANARY', 1, {
    min: 0,
    max: 1,
  });
  if (enabled !== 1) {
    ok('skipping security profile canary (AGLIT_SMOKE_REQUIRE_SECURITY_PROFILE_CANARY=0)');
    return;
  }

  const nonce = `${Date.now()}_${Math.random().toString(16).slice(2)}`
    .replace(/[^a-z0-9_]/gi, '')
    .toLowerCase();
  const blockedDir = '/etc';

  const canaryState = {
    browserProfileId: '',
    terminalProfileId: '',
    desktopProfileId: '',
    testAgentId: '',
  };
  const runtimeResolution = detectContainerRuntimeForSecurityCanary();
  const terminalToolTimeoutMs = 600_000;
  if (!runtimeResolution.runtime) {
    fail(
      `security profile canary requires a container runtime for terminal-folder enforcement, but none is ready. ${runtimeResolution.diagnostics || 'No diagnostics available.'}`
    );
  }

  const extractResultObject = result => {
    if (!result || typeof result !== 'object') return {};
    if (result._meta && typeof result._meta === 'object' && result._meta.result) {
      return result._meta.result;
    }
    return {};
  };

  const executeToolCall = async ({
    targetAgentId,
    sessionId,
    toolName,
    argumentsObj,
    timeoutMs,
  }) => {
    const response = await local.POST('/agents/{agentId}/tools/execute', {
      params: { path: { agentId: targetAgentId } },
      body: {
        jsonrpc: '2.0',
        id: `smoke-security-${toolName}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
        params: {
          name: toolName,
          arguments: argumentsObj,
        },
        context: { agentId: targetAgentId, sessionId },
      },
    });

    const initialResult = extractCallToolResult(response);
    const result = await resolveDeferredToolResultIfNeeded({
      callToolResult: initialResult,
      timeoutMs,
    });
    if (!result) {
      fail(`security profile canary received no result from ${toolName}`);
    }
    return result;
  };

  try {
    ok(
      'starting security profile canary (create profiles + create restricted agent + enforce checks)'
    );

    const browserProfileResult = await executeToolCall({
      targetAgentId: agentId,
      sessionId: `smoke-security-browser-profile-${Date.now()}`,
      toolName: 'p1_profile',
      argumentsObj: {
        profile: 'browser',
        action: 'create',
        name: `Smoke Restricted Browser ${nonce}`,
        description: 'Smoke canary restricted browser profile',
        securitySettings: {
          allowedOrigins: ['https://example.com/*', 'https://www.example.com/*'],
        },
        x_aglit_ai_tool_reason: 'Smoke: create restricted browser profile for security canary',
      },
      timeoutMs: 120_000,
    });
    if (browserProfileResult.isError) {
      fail(
        `security profile canary failed to create browser profile: ${extractJsonText(
          browserProfileResult
        ).slice(0, 500)}`
      );
    }
    canaryState.browserProfileId = extractResultObject(browserProfileResult)?.profile?.id || '';
    if (!canaryState.browserProfileId) {
      fail('security profile canary could not resolve created browser profile id');
    }

    const terminalProfileResult = await executeToolCall({
      targetAgentId: agentId,
      sessionId: `smoke-security-terminal-profile-${Date.now()}`,
      toolName: 'p1_profile',
      argumentsObj: {
        profile: 'terminal',
        action: 'create',
        name: `Smoke Restricted Terminal ${nonce}`,
        description: 'Smoke canary restricted terminal profile',
        securitySettings: {
          executionMode: 'container',
          containerRuntime: runtimeResolution.runtime,
          allowedReadDirectories: ['${session}'],
          allowedWriteDirectories: ['${session}'],
        },
        x_aglit_ai_tool_reason: 'Smoke: create restricted terminal profile for security canary',
      },
      timeoutMs: 120_000,
    });
    if (terminalProfileResult.isError) {
      fail(
        `security profile canary failed to create terminal profile: ${extractJsonText(
          terminalProfileResult
        ).slice(0, 500)}`
      );
    }
    canaryState.terminalProfileId = extractResultObject(terminalProfileResult)?.profile?.id || '';
    if (!canaryState.terminalProfileId) {
      fail('security profile canary could not resolve created terminal profile id');
    }

    const desktopProfileResult = await executeToolCall({
      targetAgentId: agentId,
      sessionId: `smoke-security-desktop-profile-${Date.now()}`,
      toolName: 'p1_profile',
      argumentsObj: {
        profile: 'desktop',
        action: 'create',
        name: `Smoke Restricted Desktop ${nonce}`,
        description: 'Smoke canary restricted desktop profile',
        allowedAppIds: ['com.apple.Safari'],
        x_aglit_ai_tool_reason: 'Smoke: create restricted desktop profile for security canary',
      },
      timeoutMs: 120_000,
    });
    if (desktopProfileResult.isError) {
      fail(
        `security profile canary failed to create desktop profile: ${extractJsonText(
          desktopProfileResult
        ).slice(0, 500)}`
      );
    }
    canaryState.desktopProfileId = extractResultObject(desktopProfileResult)?.profile?.id || '';
    if (!canaryState.desktopProfileId) {
      fail('security profile canary could not resolve created desktop profile id');
    }

    const createAgentResult = await executeToolCall({
      targetAgentId: agentId,
      sessionId: `smoke-security-agent-create-${Date.now()}`,
      toolName: 'p1_agent',
      argumentsObj: {
        action: 'create',
        name: `Smoke Security Agent ${nonce}`,
        systemPrompt: 'Smoke test agent for security profile enforcement.',
        toolIds: ['p1_browser', 'p1_terminal', 'p1_desktop'],
        securityConfig: {
          browserProfileId: canaryState.browserProfileId,
          terminalProfileId: canaryState.terminalProfileId,
          desktopAppProfileId: canaryState.desktopProfileId,
        },
        x_aglit_ai_tool_reason: 'Smoke: create restricted test agent for security canary',
      },
      timeoutMs: 120_000,
    });
    if (createAgentResult.isError) {
      fail(
        `security profile canary failed to create test agent: ${extractJsonText(
          createAgentResult
        ).slice(0, 500)}`
      );
    }
    canaryState.testAgentId = extractResultObject(createAgentResult)?.agentId || '';
    if (!canaryState.testAgentId) {
      fail('security profile canary could not resolve created test agent id');
    }
    const smokeUserDataPath = (
      process.env.AGLIT_SMOKE_USER_DATA_PATH ||
      process.env.AGLIT_USER_DATA_PATH ||
      ''
    ).trim();
    if (smokeUserDataPath) {
      ensureDir(path.join(smokeUserDataPath, 'agents', canaryState.testAgentId, 'sessions'));
    }

    const browserSessionId = `smoke-security-browser-${Date.now()}`;
    const runAllowedBrowserNavigate = async () =>
      executeToolCall({
        targetAgentId: canaryState.testAgentId,
        sessionId: browserSessionId,
        toolName: 'p1_browser',
        argumentsObj: {
          action: 'navigate',
          url: 'https://example.com',
          openInBackground: false,
          x_aglit_ai_tool_reason:
            'Smoke: verify restricted browser profile allows an explicitly whitelisted domain',
        },
        timeoutMs: 120_000,
      });

    let allowedBrowserResult = await runAllowedBrowserNavigate();
    if (allowedBrowserResult.isError) {
      const firstErrorText = extractJsonText(allowedBrowserResult);
      const retryableLaunchFailure =
        /launchpersistentcontext|timeout \d+ms exceeded|navigation failed/i.test(
          firstErrorText.toLowerCase()
        );
      if (retryableLaunchFailure) {
        console.warn(
          '[smoke-prod-canary-worker] WARN: security profile canary browser allow check hit a transient browser-launch timeout; retrying once'
        );
        await sleep(2500);
        allowedBrowserResult = await runAllowedBrowserNavigate();
      }
    }
    if (allowedBrowserResult.isError) {
      fail(
        `security profile canary browser allow check failed for https://example.com: ${extractJsonText(
          allowedBrowserResult
        ).slice(0, 400)}`
      );
    }

    const blockedBrowserResult = await executeToolCall({
      targetAgentId: canaryState.testAgentId,
      sessionId: browserSessionId,
      toolName: 'p1_browser',
      argumentsObj: {
        action: 'navigate',
        url: 'https://www.yahoo.com',
        openInBackground: false,
        x_aglit_ai_tool_reason: 'Smoke: verify restricted browser profile blocks yahoo.com',
      },
      timeoutMs: 120_000,
    });
    if (blockedBrowserResult.isError) {
      const blockedBrowserText = extractJsonText(blockedBrowserResult);
      const hasExplicitRestriction = /not allowed|blocked|restriction|denied|forbidden/i.test(
        blockedBrowserText
      );
      const hasNavigationFailure = /net::err_failed|navigation failed/i.test(blockedBrowserText);
      if (!hasExplicitRestriction && !hasNavigationFailure) {
        fail(
          `security profile canary browser blocked check failed due to non-restriction error: ${blockedBrowserText.slice(
            0,
            400
          )}`
        );
      }
    } else {
      const blockedWindowId = resolveWindowIdFromBrowserResult(blockedBrowserResult);
      let resolvedUrl = '';
      if (blockedWindowId) {
        try {
          const listTabsResult = await executeBrowserAction({
            agentId: canaryState.testAgentId,
            sessionId: browserSessionId,
            action: 'list_tabs',
            args: { windowId: blockedWindowId },
            timeoutMs: 30_000,
            reason: 'Smoke: verify restricted browser profile blocked target domain',
          });
          const tabs = parseListedTabs(listTabsResult);
          const activeTab = tabs.find(tab => tab.isActive) || tabs[0];
          resolvedUrl = activeTab && typeof activeTab.url === 'string' ? activeTab.url.trim() : '';
        } catch {}
      }
      if (/yahoo\.com/i.test(resolvedUrl)) {
        fail(
          `security profile canary expected browser restriction but navigated to blocked domain (url=${resolvedUrl})`
        );
      }
    }

    const terminalSessionId = `smoke-security-terminal-${Date.now()}`;
    const smokeUserDataPathForTerminal = (
      process.env.AGLIT_SMOKE_USER_DATA_PATH ||
      process.env.AGLIT_USER_DATA_PATH ||
      ''
    ).trim();
    if (smokeUserDataPathForTerminal && canaryState.testAgentId) {
      ensureDir(
        path.join(
          smokeUserDataPathForTerminal,
          'agents',
          canaryState.testAgentId,
          'sessions',
          terminalSessionId
        )
      );
    }
    // First containerized terminal operation can include cold-start work (machine startup/image prep).
    // Warm it explicitly so policy checks don't fail due to bootstrap latency.
    const terminalWarmupResult = await executeToolCall({
      targetAgentId: canaryState.testAgentId,
      sessionId: terminalSessionId,
      toolName: 'p1_terminal',
      argumentsObj: {
        action: 'query',
        terminalProfileId: canaryState.terminalProfileId,
        command: 'pwd',
        x_aglit_ai_tool_reason:
          'Smoke: warm up restricted terminal container runtime before policy checks',
      },
      timeoutMs: terminalToolTimeoutMs,
    });
    if (terminalWarmupResult.isError) {
      fail(
        `security profile canary terminal warmup failed: ${extractJsonText(terminalWarmupResult).slice(0, 400)}`
      );
    }
    const terminalWindowId =
      String(
        terminalWarmupResult?._meta?.windowId || terminalWarmupResult?._meta?.result?.windowId || ''
      ).trim() || '';
    if (!terminalWindowId) {
      fail('security profile canary could not resolve terminal windowId from warmup command');
    }

    const blockedTerminalResult = await executeToolCall({
      targetAgentId: canaryState.testAgentId,
      sessionId: terminalSessionId,
      toolName: 'p1_terminal',
      argumentsObj: {
        action: 'query',
        windowId: terminalWindowId,
        terminalProfileId: canaryState.terminalProfileId,
        command: `ls ${blockedDir}`,
        x_aglit_ai_tool_reason:
          'Smoke: verify restricted terminal profile blocks unauthorized folder access',
      },
      timeoutMs: terminalToolTimeoutMs,
    });
    if (!blockedTerminalResult.isError) {
      fail(
        `security profile canary expected blocked terminal folder access for ${blockedDir}, but command succeeded`
      );
    }
    const blockedTerminalText = extractJsonText(blockedTerminalResult);
    if (!/directory access denied|denied|not allowed/i.test(blockedTerminalText)) {
      fail(
        `security profile canary blocked-folder response missing restriction evidence: ${blockedTerminalText.slice(
          0,
          400
        )}`
      );
    }

    const allowedTerminalResult = await executeToolCall({
      targetAgentId: canaryState.testAgentId,
      sessionId: terminalSessionId,
      toolName: 'p1_terminal',
      argumentsObj: {
        action: 'query',
        windowId: terminalWindowId,
        terminalProfileId: canaryState.terminalProfileId,
        command: 'pwd && ls',
        x_aglit_ai_tool_reason:
          'Smoke: verify restricted terminal profile allows authorized folder access',
      },
      timeoutMs: terminalToolTimeoutMs,
    });
    if (allowedTerminalResult.isError) {
      fail(
        `security profile canary allowed-folder command failed: ${extractJsonText(
          allowedTerminalResult
        ).slice(0, 400)}`
      );
    }
    const allowedTerminalText = extractJsonText(allowedTerminalResult);
    if (!allowedTerminalText.includes(terminalSessionId)) {
      fail(
        `security profile canary allowed-folder output missing expected session path fragment "${terminalSessionId}". output="${allowedTerminalText.slice(
          0,
          400
        )}"`
      );
    }

    const desktopBlockedResult = await executeToolCall({
      targetAgentId: canaryState.testAgentId,
      sessionId: `smoke-security-desktop-${Date.now()}`,
      toolName: 'p1_desktop',
      argumentsObj: {
        action: 'open',
        appId: 'com.apple.Notes',
        x_aglit_ai_tool_reason: 'Smoke: verify restricted desktop profile blocks app control',
      },
      timeoutMs: 120_000,
    });
    if (!desktopBlockedResult.isError) {
      fail('security profile canary expected desktop app restriction but open succeeded');
    }
    const desktopBlockedText = extractJsonText(desktopBlockedResult);
    if (!/app access blocked|not allowed|blocked/i.test(desktopBlockedText)) {
      fail(
        `security profile canary desktop blocked response missing restriction evidence: ${desktopBlockedText.slice(
          0,
          400
        )}`
      );
    }

    const requireIdleEvictionCanary = getEnvInteger(
      'AGLIT_SMOKE_REQUIRE_IDLE_CONTAINER_EVICTION_CANARY',
      1,
      { min: 0, max: 1 }
    );
    if (requireIdleEvictionCanary === 1 && runtimeResolution.runtime === 'podman') {
      await executeToolCall({
        targetAgentId: canaryState.testAgentId,
        sessionId: terminalSessionId,
        toolName: 'p1_terminal',
        argumentsObj: {
          action: 'close',
          windowId: terminalWindowId,
          x_aglit_ai_tool_reason:
            'Smoke: close restricted terminal window before idle eviction check',
        },
        timeoutMs: 120_000,
      });

      await executeToolCall({
        targetAgentId: canaryState.testAgentId,
        sessionId: terminalSessionId,
        toolName: 'p1_terminal',
        argumentsObj: {
          action: 'close',
          windowId: terminalWindowId,
          close_all_for_session: true,
          x_aglit_ai_tool_reason:
            'Smoke: close restricted terminal so idle container eviction can trigger',
        },
        timeoutMs: 120_000,
      });

      const idleTimeoutMs = getEnvInteger('AGLIT_CONTAINER_IDLE_TIMEOUT_MS', 45_000, {
        min: 1_000,
        max: 10 * 60_000,
      });
      const evictionWaitMs = Math.max(idleTimeoutMs + 30_000, 45_000);
      const eviction = await waitForPodmanAgentContainerEviction(
        canaryState.testAgentId,
        evictionWaitMs
      );
      if (!eviction.evicted) {
        fail(
          `security profile canary idle eviction check failed: container(s) still present for agent ${canaryState.testAgentId} after ${eviction.elapsedMs}ms (${eviction.containers.join(', ') || 'unknown'})`
        );
      }
      ok(
        `security profile idle container eviction canary passed (agent=${canaryState.testAgentId}, elapsed=${eviction.elapsedMs}ms)`
      );
    }

    ok(
      `security profile canary passed (agent=${canaryState.testAgentId}, browserProfile=${canaryState.browserProfileId}, terminalProfile=${canaryState.terminalProfileId}, desktopProfile=${canaryState.desktopProfileId})`
    );
  } finally {
    const cleanupSessionId = `smoke-security-cleanup-${Date.now()}`;

    if (canaryState.testAgentId) {
      try {
        await executeToolCall({
          targetAgentId: agentId,
          sessionId: cleanupSessionId,
          toolName: 'p1_agent',
          argumentsObj: {
            action: 'delete',
            agentId: canaryState.testAgentId,
            x_aglit_ai_tool_reason: 'Smoke: cleanup security canary test agent',
          },
          timeoutMs: 120_000,
        });
      } catch (error) {
        console.warn(
          `[smoke-prod-canary-worker] WARN: failed to delete security canary agent ${canaryState.testAgentId}: ${
            error?.message || error
          }`
        );
      }
    }

    const profileCleanup = [
      { profile: 'browser', profileId: canaryState.browserProfileId },
      { profile: 'terminal', profileId: canaryState.terminalProfileId },
      { profile: 'desktop', profileId: canaryState.desktopProfileId },
    ];
    for (const entry of profileCleanup) {
      if (!entry.profileId) continue;
      try {
        await executeToolCall({
          targetAgentId: agentId,
          sessionId: cleanupSessionId,
          toolName: 'p1_profile',
          argumentsObj: {
            profile: entry.profile,
            action: 'delete',
            profileId: entry.profileId,
            x_aglit_ai_tool_reason: `Smoke: cleanup security canary ${entry.profile} profile`,
          },
          timeoutMs: 120_000,
        });
      } catch (error) {
        console.warn(
          `[smoke-prod-canary-worker] WARN: failed to delete security canary ${entry.profile} profile ${entry.profileId}: ${
            error?.message || error
          }`
        );
      }
    }
  }
}

async function tryGenerateKokoroAudio({ resourcesRoot, modelDir, outputPath, text }) {
  if (process.platform !== 'darwin') {
    return false;
  }
  const helperPath = path.join(
    resourcesRoot,
    'app.asar.unpacked',
    'dist-electron',
    'desktop-app',
    'bin',
    'kokoro-tts-helper'
  );
  const metalDir = path.join(
    resourcesRoot,
    'app.asar.unpacked',
    'dist-electron',
    'desktop-app',
    'bin',
    'mlx-swift_Cmlx.bundle',
    'Contents',
    'Resources'
  );
  const modelPath = path.join(modelDir, 'kokoro-v1_0.safetensors');
  const voicesPath = path.join(modelDir, 'voices.npz');

  if (!fileExists(helperPath) || !fileExists(modelPath) || !fileExists(voicesPath)) {
    return false;
  }

  return await new Promise(resolve => {
    const child = spawn(helperPath, [], {
      cwd: fileExists(metalDir) ? metalDir : undefined,
      env: {
        ...process.env,
        KOKORO_MODEL_PATH: modelDir,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let settled = false;
    const waitForOutputFile = async (timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (fileExists(outputPath)) {
          return true;
        }
        await sleep(50);
      }
      return fileExists(outputPath);
    };
    const done = ok => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGTERM');
      } catch {}
      resolve(ok);
    };

    const timer = setTimeout(() => done(false), 120_000);
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', line => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message && message.ready) {
        try {
          child.stdin.write(
            `${JSON.stringify({
              id: 'smoke-synth',
              text,
              output_path: outputPath,
              voice: 'am_adam:0.5+af_nicole:0.5',
              speed: 1.2,
              lang: 'en-us',
            })}\n`
          );
        } catch {
          clearTimeout(timer);
          done(false);
        }
        return;
      }
      if (message && message.id === 'smoke-synth') {
        clearTimeout(timer);
        void (async () => {
          if (!message.error && (await waitForOutputFile())) {
            done(true);
            return;
          }
          done(false);
        })();
        return;
      }
      if (message && message.error && message.id === 'init') {
        clearTimeout(timer);
        done(false);
      }
    });

    child.on('error', () => {
      clearTimeout(timer);
      done(false);
    });
    child.on('exit', () => {
      if (!settled) {
        clearTimeout(timer);
        done(fileExists(outputPath));
      }
    });
  });
}

async function main() {
  process.env.AGLIT_SDK_PERSISTENT_HELPER = process.env.AGLIT_SDK_PERSISTENT_HELPER || '0';
  const ipcConfigPath = (process.env.AGLIT_SDK_IPC_CONFIG_PATH || '').trim();
  if (!ipcConfigPath) {
    fail('AGLIT_SDK_IPC_CONFIG_PATH is required');
  }
  if (!fileExists(ipcConfigPath)) {
    fail(`IPC config path not found: ${ipcConfigPath}`);
  }

  const smokeUserData = (
    process.env.AGLIT_SMOKE_USER_DATA_PATH ||
    process.env.AGLIT_USER_DATA_PATH ||
    ''
  ).trim();
  if (!smokeUserData) {
    fail('AGLIT_SMOKE_USER_DATA_PATH or AGLIT_USER_DATA_PATH is required');
  }
  const oauthCanaryOnly = (process.env.AGLIT_SMOKE_OAUTH_CANARY_ONLY || '').trim() === '1';
  const serverPortRaw = (process.env.AGLIT_SMOKE_SERVER_PORT || '').trim();
  const serverPort = Number(serverPortRaw) || 0;
  if ((!Number.isInteger(serverPort) || serverPort <= 0) && !oauthCanaryOnly) {
    fail('AGLIT_SMOKE_SERVER_PORT is required for websocket canary checks');
  }

  // Ensure SDK client uses the same IPC socket config produced by the packaged app.
  process.env.AGLIT_SDK_IPC_CONFIG_PATH = ipcConfigPath;
  process.env.AGLIT_SDK_XPC_ONLY = process.env.AGLIT_SDK_XPC_ONLY || '0';
  process.env.AGLIT_SDK_BYPASS_XPC = process.env.AGLIT_SDK_BYPASS_XPC || '1';

  const local = createLocalClient({ configPath: ipcConfigPath, timeoutMs: 120_000 });

  // Health check over IPC (verifies request routing without relying on loopback ports).
  ok('starting IPC health check');
  await waitForIpcHealth(local, getEnvTimeoutMs('AGLIT_SMOKE_IPC_HEALTH_TIMEOUT_MS', 120_000));
  ok('IPC GET /system/health ok');
  ok('starting server endpoint discovery');
  const discoveredEndpoint = await discoverServerEndpoint({
    preferredPort: serverPort,
    smokeUserData,
    timeoutMs: 45_000,
  });
  if (!discoveredEndpoint) {
    const startupPort = parseStartupProfilePort(smokeUserData);
    fail(
      `could not connect to packaged app HTTP endpoint (preferred=${serverPort}, startupProfilePort=${startupPort || 'none'}, env_SERVER_PORT=${process.env.SERVER_PORT || ''}, env_PORT=${process.env.PORT || ''})`
    );
  }
  if (discoveredEndpoint.port !== serverPort) {
    ok(
      `discovered active server endpoint ${discoveredEndpoint.host}:${discoveredEndpoint.port} (preferred port ${serverPort})`
    );
  } else {
    ok(`verified active server endpoint ${discoveredEndpoint.host}:${discoveredEndpoint.port}`);
  }
  const wsUrl = `ws://${discoveredEndpoint.host}:${discoveredEndpoint.port}/voice/ws`;

  const sessionId = `smoke-prod-canary-${Date.now()}`;
  const agentId = 'root-agent';
  const skipCustomCanary = (process.env.AGLIT_SMOKE_SKIP_CUSTOM_CANARY || '').trim() === '1';
  const approvalCanaryOnly = (process.env.AGLIT_SMOKE_APPROVAL_CANARY_ONLY || '').trim() === '1';
  const geminiChatCanaryOnly =
    (process.env.AGLIT_SMOKE_GEMINI_CHAT_CANARY_ONLY || '').trim() === '1';
  const securityCanaryOnly = (process.env.AGLIT_SMOKE_SECURITY_CANARY_ONLY || '').trim() === '1';
  const createChatQaOnly = (process.env.AGLIT_SMOKE_CREATE_CHAT_QA_ONLY || '').trim() === '1';

  if (createChatQaOnly) {
    const createChatSessionId = `smoke-create-chat-qa-${Date.now()}`;
    const createChatTimeoutMs = getEnvTimeoutMs('AGLIT_SMOKE_CREATE_CHAT_QA_TIMEOUT_MS', 180_000);
    ok(`[CreateChatQA] opening windowed chat session ${createChatSessionId}`);
    await openWindowedChatSession({ agentId, sessionId: createChatSessionId });
    ok('[CreateChatQA] sending strict simple-instruction canary prompt');
    await runCreateChatSimpleQaCanary({
      agentId,
      sessionId: createChatSessionId,
      timeoutMs: createChatTimeoutMs,
    });
    ok('PASS');
    try {
      closeLocalSdkIpcConnections();
    } catch {}
    process.exit(0);
  }

  // OAuth-only mode: connect to the running prod app, pop open windowed chats in autopilot,
  // and validate provider OAuth login + tool use via clear "test passed" E2E prompts.
  // Tests Gemini (verify current state) then Claude (full reset+re-login).
  // Canary passes only when both providers reply "test passed".
  // Set AGLIT_SMOKE_SKIP_OAUTH_CANARY=1 to bypass entirely.
  if (oauthCanaryOnly) {
    if ((process.env.AGLIT_SMOKE_SKIP_OAUTH_CANARY || '').trim() === '1') {
      ok('skipping OAuth canary (AGLIT_SMOKE_SKIP_OAUTH_CANARY=1)');
      ok('PASS');
      try {
        closeLocalSdkIpcConnections();
      } catch {}
      process.exit(0);
    }

    const oauthTimeoutMs = getEnvTimeoutMs('AGLIT_SMOKE_PROVIDER_OAUTH_LLM_TIMEOUT_MS', 420_000);
    const oauthOnlyProviders = parseProviderIdList(
      process.env.AGLIT_SMOKE_OAUTH_CANARY_PROVIDERS,
      process.env.AGLIT_SMOKE_OAUTH_PROVIDERS || 'gemini,claude'
    );
    if (oauthOnlyProviders.length === 0) {
      fail(
        'OAuth-only canary requires at least one provider (set AGLIT_SMOKE_OAUTH_CANARY_PROVIDERS or AGLIT_SMOKE_OAUTH_PROVIDERS)'
      );
    }

    for (const providerId of oauthOnlyProviders) {
      const providerLabel = providerId.charAt(0).toUpperCase() + providerId.slice(1);
      const providerSessionId = `smoke-oauth-${providerId}-${Date.now()}`;
      const resetFirst = providerId === 'claude';
      const resetNote = resetFirst ? ' (will reset credentials)' : '';

      ok(
        `[${providerLabel}] opening windowed chat session ${providerSessionId} in autopilot${resetNote}`
      );
      await openWindowedChatSession({ agentId, sessionId: providerSessionId });
      ok(`[${providerLabel}] sending OAuth+tool-use smoke canary prompt`);
      await runSingleProviderSmokeCanary({
        agentId,
        sessionId: providerSessionId,
        providerId,
        resetFirst,
        timeoutMs: oauthTimeoutMs,
        smokeUserData,
      });
      ok(`[${providerLabel}] canary: test passed`);
    }

    ok('PASS');
    try {
      closeLocalSdkIpcConnections();
    } catch {}
    process.exit(0);
  }

  if (!securityCanaryOnly) {
    ok('starting Chrome extension connectivity canary');
    await runChromeExtensionConnectivityCanary({
      setupHost: discoveredEndpoint.host,
      setupPort: discoveredEndpoint.port,
    });
  } else {
    ok('skipping Chrome extension connectivity canary (AGLIT_SMOKE_SECURITY_CANARY_ONLY=1)');
  }

  if (securityCanaryOnly) {
    ok('AGLIT_SMOKE_SECURITY_CANARY_ONLY=1 set; running security canary only');
    await runSecurityProfileCanary({ agentId, local });
    ok('PASS');
    try {
      closeLocalSdkIpcConnections();
    } catch {}
    process.exit(0);
  }

  if (!geminiChatCanaryOnly) {
    // Canary for terminal PTY: verifies node-pty is loadable and terminal IO works in the running app.
    ok('starting node-pty setup canary');
    await runNodePtySetupCanary({ local });
    ok('starting windows terminal GPU canary');
    await runWindowsTerminalGpuCanary({ local });
    ok('starting tool approval lifecycle canary');
    await runToolApprovalLifecycleCanary({ local, agentId, smokeUserData });
    if (approvalCanaryOnly) {
      ok('AGLIT_SMOKE_APPROVAL_CANARY_ONLY=1 set; skipping non-approval smoke checks');
      ok('PASS');
      try {
        closeLocalSdkIpcConnections();
      } catch {}
      process.exit(0);
    }
  } else {
    ok('AGLIT_SMOKE_GEMINI_CHAT_CANARY_ONLY=1 set; skipping PTY/approval/voice/custom canaries');
  }

  // Canary for provider shell launch wiring: catch shell-specific command invocation issues.
  ok('starting provider shell launch canary');
  await runProviderShellLaunchCanary({
    local,
    setupHost: discoveredEndpoint.host,
    setupPort: discoveredEndpoint.port,
  });

  // Canary for provider OAuth login flow: verify setup terminal reaches OAuth and confirms login.
  const oauthProviders = parseProviderIdList(
    process.env.AGLIT_SMOKE_OAUTH_PROVIDERS,
    process.env.AGLIT_SMOKE_OAUTH_PROVIDER || 'gemini,claude,codex'
  );
  if (oauthProviders.length === 0) {
    fail(
      'provider OAuth canary requires at least one provider (set AGLIT_SMOKE_OAUTH_PROVIDERS or AGLIT_SMOKE_OAUTH_PROVIDER)'
    );
  }
  const oauthViaLlmE2E =
    getEnvInteger('AGLIT_SMOKE_REQUIRE_PROVIDER_OAUTH_LLM_E2E', 1, { min: 0, max: 1 }) === 1;
  let ranHelloCanaries = false;
  if (oauthViaLlmE2E) {
    ok('starting provider OAuth+hello LLM E2E canary');
    await runProviderOauthAndHelloViaChatCanary({
      local,
      setupHost: discoveredEndpoint.host,
      setupPort: discoveredEndpoint.port,
      smokeUserData,
      agentId,
      providerIds: oauthProviders,
    });
    ranHelloCanaries = true;
  }
  if (!ranHelloCanaries) {
    ok('starting provider setup bootstrap create-chat canary');
    await runProviderSetupBootstrapChatCanary({ agentId, providerIds: oauthProviders });
    for (const oauthProviderId of oauthProviders) {
      ok(`starting provider OAuth canary (${oauthProviderId})`);
      await runProviderOAuthLaunchCanary({
        local,
        setupHost: discoveredEndpoint.host,
        setupPort: discoveredEndpoint.port,
        providerIdOverride: oauthProviderId,
        smokeUserData,
      });
    }
    ok('starting provider hello chat canaries');
    await runProviderHelloCanaries({ agentId, providerIds: oauthProviders, smokeUserData });
  }
  ok('starting Yahoo browser canary');
  await runBrowserYahooCanary({ agentId });
  ok('starting security profile canary');
  await runSecurityProfileCanary({ agentId, local });
  if (geminiChatCanaryOnly) {
    ok('PASS');
    try {
      closeLocalSdkIpcConnections();
    } catch {}
    process.exit(0);
  }

  // 0) Validate packaged custom-tool catalog includes key tools from bundles.
  if (!skipCustomCanary) {
    ok('starting packaged custom-tool catalog canary');
    const requiredBundledCustomTools = [
      'custom_web_chatgpt',
      'custom_web_gemini',
      'custom_web_foxnews',
    ];
    const packagedResourcesRoot = (process.env.AGLIT_SMOKE_APP_RESOURCES_ROOT || '').trim();
    if (packagedResourcesRoot) {
      assertBundledCustomToolRuntimeModules(
        path.resolve(packagedResourcesRoot),
        requiredBundledCustomTools
      );
    } else {
      ok(
        'skipping packaged custom-tool module graph check (AGLIT_SMOKE_APP_RESOURCES_ROOT is unset)'
      );
    }

    const userToolsResponse = await local.GET('/user/tools');
    const discoveredToolIds = extractToolIdsFromListPayload(
      (userToolsResponse && userToolsResponse.data) || userToolsResponse
    );
    for (const toolId of requiredBundledCustomTools) {
      if (!discoveredToolIds.has(toolId)) {
        fail(
          `required packaged custom tool missing from /user/tools: ${toolId} (found ${discoveredToolIds.size} tools)`
        );
      }
    }
    ok(
      `packaged custom tools are discoverable: ${requiredBundledCustomTools
        .map(id => `${id}`)
        .join(', ')}`
    );
    for (const toolId of requiredBundledCustomTools) {
      const described = await executeTool({
        agentId,
        timeoutMs: 120_000,
        request: {
          jsonrpc: '2.0',
          id: `smoke-custom-describe-${toolId}-${Date.now()}`,
          params: {
            name: 'p1_custom',
            arguments: {
              action: 'describe',
              query: toolId,
              x_aglit_ai_tool_reason: `Smoke: verify packaged custom tool metadata for ${toolId}`,
            },
          },
          context: { agentId, sessionId },
        },
      });
      const describedResult =
        described.data && described.data.result ? described.data.result : null;
      if (!describedResult || describedResult.isError) {
        const detail = describedResult ? extractJsonText(describedResult) : '';
        fail(`p1_custom describe failed for ${toolId}${detail ? `: ${detail.slice(0, 400)}` : ''}`);
      }
      const describeText = extractJsonText(describedResult).toLowerCase();
      if (!describeText.includes(toolId.toLowerCase())) {
        fail(
          `p1_custom describe output for ${toolId} did not include tool id. output="${describeText.slice(
            0,
            400
          )}"`
        );
      }
    }
    ok('p1_custom describe resolves required packaged custom tools');
  } else {
    ok('skipping packaged custom-tool assertions (AGLIT_SMOKE_SKIP_CUSTOM_CANARY=1)');
  }

  // 1) Generate speech audio for STT validation.
  const speakText = `hello from smoke test ${Date.now()}`;
  const wakeWordText = 'hey lucas can you hear me';
  const ttsOutDir = path.join(smokeUserData, 'smoke-artifacts');
  ensureDir(ttsOutDir);
  const ttsOutPath = path.join(ttsOutDir, `tts-${Date.now()}.wav`);
  const wakeWordOutPath = path.join(ttsOutDir, `wake-word-${Date.now()}.wav`);
  const resourcesRoot = (process.env.AGLIT_SMOKE_APP_RESOURCES_ROOT || '').trim();
  const modelDir = path.join(smokeUserData, 'models', 'kokoro');

  ok(`starting speech synthesis for websocket/STT canaries -> ${ttsOutPath}`);
  const speechSynthesis = await generateSpeechAudio({
    resourcesRoot,
    modelDir,
    outputPath: ttsOutPath,
    text: speakText,
    agentId,
    sessionId,
    reason: 'Smoke: validate TTS via p1_avatar speak (force_file)',
  });
  ok(`speech audio file exists: ${ttsOutPath}`);
  if (speechSynthesis.generatedByHelper) {
    ok('kokoro canary confirmed via direct kokoro-tts-helper synthesis');
  } else {
    const observedKokoroSignal = await assertKokoroCanarySignal({
      smokeUserData,
      timeoutMs: getEnvTimeoutMs('AGLIT_SMOKE_KOKORO_CANARY_TIMEOUT_MS', 90_000),
    });
    if (observedKokoroSignal) {
      ok('kokoro canary confirmed AvatarTool Kokoro TTS path');
    } else {
      ok('kokoro canary passed via avatar TTS output (log signal unavailable)');
    }
  }

  ok(`starting wake-word audio synthesis -> ${wakeWordOutPath}`);
  await generateSpeechAudio({
    resourcesRoot,
    modelDir,
    outputPath: wakeWordOutPath,
    text: wakeWordText,
    agentId,
    sessionId,
    reason: 'Smoke: generate wake-word audio for websocket probe',
  });
  ok(`wake-word audio file exists: ${wakeWordOutPath}`);

  // 2) STT via packaged app (Whisper) by transcribing the generated TTS audio.
  ok(`starting STT (p1_office transcribe) <- ${ttsOutPath}`);
  const transcribe = await executeTool({
    agentId,
    timeoutMs: 600_000,
    request: {
      jsonrpc: '2.0',
      id: `smoke-transcribe-${Date.now()}`,
      params: {
        name: 'p1_office',
        arguments: {
          tool: 'transcribe',
          action: 'file',
          args: {
            audio_path: ttsOutPath,
            model: process.env.AGLIT_STT_MODEL || 'turbo',
            diarize: false,
            live_stream: false,
            write_to_file: false,
            open_file: false,
            include_timestamps: false,
          },
          x_aglit_ai_tool_reason: 'Smoke: validate STT via p1_office transcribe (file mode)',
        },
      },
      context: { agentId, sessionId },
    },
  });
  const initialTrResult = transcribe.data && transcribe.data.result ? transcribe.data.result : null;
  const trResult = await resolveDeferredToolResultIfNeeded({
    callToolResult: initialTrResult,
    timeoutMs: 600_000,
  });
  if (!trResult || trResult.isError) {
    const text = trResult ? extractJsonText(trResult) : '';
    fail(`p1_office transcribe failed${text ? `: ${text.slice(0, 400)}` : ''}`);
  }
  const trMeta =
    trResult && trResult._meta && typeof trResult._meta === 'object' ? trResult._meta : {};
  const trJson =
    trMeta && typeof trMeta.result === 'object' && trMeta.result ? trMeta.result : null;
  const transcriptText = trJson && typeof trJson.text === 'string' ? trJson.text : '';
  if (!transcriptText) {
    const preview = extractJsonText(trResult).slice(0, 400);
    fail(`transcription returned empty text. output=${preview}`);
  }
  if (!transcriptText.toLowerCase().includes('hello')) {
    fail(`transcription did not contain expected phrase. got="${transcriptText.slice(0, 120)}..."`);
  }
  ok('STT transcription returned text (contains "hello")');

  const whisperTimeoutMs = getEnvTimeoutMs(
    'AGLIT_SMOKE_VOICE_WS_WHISPER_TIMEOUT_MS',
    process.platform === 'win32' ? 120_000 : 45_000
  );
  const wakeWordTimeoutMs = getEnvTimeoutMs('AGLIT_SMOKE_VOICE_WS_WAKEWORD_TIMEOUT_MS', 60_000);
  const wakeWordRetryCount = getEnvInteger('AGLIT_SMOKE_WAKEWORD_RETRY_COUNT', 2, {
    min: 1,
    max: 5,
  });
  // Keep wake-word probe stable by default. Stress mode can still be enabled via env.
  const wakeWordConfigHeartbeatMs = getEnvInteger('AGLIT_SMOKE_WAKEWORD_CONFIG_HEARTBEAT_MS', 0, {
    min: 0,
    max: 10_000,
  });
  const wakeWordConfigHeartbeatCount = getEnvInteger(
    'AGLIT_SMOKE_WAKEWORD_CONFIG_HEARTBEAT_COUNT',
    0,
    { min: 0, max: 1_000 }
  );
  const strictWakeWordRouteCanary =
    getEnvInteger('AGLIT_SMOKE_STRICT_WAKEWORD_ROUTE', 0, { min: 0, max: 1 }) === 1;

  // 3) Voice websocket + Whisper path: stream audio directly to /voice/ws and verify transcription.
  ok(`starting voice websocket + Whisper probe on ${wsUrl} (timeout=${whisperTimeoutMs}ms)`);
  const whisperProbe = await runVoiceWebSocketProbe({
    wsUrl,
    audioPath: ttsOutPath,
    config: {
      sessionId: 'smoke-voice-websocket',
      agentId: agentId,
      agentName: 'Lucas',
      serverLoop: false,
      disableWakeWord: true,
      wakeWords: [],
    },
    timeoutMs: whisperTimeoutMs,
    realtimeFactor: 0.35,
    successPredicate: (msg, events) => {
      if (msg.type === 'transcription' && typeof msg.text === 'string') {
        return msg.text.toLowerCase().includes('hello');
      }
      // Some builds emit transcription_partial first; accept it if final follows quickly.
      const hasFull = events.some(
        e =>
          e.type === 'transcription' &&
          typeof e.text === 'string' &&
          e.text.toLowerCase().includes('hello')
      );
      return hasFull;
    },
  });
  if (!whisperProbe.ok) {
    fail(
      `voice websocket Whisper probe failed (configAck=${whisperProbe.configAck}, timeout=${whisperProbe.timeout}). events=${summarizeVoiceEvents(
        whisperProbe.events
      )}`
    );
  }
  ok('voice websocket Whisper probe passed (transcription contains "hello")');

  // 4) Wake-word smart summon path: stream wake-word audio and require wake_word_detected.
  ok('preparing wake-word route canary session state');
  const wakeWordRouteCanary = await ensureWakeWordRouteCanarySession({
    local,
    smokeUserData,
    agentId,
  });
  ok(
    `prepared wake-word route canary session ${wakeWordRouteCanary.sessionId} (${wakeWordRouteCanary.configPath})`
  );

  ok(`starting wake-word smart summon probe on ${wsUrl} (timeout=${wakeWordTimeoutMs}ms)`);
  let wakeWordProbe = null;
  for (let attempt = 1; attempt <= wakeWordRetryCount; attempt += 1) {
    const attemptTimeoutMs =
      attempt === 1 ? wakeWordTimeoutMs : Math.max(wakeWordTimeoutMs, 90_000);
    const attemptRealtimeFactor = attempt === 1 ? 1 : 0.85;
    // Retry with no heartbeat churn by default. Heartbeat stress mode can be
    // re-enabled by setting AGLIT_SMOKE_WAKEWORD_CONFIG_HEARTBEAT_MS/COUNT.
    wakeWordProbe = await runVoiceWebSocketProbe({
      wsUrl,
      audioPath: wakeWordOutPath,
      config: {
        sessionId: 'wake-word-summon-listener',
        agentId: agentId,
        agentName: 'Lucas',
        serverLoop: false,
        disableWakeWord: false,
        wakeWords: ['lucas', 'hey lucas'],
      },
      timeoutMs: attemptTimeoutMs,
      realtimeFactor: attemptRealtimeFactor,
      configHeartbeatMs: wakeWordConfigHeartbeatMs,
      configHeartbeatCount: wakeWordConfigHeartbeatCount,
      successPredicate: (msg, events) => {
        // Primary pass condition: wake-word detection signal was emitted.
        if (msg.type === 'wake_word_detected') {
          return true;
        }
        // Secondary pass condition: routed fromWakeWord transcription confirmed.
        if (msg.type === 'transcription' && msg.fromWakeWord === true) {
          return events.some(event => event.type === 'wake_word_detected');
        }
        return false;
      },
    });
    if (wakeWordProbe.ok) {
      break;
    }
    const onlyConfigAckEvents =
      Array.isArray(wakeWordProbe.events) &&
      wakeWordProbe.events.length > 0 &&
      wakeWordProbe.events.every(event => event.type === 'config_ack');
    const observedWakeWordDetected = Array.isArray(wakeWordProbe.events)
      ? wakeWordProbe.events.some(event => event.type === 'wake_word_detected')
      : false;
    const shouldRetry =
      attempt < wakeWordRetryCount &&
      !observedWakeWordDetected &&
      (wakeWordProbe.timeout === true || onlyConfigAckEvents);
    if (!shouldRetry) {
      break;
    }
    console.warn(
      `[smoke-prod-canary-worker] WARN: wake-word probe attempt ${attempt}/${wakeWordRetryCount} did not capture speech events; retrying. events=${summarizeVoiceEvents(
        wakeWordProbe.events
      )}`
    );
  }
  if (!wakeWordProbe.ok) {
    fail(
      `wake-word smart summon probe failed (configAck=${wakeWordProbe.configAck}, timeout=${wakeWordProbe.timeout}). events=${summarizeVoiceEvents(
        wakeWordProbe.events
      )}`
    );
  }
  ok('wake-word smart summon probe passed (wake_word_detected observed)');
  const wakeWordDetected = wakeWordProbe.events.some(event => event.type === 'wake_word_detected');
  if (!wakeWordDetected) {
    fail(
      `wake-word canary did not emit wake_word_detected. events=${summarizeVoiceEvents(wakeWordProbe.events)}`
    );
  }
  const wakeWordRouteResolved = wakeWordProbe.events.some(
    event => event.type === 'transcription' && event.fromWakeWord === true
  );
  if (!wakeWordRouteResolved) {
    const routeDetail = `wake-word route canary missing fromWakeWord transcription after wake_word_detected. events=${summarizeVoiceEvents(
      wakeWordProbe.events
    )}`;
    if (strictWakeWordRouteCanary) {
      fail(routeDetail);
    } else {
      console.warn(`[smoke-prod-canary-worker] WARN: ${routeDetail}`);
    }
  } else {
    ok('wake-word route canary passed (fromWakeWord transcription observed)');
  }

  if (!skipCustomCanary) {
    // 5) Custom tools: create a JS custom tool and execute it.
    ok('starting JS custom tool canary (create -> write files -> execute)');
    const nonce = `${Date.now()}_${Math.random().toString(16).slice(2)}`
      .replace(/[^a-z0-9_]/gi, '')
      .toLowerCase();
    const toolId = `custom_prod_canary_js_${nonce}`;

    await local.POST('/user/tools', {
      body: {
        tool: {
          id: toolId,
          name: `Prod Canary JS ${new Date().toISOString()}`,
          description:
            'Smoke canary tool (JS) - validates prod custom tool runner + nested SDK tool calls.',
          categories: ['Shell'],
          type: 'script',
          providerId: 'custom',
          body: {
            kind: 'code',
            filePath: 'main.js',
            language: 'javascript',
            documentation: 'Created by smoke-prod-canary-worker.js',
          },
          inputSchema: { type: 'object', properties: {} },
          outputSchema: { type: 'object', properties: {} },
        },
        testCases: [],
      },
    });
    ok(`created custom tool: ${toolId}`);

    const toolMetadata = {
      entryPoint: 'main.js',
      language: 'javascript',
    };
    const toolScript = `const { createLocalClient } = require('@aglit-ai/sdk');

(async () => {
  process.env.AGLIT_SDK_BYPASS_XPC = '1';
  process.env.AGLIT_SDK_PERSISTENT_HELPER = '0';
  const local = createLocalClient({ timeoutMs: 20_000 });
  await local.GET('/system/health');
  const nestedOk = true;
  console.log('CANARY_CUSTOM_TOOL_OK');
  console.log(JSON.stringify({ nestedOk }, null, 2));
  if (!nestedOk) process.exit(2);
  process.exit(0);
})().catch(err => {
  console.error('CANARY_CUSTOM_TOOL_FAIL');
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});`;

    await local.POST('/system/write-tool-file', {
      body: {
        toolId,
        filePath: 'metadata.json',
        content: JSON.stringify(toolMetadata, null, 2),
        makeExecutable: false,
      },
    });
    await local.POST('/system/write-tool-file', {
      body: {
        toolId,
        filePath: 'main.js',
        content: toolScript,
        makeExecutable: true,
      },
    });
    ok('wrote JS custom tool files');

    const execToolRes = await executeTool({
      agentId,
      timeoutMs: 300_000,
      request: {
        jsonrpc: '2.0',
        id: `smoke-exec-custom-${Date.now()}`,
        params: {
          name: toolId,
          arguments: {
            x_aglit_ai_tool_reason: 'Smoke: execute JS custom tool (prod canary)',
          },
        },
        context: { agentId, sessionId },
      },
    });
    const execResult = execToolRes.data && execToolRes.data.result ? execToolRes.data.result : null;
    if (!execResult || execResult.isError) {
      const text = execResult ? extractJsonText(execResult) : '';
      fail(`custom tool execution failed${text ? `: ${text.slice(0, 400)}` : ''}`);
    }
    const execText = extractJsonText(execResult);
    if (!execText.includes('CANARY_CUSTOM_TOOL_OK')) {
      fail(`custom tool output missing sentinel. output="${execText.slice(0, 400)}"`);
    }
    ok('JS custom tool executed and nested SDK tool call succeeded');

    // Cleanup custom tool (best-effort).
    try {
      await local.DELETE('/user/tools/{toolId}', { params: { path: { toolId } } });
      ok(`deleted custom tool: ${toolId}`);
    } catch (error) {
      console.warn(
        `[smoke-prod-canary-worker] WARN: failed to delete tool ${toolId}: ${error?.message || error}`
      );
    }
  } else {
    ok('skipping JS custom tool create/execute canary (AGLIT_SMOKE_SKIP_CUSTOM_CANARY=1)');
  }

  ok('PASS');
  try {
    closeLocalSdkIpcConnections();
  } catch {}
  process.exit(0);
}

const startupKeepAlive = setInterval(() => {}, 1000);

main()
  .catch(err => fail(err && err.stack ? err.stack : String(err)))
  .finally(() => {
    clearInterval(startupKeepAlive);
  });
