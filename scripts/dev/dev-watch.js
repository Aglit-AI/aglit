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
const { spawn } = require('child_process');
const path = require('path');

const { execSync } = require('child_process');
const chokidar = require('chokidar');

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
          if ((value.startsWith('"') && value.endsWith('"')) ||
              (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1);
          }
          // Only set if not already defined (allows overrides from shell)
          if (process.env[key] === undefined) {
            process.env[key] = value;
          }
        }
      }
    }
  }
}

// Load env files before anything else
loadEnvFiles();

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

// Ports used by dev servers that should be cleaned up before starting
const DEV_PORTS = [5174, 6173, 49117, 8787, 8788];

// Ensure node_modules/.bin is in PATH so child processes (tsc, vite, etc.)
// are available when running outside of pnpm's script context (e.g. Windows).
const binDirs = [
  path.join(ROOT_DIR, 'node_modules', '.bin'),
  path.join(DESKTOP_APP_DIR, 'node_modules', '.bin'),
];
const existingPath = process.env.PATH || process.env.Path || '';
const devEnvPath = [...binDirs, existingPath].join(path.delimiter);
// Include all loaded env vars (from loadEnvFiles above) plus PATH and NODE_ENV
const devEnv = { ...process.env, PATH: devEnvPath, Path: devEnvPath, NODE_ENV: process.env.NODE_ENV || 'development' };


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

function log(message, color = colors.reset, level = 'info') {
  console.log(`${color}${message}${colors.reset}`);
  appendDevLog(`[${level}] ${message}`);
}

function runCommand(command, args, cwd = ROOT_DIR, label = '') {
  return new Promise((resolve, reject) => {
    log(`${colors.blue}[${label}]${colors.reset} Starting: ${command} ${args.join(' ')}`, colors.dim);

    const process = spawn(command, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: true,
      env: devEnv,
    });

    let stdout = '';
    let stderr = '';

    process.stdout.on('data', (data) => {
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
        'page reload'
      ];

      const lines = output.split(/\r?\n/);
      lines.forEach(line => {
        const trimmed = line.trimEnd();
        if (trimmed.length > 0 && !verbosePatterns.some(pattern => trimmed.includes(pattern))) {
          console.log(`${colors.cyan}[${label}]${colors.reset} ${trimmed}`);
        }
      });
    });

    process.stderr.on('data', (data) => {
      const output = data.toString();
      stderr += output;
      appendDevLog(`[${label}] ${output.trimEnd()}`);
      const lines = output.split(/\r?\n/);
      lines.forEach(line => {
        const trimmed = line.trimEnd();
        if (trimmed.length > 0) {
          console.error(`${colors.red}[${label}]${colors.reset} ${trimmed}`);
        }
      });
      // Log to file only (avoid double logging)
    });

    process.on('close', (code) => {
      if (code === 0) {
        log(`[${label}] Completed successfully`, colors.green);
        resolve({ stdout, stderr, code });
      } else {
        log(`[${label}] Failed with code ${code}`, colors.red, 'error');
        reject(new Error(`Process failed with code ${code}`));
      }
    });

    process.on('error', (error) => {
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
    log('⚠️ Chrome extension directory not found; skipping watch', colors.yellow);
    return null;
  }

  const serverPort = process.env.SERVER_PORT || '49117';
  const ensureUrl = `http://localhost:${serverPort}/system/chrome-extension-ensure`;
  let debounceTimer = null;
  let inFlight = false;

  const triggerEnsure = () => {
    if (inFlight) return;
    inFlight = true;
    postJson(ensureUrl)
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const payload = await res.json().catch(() => null);
        log(
          `🧩 Extension bundle refreshed (updated=${payload?.updated === true ? 'yes' : 'no'})`,
          colors.green
        );
      })
      .catch((error) => {
        log(`⚠️ Failed to refresh extension bundle: ${error.message}`, colors.yellow, 'warn');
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
        log('🔁 Synced chrome-native-host.js into extension bundle', colors.green);
        scheduleEnsure();
      }
    } catch (error) {
      log(`⚠️ Failed to sync chrome-native-host.js: ${error.message}`, colors.yellow, 'warn');
    }
  };

  const watcher = chokidar.watch(extensionDir, {
    ignored: ['**/.git/**', '**/node_modules/**', '**/dist/**'],
    ignoreInitial: true,
  });

  watcher.on('add', scheduleEnsure);
  watcher.on('change', scheduleEnsure);
  watcher.on('unlink', scheduleEnsure);

  log('👀 Watching chrome-extension for changes', colors.cyan);
  syncNativeHost();

  if (fs.existsSync(hostSource)) {
    const hostWatcher = chokidar.watch(hostSource, { ignoreInitial: true });
    hostWatcher.on('change', syncNativeHost);
    hostWatcher.on('add', syncNativeHost);
    log('👀 Watching chrome-native-host.js for changes', colors.cyan);
  }
  return watcher;
}

