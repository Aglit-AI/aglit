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

const ROOT_DIR = path.join(__dirname, '..');
const DESKTOP_APP_DIR = path.join(ROOT_DIR, 'packages', 'desktop-app');
const CLI_DIR = path.join(DESKTOP_APP_DIR, 'cli');
const CLI_DIST_INDEX = path.join(CLI_DIR, 'dist', 'index.js');
const CLI_TSBUILDINFO = path.join(CLI_DIR, 'tsconfig.tsbuildinfo');
const API_DIR = path.join(DESKTOP_APP_DIR, 'api');
const API_DIST_INDEX = path.join(API_DIR, 'dist', 'index.js');
const API_TSBUILDINFO = path.join(API_DIR, 'tsconfig.tsbuildinfo');

// Ensure workspace-aware npm commands still work even if global npmrc disables them
process.env.npm_config_workspaces = 'true';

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

function ensureCliEmitReadiness() {
  if (!fs.existsSync(CLI_DIST_INDEX) && fs.existsSync(CLI_TSBUILDINFO)) {
    try {
      fs.rmSync(CLI_TSBUILDINFO);
      log('[CLI-BUILD] Removed stale TypeScript build info to force fresh emit', colors.yellow);
    } catch (error) {
      log(`[CLI-BUILD] Failed to remove stale tsconfig.tsbuildinfo: ${error.message}`, colors.red);
    }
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

async function main() {
  log('🚀 Starting Development Watch with Dependency Management', colors.bright);

  try {
    await runCommand('node', ['scripts/sync-agent-interface.js'], ROOT_DIR, 'AGENT-INTERFACE-SYNC');
    await runCommand('node', ['scripts/sync-tool-interface.js'], ROOT_DIR, 'TOOL-INTERFACE-SYNC');
    await runCommand('node', ['scripts/sync-task-interface.js'], ROOT_DIR, 'TASK-INTERFACE-SYNC');

    // Build packages (reduced verbosity)
    log('📦 Building packages...', colors.yellow);
    await runCommand('npm', ['run', 'build', '--workspace=@aglit-ai/types'], ROOT_DIR, 'TYPES-BUILD');
    await runCommand('npm', ['run', 'build', '--workspace=@aglit-ai/crypto'], ROOT_DIR, 'CRYPTO-BUILD');

    log('🔧 Verifying native dependencies...', colors.yellow);
    await runCommand('node', ['scripts/rebuild-native.js'], ROOT_DIR, 'ELECTRON-REBUILD');

    // Start watchers with dependency order
    log('🎯 Starting development watchers...', colors.yellow);
    const watchers = [];

    watchers.push(runCommandBackground('node', ['scripts/sync-agent-interface.js', '--watch'], ROOT_DIR, 'AGENT-INTERFACE-WATCH'));
    watchers.push(runCommandBackground('node', ['scripts/sync-tool-interface.js', '--watch'], ROOT_DIR, 'TOOL-INTERFACE-WATCH'));
    watchers.push(runCommandBackground('node', ['scripts/sync-task-interface.js', '--watch'], ROOT_DIR, 'TASK-INTERFACE-WATCH'));

    // Start watchers with reduced startup logging
    watchers.push(runCommandBackground('npm', ['run', 'watch', '--workspace=@aglit-ai/types'], ROOT_DIR, 'TYPES-WATCH'));
    await new Promise(resolve => setTimeout(resolve, 2000));

    watchers.push(runCommandBackground('npm', ['run', 'watch', '--workspace=@aglit-ai/crypto'], ROOT_DIR, 'CRYPTO-WATCH'));
    await new Promise(resolve => setTimeout(resolve, 2000));

    ensureCliEmitReadiness();
    ensureApiEmitReadiness();
    await runCommand('npx', ['--yes', 'tsc', '-p', './cli/tsconfig.json'], DESKTOP_APP_DIR, 'CLI-BUILD');
    await runCommand('npx', ['--yes', 'tsc', '-p', './api/tsconfig.json'], DESKTOP_APP_DIR, 'API-BUILD');

    watchers.push(
      runCommandBackground(
        'npx',
        ['--yes', 'tsc', '-p', './api/tsconfig.json', '--watch'],
        DESKTOP_APP_DIR,
        'API-WATCH',
        { failOnExit: true }
      )
    );
    await new Promise(resolve => setTimeout(resolve, 2000));

    watchers.push(runCommandBackground('npm', ['run', 'dev:electron', '--workspace=@aglit-ai/desktop-app'], ROOT_DIR, 'DESKTOP-ELECTRON'));

    // Wait for backend API (port 49117) before starting UI server
    await new Promise(resolve => setTimeout(resolve, 3000));

    watchers.push(runCommandBackground('npm', ['run', 'dev:web', '--workspace=@aglit-ai/desktop-app'], ROOT_DIR, 'DESKTOP-UI'));
    watchers.push(
      runCommandBackground(
        'npm',
        ['run', 'dev:public-chat', '--workspace=@aglit-ai/desktop-app'],
        ROOT_DIR,
        'PUBLIC-CHAT-BUILD'
      )
    );
    watchers.push(
      runCommandBackground(
        'npx',
        ['--yes', 'tsc', '-p', './tsconfig.json', '--watch'],
        DESKTOP_APP_DIR,
        'DESKTOP-TSC',
        { failOnExit: true }
      )
    );
    watchers.push(
      runCommandBackground(
        'npx',
        ['--yes', 'tsc', '-p', './cli/tsconfig.json', '--watch'],
        DESKTOP_APP_DIR,
        'CLI-DEV',
        { failOnExit: true }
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
