#!/usr/bin/env node

/**
 * Logger Setup for Development
 *
 * Configures Pino logger with automatic log rotation, cleanup,
 * and package identification for each development process.
 */

const pino = require('pino');
const path = require('path');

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

  return pino({
    name: packageName,
    level: process.env.LOG_LEVEL || 'info',
  }, pino.transport({
    targets: [
      {
        // Pretty console output for development
        target: 'pino-pretty',
        level: 'info',
        options: {
          colorize: true,
          translateTime: 'HH:MM:ss',
          ignore: 'pid,hostname',
          messageFormat: '[{name}] {msg}',
        }
      },
      {
        // File logging with rotation
        target: 'pino-roll',
        level: 'debug',
        options: {
          file: path.join(logDir, 'app.log'),
          frequency: 'daily',   // Rotate daily
          size: '10m',          // Rotate at 10MB
          mkdir: true,          // Create directory if missing
        }
      }
    ]
  }));
}

module.exports = { createLogger };

// Allow direct usage: node scripts/setup-logger.js <package-name>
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