function runCommandBackground(command, args, cwd = ROOT_DIR, label = '', options = {}) {
  const { failOnExit = true } = options;

  log(`${colors.blue}[${label}]${colors.reset} Starting background: ${command} ${args.join(' ')}`, colors.dim);

  const childProcess = spawn(command, args, {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: true,
    env: devEnv
  });

  childProcess.stdout.on('data', (data) => {
    const lines = data.toString().split(/\r?\n/);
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
          '> Network:'
        ];

        if (!verbosePatterns.some(pattern => trimmed.includes(pattern))) {
          console.log(`${colors.cyan}[${label}]${colors.reset} ${trimmed}`);
        }
      }
    });
  });

  childProcess.stderr.on('data', (data) => {
    const lines = data.toString().split(/\r?\n/);
    lines.forEach(line => {
      const trimmed = line.trimEnd();
      if (trimmed.length > 0) {
        console.error(`${colors.red}[${label}]${colors.reset} ${trimmed}`);
      }
    });
  });

  childProcess.on('close', (code) => {
    // Only log non-zero exit codes to reduce noise
    if (code !== 0 && code !== null) {
      log(`[${label}] Process exited with code ${code}`, colors.red, 'warn');
      if (failOnExit) {
        log(`[${label}] Exiting dev watcher due to failure`, colors.red, 'error');
        processExitOnce(code ?? 1);
      }
    }
  });

  return childProcess;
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
  log('🧹 Cleaning up dev ports...', colors.yellow);
  const isWin = process.platform === 'win32';
  let killedAny = false;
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


  for (const port of DEV_PORTS) {
    try {
      if (isWin) {
        // On Windows, use Get-NetTCPConnection to avoid locale-specific netstat output.
        const pids = listWindowsPortPids(port);
        for (const pid of pids) {
          try {
            execSync(`taskkill /F /T /PID ${pid}`, { stdio: 'ignore' });
          } catch {
            // Process may have already exited
          }
        }
        if (pids.length > 0) {
          log(`  ??? Killed processes on port ${port}`, colors.green);
          killedAny = true;
        }
      } else {
        const pids = execSync(`lsof -ti:${port}`, { encoding: 'utf-8', stdio: 'pipe' })
          .trim()
          .split('\n')
          .filter(Boolean);

        if (pids.length > 0) {
          execSync(`kill ${pids.join(' ')}`, { stdio: 'ignore' });
          log(`  ✓ Killed processes on port ${port}`, colors.green);
          killedAny = true;
        }
      }
    } catch {
      // Port not in use or command failed - both are fine
    }
  }

  // Also kill any stale Electron dev processes
  try {
    if (isWin) {
      execSync('taskkill /F /IM electron.exe', { stdio: 'ignore' });
    } else {
      execSync('pkill -f "electron dist-electron"', { stdio: 'ignore' });
    }
    log('  ✓ Killed stale Electron dev processes', colors.green);
    killedAny = true;
  } catch {
    // No processes found
  }

  if (!killedAny) {
    log('  ✓ No stale processes found', colors.green);
  }

  // Brief delay to let ports release
  return new Promise(resolve => setTimeout(resolve, 500));
}

