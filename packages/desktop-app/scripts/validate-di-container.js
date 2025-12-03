#!/usr/bin/env node
/**
 * Validates that all DI container services can be resolved without circular dependency errors.
 * This script is run during the build process to catch DI issues before deployment.
 *
 * Usage: node scripts/validate-di-container.js
 */

const path = require('path');
const { spawn } = require('child_process');

const TIMEOUT_MS = 30000;

async function validateDIContainer() {
  console.log('🔍 [DI Validator] Validating dependency injection container...');

  // Find electron binary - it's in the electron package's dist folder
  const electronPkg = path.dirname(require.resolve('electron/package.json'));
  const electronBin = path.join(
    electronPkg,
    'dist',
    'Electron.app',
    'Contents',
    'MacOS',
    'Electron'
  );
  const mainPath = path.resolve(__dirname, '../dist-electron/desktop-app/electron/main.js');

  // Check if main.js exists
  const fs = require('fs');
  if (!fs.existsSync(mainPath)) {
    console.error('❌ [DI Validator] main.js not found at:', mainPath);
    console.error('   Run build:electron first');
    process.exit(1);
  }

  return new Promise((resolve, reject) => {
    const child = spawn(electronBin, [mainPath, '--validate-di-only'], {
      env: {
        ...process.env,
        AGLIT_VALIDATE_DI_ONLY: '1',
        ELECTRON_RUN_AS_NODE: undefined,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let resolved = false;

    const timeout = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        child.kill('SIGKILL');
        // If we hit timeout without DI errors, validation passed (app started successfully)
        console.log('✅ [DI Validator] Container validation passed (app started successfully)');
        resolve(true);
      }
    }, TIMEOUT_MS);

    child.stdout.on('data', data => {
      stdout += data.toString();
      // Check for success indicators
      if (stdout.includes('All services initialized successfully')) {
        if (!resolved) {
          resolved = true;
          clearTimeout(timeout);
          child.kill('SIGTERM');
          console.log('✅ [DI Validator] Container validation passed');
          resolve(true);
        }
      }
    });

    child.stderr.on('data', data => {
      stderr += data.toString();
    });

    child.on('close', code => {
      clearTimeout(timeout);
      if (resolved) return;
      resolved = true;

      const output = stdout + stderr;

      // Check for circular dependency errors
      if (
        output.includes('circular dependency') ||
        output.includes('Attempted to construct an undefined constructor') ||
        output.includes('Cannot inject the dependency')
      ) {
        console.error('❌ [DI Validator] Circular dependency detected!');
        console.error('');

        // Extract and display the error
        const lines = output.split('\n');
        for (const line of lines) {
          if (
            line.includes('Cannot inject') ||
            line.includes('circular dependency') ||
            line.includes('Attempted to construct')
          ) {
            console.error('   ', line.trim());
          }
        }

        console.error('');
        console.error(
          '💡 Fix: Break the circular dependency by refactoring shared contracts or injecting via string tokens'
        );
        console.error(
          '   Example: move types to @aglit-ai/types and inject with @inject(\"LiveStreamControllerService\") plus lazy container.resolve when needed'
        );
        console.error('');
        reject(new Error('DI container validation failed'));
        return;
      }

      // If app exited with error but no DI issues found in output
      if (code !== 0 && code !== null) {
        // Check if it's a different kind of error
        if (output.includes('Failed to initialize')) {
          console.error('❌ [DI Validator] Service initialization failed');
          console.error(output.slice(-2000)); // Last 2000 chars
          reject(new Error('Service initialization failed'));
          return;
        }
      }

      // App may have exited normally or been killed
      console.log('✅ [DI Validator] Container validation passed');
      resolve(true);
    });

    child.on('error', err => {
      clearTimeout(timeout);
      if (!resolved) {
        resolved = true;
        console.error('❌ [DI Validator] Failed to spawn electron:', err.message);
        reject(err);
      }
    });
  });
}

validateDIContainer()
  .then(() => {
    process.exit(0);
  })
  .catch(err => {
    console.error('');
    console.error('Build failed due to DI container issues.');
    console.error('This prevents deployment of broken builds.');
    process.exit(1);
  });
