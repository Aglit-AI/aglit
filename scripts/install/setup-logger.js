#!/usr/bin/env node

/**
 * Logger Setup for Development
 *
 * Configures Pino logger with automatic log rotation, cleanup,
 * and package identification for each development process.
 */

const pino = require('pino');
const path = require('path');
const fs = require('fs');

function createLogger(packageName) {
  // Auto-detect package name if not provided
  if (!packageName) {
    const cwd = process.cwd();
    if (cwd.includes('/web-app')) packageName = 'web-app';
    else if (cwd.includes('/desktop-app')) packageName = 'desktop-app';
    else if (cwd.includes('/api')) packageName = 'api';
    else if (cwd.includes('/cli')) packageName = 'cli';
    else if (cwd.includes('/types')) packageName = 'types';
    else if (cwd.includes('dev-watch')) packageName = 'dev-watch';
    else packageName = path.basename(cwd);
  }

  const logDir = path.join(process.cwd().includes('/packages/') ? '../../logs' : './logs', packageName);
  const logFile = path.join(logDir, 'app.log');

  // Ensure log directory exists
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }

  // Simple rotation: if current log > 10MB, rotate it before starting
  try {
    const stats = fs.statSync(logFile);
    if (stats.size > 10 * 1024 * 1024) { // 10MB
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const rotatedFile = path.join(logDir, `app.log.${timestamp}`);
      fs.renameSync(logFile, rotatedFile);
      console.log(`📁 Rotated log: ${rotatedFile}`);
    }
  } catch (err) {
    // File doesn't exist yet, which is fine
  }

  // Create a simplified logger that reduces noise
  const logLevel = process.env.LOG_LEVEL || 'warn'; // Default to warn to reduce noise

  return pino({
    name: packageName,
    level: logLevel,
  }, pino.transport({
    targets: [
      {
        // Pretty console output for development - only show important messages
        target: 'pino-pretty',
        level: logLevel,
        options: {
          colorize: true,
          translateTime: 'HH:MM:ss',
          ignore: 'pid,hostname,name',
          messageFormat: '{msg}',
          hideObject: true,
        }
      },
      {
        // File logging - minimal JSON for errors and warnings only
        target: 'pino/file',
        level: 'warn',
        options: {
          destination: logFile,
        }
      }
    ]
  }));
}

module.exports = { createLogger };

// Allow direct usage: node scripts/install/setup-logger.js <package-name>
if (require.main === module) {
  const packageName = process.argv[2];
  const logger = createLogger(packageName);

  // Test the logger
  logger.info(`Logger initialized for package: ${packageName || 'auto-detected'}`);
  logger.debug('Debug logging enabled');
  logger.warn('Warning level logging');
  logger.error('Error level logging');

  console.log('\nLogger files will be created in:',
    path.join(process.cwd().includes('/packages/') ? '../../logs' : './logs', packageName || 'detected-package'));
}