async function main() {
  log('🚀 Starting Development Watch with Dependency Management', colors.bright);

  try {
    // Clean up any stale dev processes first
    await cleanupDevPorts();

    await runCommand('node', ['scripts/sync/sync-agent-interface.js'], ROOT_DIR, 'AGENT-INTERFACE-SYNC');
    await runCommand('node', ['scripts/sync/sync-tool-interface.js'], ROOT_DIR, 'TOOL-INTERFACE-SYNC');
    await runCommand('node', ['scripts/sync/sync-task-interface.js'], ROOT_DIR, 'TASK-INTERFACE-SYNC');

    // Build packages (reduced verbosity)
    log('📦 Building packages...', colors.yellow);
    await runCommand('pnpm', ['--filter', '@aglit-ai/types', 'run', 'build'], ROOT_DIR, 'TYPES-BUILD');
    await runCommand('pnpm', ['--filter', '@aglit-ai/crypto', 'run', 'build'], ROOT_DIR, 'CRYPTO-BUILD');
    await runCommand(
      'pnpm',
      ['--filter', '@aglit-ai/published-agents', 'run', 'build'],
      ROOT_DIR,
      'PUBLISHED-AGENTS-BUILD'
    );

    log('🔧 Verifying native dependencies...', colors.yellow);
    await runCommand(
      'pnpm',
      ['--filter', '@aglit-ai/desktop-app', 'run', 'rebuild'],
      ROOT_DIR,
      'ELECTRON-REBUILD'
    );

    // Start watchers with dependency order
    log('🎯 Starting development watchers...', colors.yellow);
    const watchers = [];

    watchers.push(runCommandBackground('node', ['scripts/sync/sync-agent-interface.js', '--watch'], ROOT_DIR, 'AGENT-INTERFACE-WATCH'));
    watchers.push(runCommandBackground('node', ['scripts/sync/sync-tool-interface.js', '--watch'], ROOT_DIR, 'TOOL-INTERFACE-WATCH'));
    watchers.push(runCommandBackground('node', ['scripts/sync/sync-task-interface.js', '--watch'], ROOT_DIR, 'TASK-INTERFACE-WATCH'));

    // Start watchers with reduced startup logging
    watchers.push(runCommandBackground('pnpm', ['--filter', '@aglit-ai/types', 'run', 'watch'], ROOT_DIR, 'TYPES-WATCH'));
    await new Promise(resolve => setTimeout(resolve, 2000));

    watchers.push(runCommandBackground('pnpm', ['--filter', '@aglit-ai/crypto', 'run', 'watch'], ROOT_DIR, 'CRYPTO-WATCH'));
    await new Promise(resolve => setTimeout(resolve, 2000));

    ensureApiEmitReadiness();
    await runCommand('pnpm', ['exec', 'tsc', '-p', './api/tsconfig.json'], DESKTOP_APP_DIR, 'API-BUILD');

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

    watchers.push(runCommandBackground('pnpm', ['--filter', '@aglit-ai/desktop-app', 'run', 'dev:electron'], ROOT_DIR, 'DESKTOP-ELECTRON'));

    // Wait for backend API (port 49117) before starting UI server
    await new Promise(resolve => setTimeout(resolve, 3000));

    watchers.push(runCommandBackground('pnpm', ['--filter', '@aglit-ai/desktop-app', 'run', 'dev:web'], ROOT_DIR, 'DESKTOP-UI'));
    watchers.push(
      runCommandBackground(
        'pnpm',
        ['--filter', '@aglit-ai/desktop-app', 'run', 'dev:public-chat'],
        ROOT_DIR,
        'PUBLIC-CHAT-BUILD'
      )
    );
    watchers.push(
      runCommandBackground(
        'pnpm',
        ['exec', 'tsc', '-p', './tsconfig.json', '--watch'],
        DESKTOP_APP_DIR,
        'DESKTOP-TSC',
        { failOnExit: true }
      )
    );

    // Start web-app (landing page + app)
    watchers.push(
      runCommandBackground(
        'pnpm',
        ['--filter', '@aglit-ai/web-app', 'run', 'dev'],
        ROOT_DIR,
        'WEB-APP',
        { failOnExit: false }
      )
    );

    // Start public-api (Cloudflare Workers local dev)
    watchers.push(
      runCommandBackground(
        'pnpm',
        ['--filter', '@aglit-ai/public-api', 'run', 'dev'],
        ROOT_DIR,
        'PUBLIC-API',
        { failOnExit: false }
      )
    );

    // Start published-agents watcher (auto-build + deploy to local store)
    watchers.push(
      runCommandBackground(
        'pnpm',
        ['--filter', '@aglit-ai/published-agents', 'run', 'dev'],
        ROOT_DIR,
        'PUBLISHED-AGENTS',
        { failOnExit: false }
      )
    );

    // Start mobile-app (Expo)
    const mobileScript = process.platform === 'win32' ? 'dev:android' : 'dev';
    watchers.push(
      runCommandBackground(
        'pnpm',
        ['--filter', '@aglit-ai/mobile-app', 'run', mobileScript],
        ROOT_DIR,
        `MOBILE-APP${process.platform === 'win32' ? '-ANDROID' : ''}`,
        { failOnExit: false }
      )
    );

    const extensionWatcher = watchChromeExtensionChanges();

    log('✅ Development environment ready!', colors.bright);
    log('💡 Press Ctrl+C to stop all watchers', colors.dim);

    // Check if ~/.local/bin is in PATH
    const pathEnv = process.env.PATH || '';
    const localBinPath = path.join(require('os').homedir(), '.local', 'bin');
    if (!pathEnv.split(path.delimiter).some(p => path.resolve(p) === localBinPath)) {
      log('', colors.reset);
      log('⚠️  ~/.local/bin is not in your PATH', colors.yellow);
      log(`   Add this to your ~/.zshrc: export PATH="$HOME/.local/bin:$PATH"`, colors.dim);
      log(`   Or run: export PATH="$HOME/.local/bin:$PATH" in your current shell`, colors.dim);
    }

    // Handle graceful shutdown
    let isShuttingDown = false;
    process.on('SIGINT', () => {
      if (isShuttingDown) return;
      isShuttingDown = true;

      log('🛑 Shutting down...', colors.yellow);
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
        log('👋 Development watch stopped', colors.green);
        process.exit(0);
      }, 1000);
    });

    // Keep the process alive
    await new Promise(() => {});

  } catch (error) {
    log(`❌ Failed to start development watch: ${error.message}`, colors.red);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };
