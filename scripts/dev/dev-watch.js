#!/usr/bin/env node

/**
 * Development Watch Script
 *
 * This script orchestrates the development watch process with proper dependency management:
 * 1. First builds types package (foundation dependency)
 * 2. Then builds API package (depends on types)
 * 3. Finally starts all watchers with dependency chain management
 */

const fs = require('fs');
const os = require('os');
const net = require('net');
const { spawn, spawnSync, execSync } = require('child_process');
const path = require('path');
const chokidar = require('chokidar');
const { acquireDevRuntimeOwner } = require('./dev-runtime-owner');

function resolveDevLogDir() {
  if (process.env.AGLIT_DEV_LOG_DIR) {
    return process.env.AGLIT_DEV_LOG_DIR;
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, '@aglit-ai', 'desktop-app');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Logs', '@aglit-ai', 'desktop-app');
  }
  return path.join(os.homedir(), '.config', '@aglit-ai', 'desktop-app');
}

const DEV_LOG_DIR = resolveDevLogDir();
const DEV_LOG_PATH = path.join(DEV_LOG_DIR, 'dev-watch.log');
fs.mkdirSync(DEV_LOG_DIR, { recursive: true });
const devLogStream = fs.createWriteStream(DEV_LOG_PATH, { flags: 'a' });

function appendDevLog(line) {
  devLogStream.write(`[${new Date().toISOString()}] ${line}\n`);
}

const ROOT_DIR = path.join(__dirname, '..', '..');
const DESKTOP_APP_DIR = path.join(ROOT_DIR, 'packages', 'desktop-app');
const PLATFORM_SUFFIX =
  process.platform === 'darwin'
    ? 'macos'
    : process.platform === 'win32'
      ? 'windows'
      : process.platform === 'linux'
        ? 'linux'
        : process.platform;

// Load environment files (cross-platform alternative to bash's "set -a && . .env")
function loadEnvFiles() {
  const loadedEnvKeys = new Set();
  const envFiles = [
    path.join(ROOT_DIR, '.env.shared'),
    path.join(ROOT_DIR, `.env.development.${PLATFORM_SUFFIX}`),
    path.join(ROOT_DIR, '.env.development'),
    path.join(ROOT_DIR, `.env.${PLATFORM_SUFFIX}`),
    path.join(ROOT_DIR, '.env'), // Local overrides
  ];

  for (const envFile of envFiles) {
    if (fs.existsSync(envFile)) {
      const content = fs.readFileSync(envFile, 'utf8');
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        // Skip comments and empty lines
        if (!trimmed || trimmed.startsWith('#')) continue;
        // Parse KEY=VALUE (handle quoted values)
        const match = trimmed.match(/^([^=]+)=(.*)$/);
        if (match) {
          const key = match[1].trim();
          let value = match[2].trim();
          // Remove surrounding quotes if present
          if (
            (value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))
          ) {
            value = value.slice(1, -1);
          }
          // Allow later env files to override earlier env files, but never override
          // values that were already present in the parent shell environment.
          if (process.env[key] === undefined || loadedEnvKeys.has(key)) {
            process.env[key] = value;
            loadedEnvKeys.add(key);
          }
        }
      }
    }
  }
}

// Load env files before anything else
loadEnvFiles();

const resolvePort = (...candidates) => {
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null || candidate === '') {
      continue;
    }
    const parsed = Number.parseInt(candidate, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return null;
};

const DEV_SERVER_PORT = resolvePort(process.env.SERVER_PORT, process.env.PORT, '55217');
const DEV_REMOTE_ACCESS_PORT = resolvePort(process.env.REMOTE_ACCESS_SERVER_PORT, '55218');
const DEV_REMOTE_CHAT_PORT = resolvePort(process.env.REMOTE_CHAT_PORT, '49219');
const DEV_DESKTOP_UI_PORT = resolvePort(process.env.VITE_DESKTOP_APP_PORT, '5174');
const DEV_WEB_UI_PORT = resolvePort(process.env.VITE_WEB_APP_PORT, '5173');
const PRODUCTION_RESERVED_PORTS = new Set([49117, 49118, 49119]);

// Windows defaults for more reliable file watching + automation
if (process.platform === 'win32') {
  if (!process.env.AGLIT_POWERSHELL_TIMEOUT_MS) {
    process.env.AGLIT_POWERSHELL_TIMEOUT_MS = '20000';
  }
  if (!process.env.AGLIT_DISABLE_NODE_PTY_PREWARM) {
    process.env.AGLIT_DISABLE_NODE_PTY_PREWARM = '1';
  }
  if (!process.env.CHOKIDAR_USEPOLLING) {
    process.env.CHOKIDAR_USEPOLLING = '1';
  }
  if (!process.env.CHOKIDAR_INTERVAL) {
    process.env.CHOKIDAR_INTERVAL = '250';
  }
  if (!process.env.TSC_WATCHFILE) {
    process.env.TSC_WATCHFILE = 'UsePolling';
  }
  if (!process.env.TSC_WATCHDIRECTORY) {
    process.env.TSC_WATCHDIRECTORY = 'UsePolling';
  }
  if (!process.env.WATCHPACK_POLLING) {
    process.env.WATCHPACK_POLLING = 'true';
  }
}
const API_DIR = path.join(DESKTOP_APP_DIR, 'api');
const API_DIST_INDEX = path.join(API_DIR, 'dist', 'index.js');
const API_TSBUILDINFO = path.join(API_DIR, 'tsconfig.tsbuildinfo');
const DESKTOP_ONLY_MODE = String(process.env.AGLIT_DEV_DESKTOP_ONLY || '0') === '1';
const WITH_PUBLIC_API = String(process.env.AGLIT_DEV_WITH_PUBLIC_API || '0') === '1';
const WITH_WEB = String(process.env.AGLIT_DEV_WITH_WEB || '0') === '1';
const WITH_MOBILE = String(process.env.AGLIT_DEV_WITH_MOBILE || '0') === '1';
const WATCH_INTERFACES =
  process.env.AGLIT_DEV_WATCH_INTERFACES === '1' ||
  (!DESKTOP_ONLY_MODE && process.env.AGLIT_DEV_WATCH_INTERFACES === undefined);
