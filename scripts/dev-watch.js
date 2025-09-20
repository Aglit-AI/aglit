#!/usr/bin/env node

/**
 * Development Watch Script
 *
 * This script orchestrates the development watch process with proper dependency management:
 * 1. First builds types package (foundation dependency)
 * 2. Then builds API package (depends on types)
 * 3. Finally starts all watchers with dependency chain management
 */

const { spawn } = require('child_process');
const path = require('path');
const { createLogger } = require('./setup-logger');

const ROOT_DIR = path.join(__dirname, '..');
const logger = createLogger('dev-watch');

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

function log(message, color = colors.reset) {
  const plainMessage = message.replace(/\x1b\[[0-9;]*m/g, ''); // Strip colors for logger
  console.log(`${color}${message}${colors.reset}`);
  logger.info(plainMessage);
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
      // Only show non-verbose output
      if (!output.includes('Watching for file changes') && !output.includes('Compilation complete')) {
        console.log(`${colors.cyan}[${label}]${colors.reset} ${output.trim()}`);
        logger.info(`[${label}] ${output.trim()}`);
      }
    });

    process.stderr.on('data', (data) => {
      const output = data.toString();
      stderr += output;
      console.error(`${colors.red}[${label}]${colors.reset} ${output.trim()}`);
      logger.error(`[${label}] ${output.trim()}`);
    });

    process.on('close', (code) => {
      if (code === 0) {
        log(`[${label}] Completed successfully`, colors.green);
        resolve({ stdout, stderr, code });
      } else {
        log(`[${label}] Failed with code ${code}`, colors.red);
        reject(new Error(`Process failed with code ${code}`));
      }
    });

    process.on('error', (error) => {
      log(`[${label}] Error: ${error.message}`, colors.red);
      reject(error);
    });
  });
}

function runCommandBackground(command, args, cwd = ROOT_DIR, label = '') {
  log(`${colors.blue}[${label}]${colors.reset} Starting background: ${command} ${args.join(' ')}`, colors.dim);

  const process = spawn(command, args, {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: true
  });

  process.stdout.on('data', (data) => {
    const lines = data.toString().split(/\r?\n/);
    lines.forEach(line => {
      const trimmed = line.trimEnd();
      if (trimmed.length > 0) {
        console.log(`${colors.cyan}[${label}]${colors.reset} ${trimmed}`);
        logger.info(`[${label}] ${trimmed}`);
      }
    });
  });

  process.stderr.on('data', (data) => {
    const output = data.toString();
    console.error(`${colors.red}[${label}]${colors.reset} ${output.trim()}`);
    logger.error(`[${label}] ${output.trim()}`);
  });

  process.on('close', (code) => {
    log(`[${label}] Process exited with code ${code}`, code === 0 ? colors.green : colors.red);
  });

  return process;
}

async function main() {
  log('🚀 Starting Development Watch with Dependency Management', colors.bright);

  try {
    // Step 1: Initial build of types package (foundation)
    log('\n📦 Step 1: Building types package...', colors.yellow);
    await runCommand('npm', ['run', 'build', '--workspace=@aglit-ai/types'], ROOT_DIR, 'TYPES-BUILD');

    // Step 2: Initial build of crypto package (depends on types)
    log('\n🔐 Step 2: Building crypto package...', colors.yellow);
    await runCommand('npm', ['run', 'build', '--workspace=@aglit-ai/crypto'], ROOT_DIR, 'CRYPTO-BUILD');

    // Step 3: Initial build of API package (depends on types and crypto)
    log('\n🔧 Step 3: Building API package...', colors.yellow);
    await runCommand('npm', ['run', 'build', '--workspace=@aglit-ai/api'], ROOT_DIR, 'API-BUILD');

    log('\n🎯 Step 4: Starting watchers...', colors.yellow);

    // Step 3: Start watchers with dependency order
    const watchers = [];

    // Types watcher (foundation - must be first)
    log('Starting types watcher...', colors.green);
    watchers.push(runCommandBackground('npm', ['run', 'watch', '--workspace=@aglit-ai/types'], ROOT_DIR, 'TYPES-WATCH'));

    // Wait a bit for types watcher to start
    await new Promise(resolve => setTimeout(resolve, 2000));

    // Crypto watcher (depends on types)
    log('Starting crypto watcher...', colors.green);
    watchers.push(runCommandBackground('npm', ['run', 'watch', '--workspace=@aglit-ai/crypto'], ROOT_DIR, 'CRYPTO-WATCH'));

    // Wait a bit for crypto watcher to start
    await new Promise(resolve => setTimeout(resolve, 2000));

    // API watcher (depends on types and crypto)
    log('Starting API watcher...', colors.green);
    watchers.push(runCommandBackground('npm', ['run', 'build:watch', '--workspace=@aglit-ai/api'], ROOT_DIR, 'API-WATCH'));

    // Wait a bit for API watcher to start
    await new Promise(resolve => setTimeout(resolve, 2000));

    // Desktop app (depends on API and types)
    log('Starting desktop app...', colors.green);
    watchers.push(runCommandBackground('npm', ['run', 'dev', '--workspace=@aglit-ai/desktop-app'], ROOT_DIR, 'DESKTOP-DEV'));

    // Web app (depends on types)
    log('Starting web app...', colors.green);
    watchers.push(runCommandBackground('npm', ['run', 'dev', '--workspace=@aglit-ai/web-app'], ROOT_DIR, 'WEB-DEV'));

    // CLI app (depends on types)
    log('Starting CLI app...', colors.green);
    watchers.push(runCommandBackground('npm', ['run', 'dev', '--workspace=@aglit-ai/cli'], ROOT_DIR, 'CLI-DEV'));

    log('\n✅ All watchers started successfully!', colors.bright);
    log('🔍 Monitoring file changes across all packages...', colors.cyan);
    log('💡 Press Ctrl+C to stop all watchers', colors.dim);

    // Keep the script running and handle graceful shutdown
    process.on('SIGINT', () => {
      log('\n🛑 Shutting down all watchers...', colors.yellow);
      watchers.forEach((watcher, index) => {
        try {
          watcher.kill('SIGTERM');
          log(`Stopped watcher ${index + 1}`, colors.dim);
        } catch (error) {
          log(`Error stopping watcher ${index + 1}: ${error.message}`, colors.red);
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
