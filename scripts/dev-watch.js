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
const { spawn } = require('child_process');
const path = require('path');

const { execSync } = require('child_process');

const ROOT_DIR = path.join(__dirname, '..');
const DESKTOP_APP_DIR = path.join(ROOT_DIR, 'packages', 'desktop-app');
const API_DIR = path.join(DESKTOP_APP_DIR, 'api');
const API_DIST_INDEX = path.join(API_DIR, 'dist', 'index.js');
const API_TSBUILDINFO = path.join(API_DIR, 'tsconfig.tsbuildinfo');

// Ports used by dev servers that should be cleaned up before starting
const DEV_PORTS = [5174, 6173, 49117, 8787, 8788];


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
}

function runCommand(command, args, cwd = ROOT_DIR, label = '') {
  return new Promise((resolve, reject) => {
    log(`${colors.blue}[${label}]${colors.reset} Starting: ${command} ${args.join(' ')}`, colors.dim);

    const process = spawn(command, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: true
    });

    let stdout = '';
    let stderr = '';

    process.stdout.on('data', (data) => {
      const output = data.toString();
      stdout += output;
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

function runCommandBackground(command, args, cwd = ROOT_DIR, label = '', options = {}) {
  const { failOnExit = true } = options;

  log(`${colors.blue}[${label}]${colors.reset} Starting background: ${command} ${args.join(' ')}`, colors.dim);

  const childProcess = spawn(command, args, {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: true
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
  let killedAny = false;

  for (const port of DEV_PORTS) {
    try {
      const pids = execSync(`lsof -ti:${port}`, { encoding: 'utf-8', stdio: 'pipe' })
        .trim()
        .split('\n')
        .filter(Boolean);

      if (pids.length > 0) {
        execSync(`kill ${pids.join(' ')}`, { stdio: 'ignore' });
        log(`  ✓ Killed processes on port ${port}`, colors.green);
        killedAny = true;
      }
    } catch {
      // Port not in use or lsof failed - both are fine
    }
  }

  // Also kill any stale Electron dev processes
  try {
    execSync('pkill -f "electron dist-electron"', { stdio: 'ignore' });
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

    // Run interface syncs in parallel (no dependencies between them)
    log('📦 Syncing interfaces...', colors.yellow);
    await Promise.all([
      runCommand('node', ['scripts/sync-agent-interface.js'], ROOT_DIR, 'AGENT-INTERFACE-SYNC'),
      runCommand('node', ['scripts/sync-tool-interface.js'], ROOT_DIR, 'TOOL-INTERFACE-SYNC'),
      runCommand('node', ['scripts/sync-task-interface.js'], ROOT_DIR, 'TASK-INTERFACE-SYNC'),
    ]);

    // Build types first (crypto and API depend on it), then crypto + native rebuild in parallel
    log('📦 Building packages...', colors.yellow);
    await runCommand('pnpm', ['--filter', '@aglit-ai/types', 'run', 'build'], ROOT_DIR, 'TYPES-BUILD');

    // Crypto and native rebuild can run in parallel (both only depend on types)
    await Promise.all([
      runCommand('pnpm', ['--filter', '@aglit-ai/crypto', 'run', 'build'], ROOT_DIR, 'CRYPTO-BUILD'),
      runCommand('node', ['scripts/rebuild-native.js'], ROOT_DIR, 'ELECTRON-REBUILD'),
    ]);

    // Build the virtual display helper so dev runs can launch it on startup
    await runCommand(
      'pnpm',
      ['--filter', '@aglit-ai/desktop-app', 'run', 'build:virtual-display-helper', '--', '--dev'],
      ROOT_DIR,
      'VIRTUAL-DISPLAY-HELPER'
    );

    // Build API (depends on types)
    ensureApiEmitReadiness();
    await runCommand('pnpm', ['exec', 'tsc', '-p', './api/tsconfig.json'], DESKTOP_APP_DIR, 'API-BUILD');

    // Start all watchers together (they handle their own dependencies)
    log('🎯 Starting development watchers...', colors.yellow);
    const watchers = [];

    // Interface watchers (no dependencies)
    watchers.push(runCommandBackground('node', ['scripts/sync-agent-interface.js', '--watch'], ROOT_DIR, 'AGENT-INTERFACE-WATCH'));
    watchers.push(runCommandBackground('node', ['scripts/sync-tool-interface.js', '--watch'], ROOT_DIR, 'TOOL-INTERFACE-WATCH'));
    watchers.push(runCommandBackground('node', ['scripts/sync-task-interface.js', '--watch'], ROOT_DIR, 'TASK-INTERFACE-WATCH'));

    // Package watchers (incremental, fast startup since already built)
    watchers.push(runCommandBackground('pnpm', ['--filter', '@aglit-ai/types', 'run', 'watch'], ROOT_DIR, 'TYPES-WATCH'));
    watchers.push(runCommandBackground('pnpm', ['--filter', '@aglit-ai/crypto', 'run', 'watch'], ROOT_DIR, 'CRYPTO-WATCH'));

    // API watcher (incremental, already built above)
    watchers.push(
      runCommandBackground(
        'pnpm',
        ['exec', 'tsc', '-p', './api/tsconfig.json', '--watch', '--preserveWatchOutput'],
        DESKTOP_APP_DIR,
        'API-WATCH',
        { failOnExit: true }
      )
    );

    // Start Electron immediately (it will wait for API internally)
    watchers.push(runCommandBackground('pnpm', ['--filter', '@aglit-ai/desktop-app', 'run', 'dev:electron'], ROOT_DIR, 'DESKTOP-ELECTRON'));

    // Brief delay for Electron to start binding port, then start UI
    await new Promise(resolve => setTimeout(resolve, 1000));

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
        ['exec', 'tsc', '-p', './tsconfig.json', '--watch', '--preserveWatchOutput'],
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
    watchers.push(
      runCommandBackground(
        'pnpm',
        ['--filter', '@aglit-ai/mobile-app', 'run', 'dev'],
        ROOT_DIR,
        'MOBILE-APP',
        { failOnExit: false }
      )
    );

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