const WATCH_WORKSPACES =
  process.env.AGLIT_DEV_WATCH_WORKSPACES === '1' ||
  (!DESKTOP_ONLY_MODE && process.env.AGLIT_DEV_WATCH_WORKSPACES === undefined);
const WATCH_TYPECHECKS = process.env.AGLIT_DEV_WATCH_TYPECHECKS === '1';
const WATCH_PUBLIC_CHAT = process.env.AGLIT_DEV_WATCH_PUBLIC_CHAT === '1';
const VERIFY_NATIVE_DEPS =
  String(process.env.AGLIT_DEV_VERIFY_NATIVE_DEPS ?? (DESKTOP_ONLY_MODE ? '0' : '1')) !== '0';

// Ports used by dev servers that should be cleaned up before starting.
// Defaults are dev-safe and avoid touching production's 49117-series ports.
const DEV_PORTS = Array.from(
  new Set(
    [
      DEV_DESKTOP_UI_PORT,
      DEV_WEB_UI_PORT,
      6173, // legacy web dev port
      DEV_SERVER_PORT,
      DEV_REMOTE_ACCESS_PORT,
      DEV_REMOTE_CHAT_PORT,
      // Public API workers/HTTPS proxy have their own shared owner and lock.
      // Desktop-only reloads must preserve that independent service lifecycle.
      ...(DESKTOP_ONLY_MODE ? [] : [8787, 8788]),
    ].filter(
      port => Number.isFinite(port) && port > 0 && !PRODUCTION_RESERVED_PORTS.has(Number(port))
    )
  )
);

// Ensure node_modules/.bin is in PATH so child processes (tsc, vite, etc.)
// are available when running outside of pnpm's script context (e.g. Windows).
const binDirs = [
  path.join(ROOT_DIR, 'node_modules', '.bin'),
  path.join(DESKTOP_APP_DIR, 'node_modules', '.bin'),
];
const existingPath = process.env.PATH || process.env.Path || '';
const devEnvPath = [...binDirs, existingPath].join(path.delimiter);
// Include all loaded env vars (from loadEnvFiles above) plus PATH and a dev-safe NODE_ENV.
const devEnv = { ...process.env, PATH: devEnvPath, Path: devEnvPath, NODE_ENV: 'development' };
delete devEnv.AGLIT_SUPERVISED_GENERATION;
delete devEnv.AGLIT_DEPLOY_GENERATION_ID;
delete devEnv.AGLIT_MANAGED_GENERATION_NICE;
devEnv.SERVER_PORT = String(DEV_SERVER_PORT);
devEnv.PORT = String(DEV_SERVER_PORT);
devEnv.REMOTE_ACCESS_SERVER_PORT = String(DEV_REMOTE_ACCESS_PORT);
devEnv.REMOTE_CHAT_PORT = String(DEV_REMOTE_CHAT_PORT);
devEnv.VITE_API_BASE_URL = `http://127.0.0.1:${DEV_SERVER_PORT}`;
devEnv.VITE_REMOTE_ACCESS_SERVER_PORT = String(DEV_REMOTE_ACCESS_PORT);
devEnv.VITE_DESKTOP_APP_PORT = String(DEV_DESKTOP_UI_PORT);

if (typeof devEnv.AGLIT_DISABLE_GOOGLE_ANALYTICS === 'undefined') {
  devEnv.AGLIT_DISABLE_GOOGLE_ANALYTICS = '1';
}

// Color codes for console output
const colors = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
};

function sanitizeConsoleText(value) {
  if (process.platform !== 'win32') {
    return value;
  }
  // Strip non-ASCII symbols (emoji/mojibake) for predictable Windows console output.
  return value.replace(/[^\x09\x0A\x0D\x20-\x7E]/g, '');
}

function log(message, color = colors.reset, level = 'info') {
  const sanitized = sanitizeConsoleText(message);
  console.log(`${color}${sanitized}${colors.reset}`);
  appendDevLog(`[${level}] ${sanitized}`);
}

function runCommand(command, args, cwd = ROOT_DIR, label = '') {
  return new Promise((resolve, reject) => {
    log(
      `${colors.blue}[${label}]${colors.reset} Starting: ${command} ${args.join(' ')}`,
      colors.dim
    );

    const process = spawn(command, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: true,
      env: devEnv,
    });

    let stdout = '';
    let stderr = '';

    process.stdout.on('data', data => {
      const output = data.toString();
      stdout += output;
      appendDevLog(`[${label}] ${output.trimEnd()}`);
      // Filter out common verbose messages
      const verbosePatterns = [
        'Watching for file changes',
        'Compilation complete',
        'webpack compiled',
        'Local:',
        'ready in',
        'page reload',
      ];

      const lines = output.split(/\r?\n/);
      lines.forEach(line => {
        const trimmed = sanitizeConsoleText(line.trimEnd());
        if (trimmed.length > 0 && !verbosePatterns.some(pattern => trimmed.includes(pattern))) {
          console.log(`${colors.cyan}[${label}]${colors.reset} ${trimmed}`);
        }
      });
    });

    process.stderr.on('data', data => {
      const output = data.toString();
      stderr += output;
      appendDevLog(`[${label}] ${output.trimEnd()}`);
      const lines = output.split(/\r?\n/);
      lines.forEach(line => {
        const trimmed = sanitizeConsoleText(line.trimEnd());
        if (trimmed.length > 0) {
          console.error(`${colors.red}[${label}]${colors.reset} ${trimmed}`);
        }
      });
      // Log to file only (avoid double logging)
    });

    process.on('close', code => {
      if (code === 0) {
        log(`[${label}] Completed successfully`, colors.green);
        resolve({ stdout, stderr, code });
      } else {
        log(`[${label}] Failed with code ${code}`, colors.red, 'error');
        reject(new Error(`Process failed with code ${code}`));
      }
    });

    process.on('error', error => {
      log(`[${label}] Error: ${error.message}`, colors.red, 'error');
      reject(error);
    });
  });
}

