#!/usr/bin/env node

/**
 * Build with Logging
 *
 * Runs npm build commands with full logging capture for debugging build issues
 */

const { spawn } = require('child_process');
const { createLogger } = require('./setup-logger');

const logger = createLogger('build');

function runBuildCommand(command, args, workspace = null) {
  return new Promise((resolve, reject) => {
    const fullArgs = workspace ? ['run', command, '--workspace=' + workspace] : ['run', command, '--workspaces'];
    const label = workspace ? workspace + '-' + command : 'all-' + command;

    logger.info(`Starting build: npm ${fullArgs.join(' ')}`);

    const childProcess = spawn('npm', fullArgs, {
      cwd: process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: true
    });

    let stdout = '';
    let stderr = '';

    childProcess.stdout.on('data', (data) => {
      const output = data.toString();
      stdout += output;
      // Log each line separately for better structure
      output.split('\n').forEach(line => {
        if (line.trim()) {
          console.log(`[${label}] ${line.trim()}`);
          logger.info(`[${label}] ${line.trim()}`);
        }
      });
    });

    childProcess.stderr.on('data', (data) => {
      const output = data.toString();
      stderr += output;
      output.split('\n').forEach(line => {
        if (line.trim()) {
          console.error(`[${label}] ${line.trim()}`);
          logger.error(`[${label}] ${line.trim()}`);
        }
      });
    });

    childProcess.on('close', (code) => {
      if (code === 0) {
        logger.info(`Build completed successfully: ${label}`);
        resolve({ stdout, stderr, code, label });
      } else {
        logger.error(`Build failed: ${label} (exit code ${code})`);
        reject(new Error(`Build failed: ${label} with code ${code}`));
      }
    });

    childProcess.on('error', (error) => {
      logger.error(`Build error: ${label} - ${error.message}`);
      reject(error);
    });
  });
}

async function main() {
  const command = process.argv[2] || 'build';
  const workspace = process.argv[3];

  const workspaceLabel = workspace ? ' for ' + workspace : ' (all workspaces)';
  logger.info(`🚀 Starting build process: ${command}${workspaceLabel}`);

  try {
    if (workspace) {
      // Single workspace build
      await runBuildCommand(command, [], workspace);
    } else {
      // All workspaces build
      await runBuildCommand(command, []);
    }

    logger.info('✅ All builds completed successfully');
  } catch (error) {
    logger.error(`❌ Build process failed: ${error.message}`);
    process.exit(1);
  }
}

// Handle graceful shutdown
process.on('SIGINT', () => {
  logger.info('🛑 Build process interrupted');
  process.exit(0);
});

if (require.main === module) {
  main();
}

module.exports = { runBuildCommand };