function postJson(url) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
}

function watchChromeExtensionChanges() {
  const extensionDir = path.join(ROOT_DIR, 'packages', 'chrome-extension');
  const hostSource = path.join(
    ROOT_DIR,
    'packages',
    'desktop-app',
    'api',
    'src',
    'services',
    'core',
    'browser',
    'chrome-native-host.js'
  );
  const hostTarget = path.join(extensionDir, 'chrome-native-host.js');
  if (!fs.existsSync(extensionDir)) {
    log('[WARN] Chrome extension directory not found; skipping watch', colors.yellow);
    return null;
  }

  const ensureUrl = `http://localhost:${DEV_SERVER_PORT || 55217}/system/chrome-extension-ensure`;
  let debounceTimer = null;
  let inFlight = false;

  const triggerEnsure = () => {
    if (inFlight) return;
    inFlight = true;
    postJson(ensureUrl)
      .then(async res => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const payload = await res.json().catch(() => null);
        log(
          `[OK] Extension bundle refreshed (updated=${payload?.updated === true ? 'yes' : 'no'})`,
          colors.green
        );
      })
      .catch(error => {
        log(`[WARN] Failed to refresh extension bundle: ${error.message}`, colors.yellow, 'warn');
      })
      .finally(() => {
        inFlight = false;
      });
  };

  const scheduleEnsure = () => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(triggerEnsure, 500);
  };

  const syncNativeHost = () => {
    if (!fs.existsSync(hostSource)) {
      return;
    }
    try {
      const source = fs.readFileSync(hostSource, 'utf8');
      const target = fs.existsSync(hostTarget) ? fs.readFileSync(hostTarget, 'utf8') : null;
      if (source !== target) {
        fs.writeFileSync(hostTarget, source, 'utf8');
        log('[OK] Synced chrome-native-host.js into extension bundle', colors.green);
        scheduleEnsure();
      }
    } catch (error) {
      log(`[WARN] Failed to sync chrome-native-host.js: ${error.message}`, colors.yellow, 'warn');
    }
  };

  const watcher = chokidar.watch(extensionDir, {
    ignored: ['**/.git/**', '**/node_modules/**', '**/dist/**'],
    ignoreInitial: true,
  });

  watcher.on('add', scheduleEnsure);
  watcher.on('change', scheduleEnsure);
  watcher.on('unlink', scheduleEnsure);

  log('[WATCH] Watching chrome-extension for changes', colors.cyan);
  syncNativeHost();

  if (fs.existsSync(hostSource)) {
    const hostWatcher = chokidar.watch(hostSource, { ignoreInitial: true });
    hostWatcher.on('change', syncNativeHost);
    hostWatcher.on('add', syncNativeHost);
    log('[WATCH] Watching chrome-native-host.js for changes', colors.cyan);
  }
  return watcher;
}

function runCommandBackground(command, args, cwd = ROOT_DIR, label = '', options = {}) {
  const { failOnExit = true, extraEnv = null, onExit = null } = options;

  log(
    `${colors.blue}[${label}]${colors.reset} Starting background: ${command} ${args.join(' ')}`,
    colors.dim
  );

  let recentOutput = '';
  const appendRecentOutput = chunk => {
    recentOutput += chunk;
    if (recentOutput.length > 24000) {
      recentOutput = recentOutput.slice(-24000);
    }
  };

  const childProcess = spawn(command, args, {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: true,
    env: { ...devEnv, ...(extraEnv || {}) },
  });

  childProcess.stdout.on('data', data => {
    const output = data.toString();
    appendRecentOutput(output);
    const lines = output.split(/\r?\n/);
    lines.forEach(line => {
      const trimmed = line.trimEnd();
      if (trimmed.length > 0) {
        // Filter out common verbose messages
        const verbosePatterns = [
          'Watching for file changes',
          'webpack compiled',
          'Local:',
          'ready in',
          'page reload',
          '> Local:',
          '> Network:',
        ];

        if (!verbosePatterns.some(pattern => trimmed.includes(pattern))) {
          console.log(`${colors.cyan}[${label}]${colors.reset} ${trimmed}`);
        }
      }
    });
  });

  childProcess.stderr.on('data', data => {
    const output = data.toString();
    appendRecentOutput(output);
    const lines = output.split(/\r?\n/);
    lines.forEach(line => {
      const trimmed = line.trimEnd();
      if (trimmed.length > 0) {
        console.error(`${colors.red}[${label}]${colors.reset} ${trimmed}`);
      }
    });
  });

  childProcess.on('close', code => {
    // Only log non-zero exit codes to reduce noise
    if (code !== 0 && code !== null) {
      const finalizeFailure = () => {
        log(`[${label}] Process exited with code ${code}`, colors.red, 'warn');
        if (failOnExit) {
          log(`[${label}] Exiting dev watcher due to failure`, colors.red, 'error');
          processExitOnce(code ?? 1);
        }
      };

      if (typeof onExit === 'function') {
        Promise.resolve(
          onExit({
            code,
            label,
            command,
            args: [...args],
            cwd,
            recentOutput,
          })
        )
          .then(handled => {
            if (!handled) {
              finalizeFailure();
            }
          })
          .catch(error => {
            log(`[${label}] Exit handler failed: ${error.message}`, colors.red, 'error');
            finalizeFailure();
          });
      } else {
        finalizeFailure();
      }
    }
  });

  return childProcess;
}

function hasPortInUseError(output, port) {
  if (!output) return false;
  const normalizedPort = Number.parseInt(port, 10);
  if (!Number.isFinite(normalizedPort) || normalizedPort <= 0) {
    return /EADDRINUSE|port\s+\d+\s+is already in use/i.test(output);
  }
  const escapedPort = String(normalizedPort).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const portPattern = new RegExp(`port\\s+${escapedPort}\\s+is already in use`, 'i');
  return /EADDRINUSE/i.test(output) || portPattern.test(output);
}

function isLocalPortListening(port, timeoutMs = 1200) {
  return new Promise(resolve => {
    const normalizedPort = Number.parseInt(port, 10);
    if (!Number.isFinite(normalizedPort) || normalizedPort <= 0) {
      resolve(false);
      return;
    }

    const socket = net.connect({ host: '127.0.0.1', port: normalizedPort });
    let settled = false;

    const finish = result => {
      if (settled) {
        return;
      }
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function isDesktopUiHealthy(timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`http://127.0.0.1:${DEV_DESKTOP_UI_PORT}/@vite/client`, {
      method: 'GET',
      signal: controller.signal,
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function getDevPortCleanupHelpers() {
  const isWin = process.platform === 'win32';
  const normalizedRoot = ROOT_DIR.replace(/\\/g, '/').toLowerCase();
  const normalizeCommand = value => (value || '').replace(/\\/g, '/').toLowerCase();

  const isKnownDevProcess = (commandLine, pid) => {
    const normalized = normalizeCommand(commandLine);
    if (!normalized) return false;
    if (normalized.includes(`${normalizedRoot}/`)) return true;
    // Relative Node/pnpm commands need workspace ownership evidence too; a
    // matching process name alone must never authorize killing another stack.
    if (!/\b(node|pnpm|electron)\b/.test(normalized) || isWin) return false;
    const result = spawnSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const cwd = normalizeCommand(
      (result.stdout || '')
        .split('\n')
        .find(line => line.startsWith('n'))
        ?.slice(1)
    );
    return cwd === normalizedRoot || cwd.startsWith(`${normalizedRoot}/`);
  };

  const getCommandLineForPid = pid => {
    if (!Number.isFinite(pid) || pid <= 0) {
      return '';
    }
    if (isWin) {
      try {
        const psScript = [
          `$devTargetPid = ${pid};`,
          '$proc = Get-CimInstance Win32_Process -Filter "ProcessId=$devTargetPid" -ErrorAction SilentlyContinue;',
          'if ($proc) { $proc.CommandLine }',
        ].join(' ');
        const escapedScript = psScript.replace(/"/g, '\\"');
        return execSync(`powershell -NoProfile -Command "${escapedScript}"`, {
          encoding: 'utf-8',
          stdio: ['ignore', 'pipe', 'ignore'],
          shell: true,
        }).trim();
      } catch {
        return '';
      }
    }
    try {
      return execSync(`ps -p ${pid} -o command=`, {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return '';
    }
  };

  const shouldKillPid = (pid, port) => {
    const commandLine = getCommandLineForPid(pid);
    if (isKnownDevProcess(commandLine, pid)) {
      return true;
    }
    log(
      `  [WARN] Skipping PID ${pid} on port ${port} (not recognized as a dev process)`,
      colors.yellow,
      'warn'
    );
    return false;
  };

  const listWindowsPortPids = port => {
    try {
      const psScript = [
        `$port = ${port};`,
        '$conns = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue;',
        '$pids = @();',
        'foreach ($conn in $conns) { $pids += $conn.OwningProcess }',
        '$pids | Sort-Object -Unique | ConvertTo-Json -Compress',
      ].join(' ');
      const escapedScript = psScript.replace(/"/g, '\\"');
      const payload = execSync(`powershell -NoProfile -Command "${escapedScript}"`, {
        encoding: 'utf-8',
        stdio: 'pipe',
        shell: true,
      }).trim();
      if (!payload) {
        return [];
      }
      const parsed = JSON.parse(payload);
      const values = Array.isArray(parsed) ? parsed : [parsed];
      return values
        .map(value => Number.parseInt(value, 10))
        .filter(pid => Number.isFinite(pid) && pid > 0);
    } catch {
      return [];
    }
  };

  return { shouldKillPid, listWindowsPortPids };
}

function killListenersOnPort(port) {
  const { shouldKillPid, listWindowsPortPids } = getDevPortCleanupHelpers();
  const normalizedPort = Number.parseInt(port, 10);
  if (!Number.isFinite(normalizedPort) || normalizedPort <= 0) {
    return false;
  }

  try {
    if (process.platform === 'win32') {
      const pids = listWindowsPortPids(normalizedPort);
      let killed = false;
      for (const pid of pids) {
        if (!shouldKillPid(pid, normalizedPort)) continue;
        try {
          execSync(`taskkill /F /T /PID ${pid}`, { stdio: 'ignore' });
          killed = true;
        } catch {
          // Ignore if already gone.
        }
      }
      return killed;
    }

    const pids = execSync(`lsof -nP -t -a -iTCP:${normalizedPort} -sTCP:LISTEN`, {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .trim()
      .split('\n')
      .map(value => Number.parseInt(value, 10))
      .filter(pid => Number.isFinite(pid) && shouldKillPid(pid, normalizedPort));

    if (pids.length === 0) {
      return false;
    }

    execSync(`kill ${pids.join(' ')}`, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function hasEsbuildSpawnPermissionError(output) {
  if (!output) return false;
  return /spawn EPERM/i.test(output) && /esbuild/i.test(output);
}

function getEsbuildBinaryCandidates() {
  const candidates = [];
  const viteBundledPath = path.join(
    ROOT_DIR,
    'node_modules',
    'vite',
    'node_modules',
    '@esbuild',
    'win32-x64',
    'esbuild.exe'
  );
  candidates.push(viteBundledPath);

  try {
    const rootEsbuildPath = require.resolve('@esbuild/win32-x64/esbuild.exe', {
      paths: [ROOT_DIR],
    });
    candidates.push(rootEsbuildPath);
  } catch {
    // optional
  }

  return Array.from(new Set(candidates));
}

function tryPrepareFallbackEsbuildBinary() {
  if (process.platform !== 'win32') {
    return null;
  }

  const fallbackDir = path.join(os.tmpdir(), 'aglit-ai-dev', 'esbuild');
  const fallbackPath = path.join(fallbackDir, 'esbuild.exe');
  fs.mkdirSync(fallbackDir, { recursive: true });

  const candidates = getEsbuildBinaryCandidates();
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) {
      continue;
    }

    try {
      // Remove alternate data stream if SmartScreen marked this file.
      fs.unlinkSync(`${candidate}:Zone.Identifier`);
    } catch {
      // ignore
    }

    try {
      fs.copyFileSync(candidate, fallbackPath);
      const testRun = spawnSync(fallbackPath, ['--version'], {
        windowsHide: true,
        stdio: 'pipe',
      });
      if (!testRun.error && testRun.status === 0) {
        return fallbackPath;
      }
    } catch {
      // try next candidate
    }
  }

  return null;
}

function startDesktopUiWatcher(watchers) {
  const command = 'pnpm';
  // The repository root and packages/desktop-app currently share the same
  // package name. A name filter therefore runs both scripts; the root dev:web
  // recursively starts another orchestrator whose port cleanup terminates the
  // Electron process we just launched. Target the package directory directly.
  const args = ['--dir', DESKTOP_APP_DIR, 'run', 'dev:web'];
  const label = 'DESKTOP-UI';
  const maxRestarts = 2;
  let restartCount = 0;
  let usingFallback = false;
  let staleServerRestartCount = 0;

  const launch = (extraEnv = null) => {
    const effectiveExtraEnv = DESKTOP_ONLY_MODE
      ? {
          // Keep enough headroom for packaged prod, Electron renderers, and
          // ScreenCaptureKit on the managed VM. Full dev mode retains the
          // caller's normal heap sizing.
          // Vite's dependency optimizer uses a worker that can exceed 768 MB
          // on this workspace; that cap makes the UI server crash and causes
          // the Electron launcher to churn. 1280 MB remains substantially
          // below the previous unconstrained process while leaving enough
          // room for a stable optimizer pass.
          NODE_OPTIONS: '--max-old-space-size=1280',
          // The lean loop relies on Vite/SWC for feedback. Full type checks run
          // at startup and can still be invoked explicitly; keeping the Vite
          // checker enabled would quietly restore another tsc worker.
          AGLIT_VITE_ENABLE_CHECKER: '0',
          AGLIT_VITE_FORCE_OPTIMIZE_DEPS: '0',
          // esbuild is a Go service and otherwise retains roughly a gigabyte
          // after the initial dependency scan on this app. These are soft GC
          // controls, so brief compilation bursts can still make progress.
          GOMEMLIMIT: '640MiB',
          GOGC: '50',
          ...(extraEnv || {}),
        }
      : extraEnv;
    const watcher = runCommandBackground(command, args, ROOT_DIR, label, {
      failOnExit: true,
      extraEnv: effectiveExtraEnv,
      onExit: async ({ recentOutput }) => {
        if (hasPortInUseError(recentOutput, DEV_DESKTOP_UI_PORT)) {
          const isPortActive = await isLocalPortListening(DEV_DESKTOP_UI_PORT);
          if (isPortActive) {
            const isHealthy = await isDesktopUiHealthy();
            if (isHealthy) {
              log(
                `[${label}] Port ${DEV_DESKTOP_UI_PORT} is already serving. Reusing existing desktop UI server.`,
                colors.yellow,
                'warn'
              );
              return true;
            }

            if (staleServerRestartCount >= maxRestarts) {
              log(
                `[${label}] Port ${DEV_DESKTOP_UI_PORT} is occupied by an unresponsive desktop UI server and restart budget is exhausted.`,
                colors.red,
                'error'
              );
              return false;
            }

            staleServerRestartCount += 1;
            log(
              `[${label}] Port ${DEV_DESKTOP_UI_PORT} is occupied by an unresponsive desktop UI server. Reclaiming the port and restarting (${staleServerRestartCount}/${maxRestarts}).`,
              colors.yellow,
              'warn'
            );
            killListenersOnPort(DEV_DESKTOP_UI_PORT);
            setTimeout(() => {
              launch(extraEnv);
            }, 300);
            return true;
          }
        }

        if (!hasEsbuildSpawnPermissionError(recentOutput)) {
          return false;
        }
        if (restartCount >= maxRestarts) {
          return false;
        }

        restartCount += 1;
        const fallbackBinary = tryPrepareFallbackEsbuildBinary();
        if (!fallbackBinary) {
          log(
            `[${label}] Detected esbuild spawn EPERM but could not prepare fallback binary.`,
            colors.red,
            'error'
          );
          return false;
        }

        usingFallback = true;
        log(
          `[${label}] Detected esbuild spawn EPERM. Retrying with fallback binary (${restartCount}/${maxRestarts}).`,
          colors.yellow,
          'warn'
        );
        setTimeout(() => {
          launch({ ESBUILD_BINARY_PATH: fallbackBinary });
        }, 300);
        return true;
      },
    });
    watchers.push(watcher);
  };

  launch();

  if (process.platform === 'win32') {
    setTimeout(() => {
      if (usingFallback) {
        log(
          `[${label}] Using ESBUILD_BINARY_PATH fallback for this dev session`,
          colors.yellow,
          'warn'
        );
      }
    }, 5000);
  }
}

let exiting = false;
function processExitOnce(code) {
  if (exiting) {
    return;
  }
  exiting = true;
  try {
    process.exit(code);
  } catch {
    // ignore
  }
}

function ensureApiEmitReadiness() {
  if (!fs.existsSync(API_DIST_INDEX) && fs.existsSync(API_TSBUILDINFO)) {
    try {
      fs.rmSync(API_TSBUILDINFO);
      log('[API-BUILD] Removed stale TypeScript build info to force fresh emit', colors.yellow);
    } catch (error) {
      log(`[API-BUILD] Failed to remove stale tsconfig.tsbuildinfo: ${error.message}`, colors.red);
    }
  }
}

/**
 * Kill any processes using dev ports to ensure clean startup
 */
function cleanupDevPorts() {
  log('Cleaning up dev ports...', colors.yellow);
  const isWin = process.platform === 'win32';
  let killedAny = false;
  const { shouldKillPid, listWindowsPortPids } = getDevPortCleanupHelpers();

  for (const port of DEV_PORTS) {
    try {
      if (isWin) {
        // On Windows, use Get-NetTCPConnection to avoid locale-specific netstat output.
        const pids = listWindowsPortPids(port);
        let killedOnPort = 0;
        for (const pid of pids) {
          if (!shouldKillPid(pid, port)) {
            continue;
          }
          try {
            execSync(`taskkill /F /T /PID ${pid}`, { stdio: 'ignore' });
            killedOnPort += 1;
          } catch {
            // Process may have already exited
          }
        }
        if (killedOnPort > 0) {
          log(`  [OK] Killed dev processes on port ${port}`, colors.green);
          killedAny = true;
        }
      } else {
        const pids = execSync(`lsof -nP -t -a -iTCP:${port} -sTCP:LISTEN`, {
          encoding: 'utf-8',
          stdio: 'pipe',
        })
          .trim()
          .split('\n')
          .filter(Boolean)
          .map(pid => Number.parseInt(pid, 10))
          .filter(pid => Number.isFinite(pid) && shouldKillPid(pid, port));

        if (pids.length > 0) {
          execSync(`kill ${pids.join(' ')}`, { stdio: 'ignore' });
          log(`  [OK] Killed dev processes on port ${port}`, colors.green);
          killedAny = true;
        }
      }
    } catch {
      // Port not in use or command failed - both are fine
    }
  }

  // Unbound processes are outside port cleanup ownership. In particular, never
  // kill Electron globally: packaged runtimes and other dev sessions may coexist.

  if (!killedAny) {
    log('  [OK] No stale processes found', colors.green);
  }

  // Brief delay to let ports release
  return new Promise(resolve => setTimeout(resolve, 500));
}

async function main() {
  const ownership = await acquireDevRuntimeOwner();
  if (!ownership.acquired) {
    log(
      `Development runtime already owned by another dev watcher; reuse the existing stack. No builds or port cleanup were started.`,
      colors.yellow
    );
    devLogStream.end();
    return;
  }
  log('Starting Development Watch with Dependency Management', colors.bright);
  if (DESKTOP_ONLY_MODE) {
    log(
      'Desktop-only mode enabled: skipping heavyweight workspace/mobile watchers while still starting the remote browser surfaces required by console.aglit.app.',
      colors.dim
    );
  }

  try {
    // A ready supervisor may outlive this UI/watch owner. Reuse its immutable
    // generation and provider ownership instead of cleaning its ports or rebuilding.
    let reuseDesktopSupervisor = false;
    if (DESKTOP_ONLY_MODE) {
      try {
        const response = await fetch(`http://127.0.0.1:${DEV_SERVER_PORT}/health`, {
          signal: AbortSignal.timeout(5000),
        });
        const health = response.ok ? await response.json() : null;
        reuseDesktopSupervisor =
          health?.server === 'deploy-supervisor' &&
          health.status === 'ok' &&
          Boolean(health.activeGenerationId) &&
          health.generationHealth?.ok === true &&
          health.generationHealth.mainGenerationId === health.activeGenerationId &&
          health.generationHealth.remoteGenerationId === health.activeGenerationId;
      } catch {
        // An occupied API port is not permission to stop an unverified owner.
      }
      if (!reuseDesktopSupervisor && (await isLocalPortListening(DEV_SERVER_PORT))) {
        throw new Error(
          'Existing desktop API is not a verified ready supervisor; preserve it and inspect its owner before startup.'
        );
      }
    }
    if (reuseDesktopSupervisor) {
      log(
        'Reusing ready desktop supervisor; preserving API generations and providers.',
        colors.green
      );
    } else {
      // Clean up any stale dev processes first
      await cleanupDevPorts();

      await runCommand(
        'node',
        ['scripts/sync/sync-agent-interface.js'],
        ROOT_DIR,
        'AGENT-INTERFACE-SYNC'
      );
      await runCommand(
        'node',
        ['scripts/sync/sync-tool-interface.js'],
        ROOT_DIR,
        'TOOL-INTERFACE-SYNC'
      );
      await runCommand(
        'node',
        ['scripts/sync/sync-task-interface.js'],
        ROOT_DIR,
        'TASK-INTERFACE-SYNC'
      );

      // Build packages (reduced verbosity)
      log('Building packages...', colors.yellow);
      await runCommand(
        'pnpm',
        ['--filter', '@aglit-ai/types', 'run', 'build'],
        ROOT_DIR,
        'TYPES-BUILD'
      );
      await runCommand(
        'pnpm',
        ['--filter', '@aglit-ai/crypto', 'run', 'build'],
        ROOT_DIR,
        'CRYPTO-BUILD'
      );
      // Vite imports the SDK while loading its config, before Electron can build
      // runtime dependencies. A clean checkout must build that entry first.
      await runCommand(
        'pnpm',
        ['--filter', '@aglit-ai/sdk', 'run', 'build:dev'],
        ROOT_DIR,
        'SDK-BUILD'
      );
      await runCommand(
        'pnpm',
        ['--filter', '@aglit-ai/public-api-client', 'run', 'dev'],
        ROOT_DIR,
        'PUBLIC-API-CLIENT-BUILD'
      );
      await runCommand(
        'pnpm',
        ['--filter', '@aglit-ai/aglit-workspace', 'run', 'build'],
        ROOT_DIR,
        'AGLIT-AGLIT-BUILD'
      );
      await runCommand(
        'pnpm',
        ['--filter', '@aglit-ai/enterprise-workspace', 'run', 'build'],
        ROOT_DIR,
        'ENTERPRISE-WORKSPACE-BUILD'
      );
      if (VERIFY_NATIVE_DEPS) {
        log('Verifying native dependencies...', colors.yellow);
        await runCommand(
          'pnpm',
          ['--filter', '@aglit-ai/desktop-app', 'run', 'rebuild'],
          ROOT_DIR,
          'ELECTRON-REBUILD'
        );
      } else {
        log(
          'Skipping native dependency rebuild in desktop-only mode. Set AGLIT_DEV_VERIFY_NATIVE_DEPS=1 after native dependency changes.',
          colors.dim
        );
      }
    }

    // Start watchers with dependency order
    log('Starting development watchers...', colors.yellow);
    const watchers = [];

    if (WATCH_INTERFACES) {
      watchers.push(
        runCommandBackground(
          'node',
          ['scripts/sync/watch-interfaces.js'],
          ROOT_DIR,
          'INTERFACES-WATCH'
        )
      );
    }

    if (WATCH_WORKSPACES) {
      // Start watchers with reduced startup logging
      watchers.push(
        runCommandBackground(
          'pnpm',
          ['--filter', '@aglit-ai/types', 'run', 'watch'],
          ROOT_DIR,
          'TYPES-WATCH'
        )
      );
      await new Promise(resolve => setTimeout(resolve, 2000));

      watchers.push(
        runCommandBackground(
          'pnpm',
          ['--filter', '@aglit-ai/crypto', 'run', 'watch'],
          ROOT_DIR,
          'CRYPTO-WATCH'
        )
      );
      await new Promise(resolve => setTimeout(resolve, 2000));

      watchers.push(
        runCommandBackground(
          'pnpm',
          ['--filter', '@aglit-ai/aglit-workspace', 'run', 'watch'],
          ROOT_DIR,
          'AGLIT-AGLIT-WATCH'
        )
      );
      await new Promise(resolve => setTimeout(resolve, 2000));
      watchers.push(
        runCommandBackground(
          'pnpm',
          ['--filter', '@aglit-ai/enterprise-workspace', 'run', 'watch'],
          ROOT_DIR,
          'ENTERPRISE-WORKSPACE-WATCH'
        )
      );
      await new Promise(resolve => setTimeout(resolve, 2000));
    }

    // Desktop-only Electron bundles API TypeScript directly with esbuild. A
    // second full API tsc blocks startup on unrelated diagnostics and consumes
    // substantial VM memory without providing its runtime implementation.
    if (
      !reuseDesktopSupervisor &&
      (!DESKTOP_ONLY_MODE || process.env.AGLIT_DEV_STRICT_ELECTRON_TSC === '1')
    ) {
      ensureApiEmitReadiness();
      await runCommand(
        'pnpm',
        ['exec', 'tsc', '-p', './api/tsconfig.json'],
        DESKTOP_APP_DIR,
        'API-BUILD'
      );
    } else {
      log(
        'Desktop-only: API transpilation is handled by the Electron bundle; set AGLIT_DEV_STRICT_ELECTRON_TSC=1 for blocking type checks.',
        colors.dim
      );
    }

    if (WATCH_TYPECHECKS) {
      watchers.push(
        runCommandBackground(
          'pnpm',
          ['exec', 'tsc', '-p', './api/tsconfig.json', '--watch'],
          DESKTOP_APP_DIR,
          'API-WATCH',
          { failOnExit: true }
        )
      );
      await new Promise(resolve => setTimeout(resolve, 2000));
    }

    const desktopElectronWatcher = reuseDesktopSupervisor
      ? null
      : runCommandBackground(
          'pnpm',
          ['--dir', DESKTOP_APP_DIR, 'run', 'dev:electron'],
          ROOT_DIR,
          'DESKTOP-ELECTRON'
        );
    if (desktopElectronWatcher) watchers.push(desktopElectronWatcher);
    const validationInput =
      desktopElectronWatcher && process.env.AGLIT_DEV_AUTO_RESTART === '0'
        ? require('readline').createInterface({ input: process.stdin })
        : null;
    if (validationInput) {
      validationInput.on('line', line => {
        if (line.trim() === 'rs' && !desktopElectronWatcher.stdin.destroyed) {
          desktopElectronWatcher.stdin.write('rs\n');
        }
      });
      log(
        'Validation mode: type rs to rebuild/restart Electron after an edit batch.',
        colors.yellow
      );
    }

    // Wait for backend API before starting optional UI/watch surfaces.
    await new Promise(resolve => setTimeout(resolve, 3000));

    startDesktopUiWatcher(watchers);
    if (WATCH_PUBLIC_CHAT) {
      watchers.push(
        runCommandBackground(
          'pnpm',
          ['--filter', '@aglit-ai/desktop-app', 'run', 'dev:public-chat'],
          ROOT_DIR,
          'PUBLIC-CHAT-BUILD'
        )
      );
    }
    // Vite and the Electron esbuild watcher already handle runtime HMR. Full
    // compiler watches are opt-in; run the scoped typecheck before committing.
    // This leaves physical-device Metro and shared-source HMR enabled.
    if (WATCH_TYPECHECKS) {
      watchers.push(
        runCommandBackground(
          'pnpm',
          ['exec', 'tsc', '-p', './tsconfig.json', '--watch'],
          DESKTOP_APP_DIR,
          'DESKTOP-TSC',
          { failOnExit: true }
        )
      );
    }

    if (DESKTOP_ONLY_MODE) {
      if (WITH_PUBLIC_API) {
        watchers.push(
          runCommandBackground(
            'pnpm',
            ['exec', 'bash', 'scripts/dev/run-public-api-stack.sh'],
            ROOT_DIR,
            'PUBLIC-API',
            { failOnExit: false }
          )
        );
      } else {
        log(
          'PUBLIC-API',
          'Skipping public API dev server (set AGLIT_DEV_WITH_PUBLIC_API=1 to enable).',
          colors.yellow
        );
      }

      if (WITH_WEB) {
        watchers.push(
          runCommandBackground(
            'pnpm',
            ['--filter', '@aglit-ai/web-app', 'run', 'dev:app:local'],
            ROOT_DIR,
            'WEB-APP-AUTH',
            { failOnExit: false }
          )
        );
      } else {
        log(
          'WEB-APP-AUTH',
          'Skipping authenticated web-app Vite server in desktop-only mode (set AGLIT_DEV_WITH_WEB=1 to enable).',
          colors.yellow
        );
      }

      if (WITH_MOBILE) {
        watchers.push(
          runCommandBackground(
            'pnpm',
            ['--filter', '@aglit-ai/mobile-app', 'run', 'dev:metro-only'],
            ROOT_DIR,
            'MOBILE-APP-METRO',
            { failOnExit: false }
          )
        );
      } else {
        log(
          'MOBILE-APP',
          'Skipping mobile Metro server in lean mode (set AGLIT_DEV_WITH_MOBILE=1 to enable).',
          colors.yellow
        );
      }
    } else {
      watchers.push(
        runCommandBackground(
          'pnpm',
          ['--filter', '@aglit-ai/web-app', 'run', 'dev'],
          ROOT_DIR,
          'WEB-APP',
          { failOnExit: false }
        )
      );

      if (WITH_PUBLIC_API) {
        watchers.push(
          runCommandBackground(
            'pnpm',
            ['exec', 'bash', 'scripts/dev/run-public-api-stack.sh'],
            ROOT_DIR,
            'PUBLIC-API',
            { failOnExit: false }
          )
        );
      } else {
        log(
          'PUBLIC-API',
          'Skipping public API dev server (set AGLIT_DEV_WITH_PUBLIC_API=1 to enable).',
          colors.yellow
        );
      }

      if (WITH_MOBILE) {
        watchers.push(
          runCommandBackground(
            'pnpm',
            ['--filter', '@aglit-ai/mobile-app', 'run', 'dev:metro-only'],
            ROOT_DIR,
            'MOBILE-APP-METRO',
            { failOnExit: false }
          )
        );
      } else {
        log(
          'MOBILE-APP',
          'Skipping mobile dev server (set AGLIT_DEV_WITH_MOBILE=1 to enable).',
          colors.yellow
        );
      }
    }

    const extensionWatcher = DESKTOP_ONLY_MODE ? null : watchChromeExtensionChanges();

    log('Development environment ready.', colors.bright);
    log('Press Ctrl+C to stop all watchers', colors.dim);

    // Check if ~/.local/bin is in PATH
    const pathEnv = process.env.PATH || '';
    const localBinPath = path.join(require('os').homedir(), '.local', 'bin');
    if (!pathEnv.split(path.delimiter).some(p => path.resolve(p) === localBinPath)) {
      log('', colors.reset);
      log('[WARN] ~/.local/bin is not in your PATH', colors.yellow);
      log(`   Add this to your ~/.zshrc: export PATH="$HOME/.local/bin:$PATH"`, colors.dim);
      log(`   Or run: export PATH="$HOME/.local/bin:$PATH" in your current shell`, colors.dim);
    }

    // Handle graceful shutdown
    let isShuttingDown = false;
    process.on('SIGINT', () => {
      if (isShuttingDown) return;
      isShuttingDown = true;

      validationInput?.close();
      log('Shutting down...', colors.yellow);
      watchers.forEach((watcher, index) => {
        try {
          watcher.kill('SIGTERM');
        } catch (error) {
          console.error(`Error stopping watcher ${index + 1}: ${error.message}`);
        }
      });
      if (extensionWatcher) {
        try {
          extensionWatcher.close();
        } catch (error) {
          console.error(`Error stopping extension watcher: ${error.message}`);
        }
      }

      setTimeout(() => {
        log('Development watch stopped', colors.green);
        process.exit(0);
      }, 1000);
    });

    // Keep the process alive
    await new Promise(() => {});
  } catch (error) {
    log(`Failed to start development watch: ${error.message}`, colors.red);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };
