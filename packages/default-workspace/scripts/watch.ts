#!/usr/bin/env node
/**
 * Watch Script for Published Agents
 *
 * Watches for file changes and automatically rebuilds + deploys to local KV.
 *
 * Usage:
 *   pnpm run dev
 *
 * This script:
 *   1. Does an initial build and deploy
 *   2. Watches src/ for changes
 *   3. Rebuilds TypeScript and redeploys on file changes
 *   4. Debounces rapid changes to avoid multiple deploys
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { watch } from 'chokidar';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const srcDir = path.join(rootDir, '../root-workspace/src');
const typesDir = path.resolve(rootDir, '../types/src');

// Debounce delay in ms
const DEBOUNCE_DELAY = 500;

let debounceTimer: NodeJS.Timeout | null = null;
let isBuilding = false;
let typesDirty = true;

/**
 * Run a command and return a promise
 */
function runCommand(command: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, {
      cwd,
      stdio: 'inherit',
      shell: true,
    });

    proc.on('close', code => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Command failed with code ${code}`));
      }
    });

    proc.on('error', reject);
  });
}

/**
 * Build and deploy
 */
async function buildAndDeploy(): Promise<void> {
  if (isBuilding) {
    console.log('⏳ Build already in progress, skipping...');
    return;
  }

  isBuilding = true;
  const startTime = Date.now();

  try {
    console.log('\n🔨 Building...');

    if (typesDirty) {
      // Build types first (dependency)
      await runCommand('pnpm', ['run', 'build'], path.resolve(rootDir, '../types'));
    } else {
      console.log('✅ Types unchanged, skipping types build.');
    }

    // Build default-workspace into dist-dev for local development.
    await runCommand('pnpm', ['run', 'build:dev'], rootDir);

    console.log('📦 Deploying to local KV...');

    // Deploy to local
    await runCommand('pnpm', ['run', 'deploy:dev'], rootDir);

    const elapsed = Date.now() - startTime;
    console.log(`✅ Done in ${elapsed}ms`);
    console.log('👀 Watching for changes...\n');
    typesDirty = false;
  } catch (error) {
    console.error('❌ Build/deploy failed:', error);
  } finally {
    isBuilding = false;
  }
}

/**
 * Debounced build and deploy
 */
function debouncedBuildAndDeploy(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }

  debounceTimer = setTimeout(() => {
    buildAndDeploy();
  }, DEBOUNCE_DELAY);
}

/**
 * Main function
 */
async function main(): Promise<void> {
  console.log('🚀 Published Agents Dev Server');
  console.log(`   Watching: ${srcDir}`);
  console.log(`   Also watching: ${typesDir}`);
  console.log('');

  // Initial build and deploy
  await buildAndDeploy();

  // Watch for changes
  const watcher = watch([`${srcDir}/**/*.ts`, `${typesDir}/**/*.ts`], {
    persistent: true,
    ignoreInitial: true,
    ignored: [path.join(typesDir, 'generated/**')],
    awaitWriteFinish: {
      stabilityThreshold: 100,
      pollInterval: 100,
    },
  });

  watcher.on('change', filePath => {
    const relativePath = path.relative(rootDir, filePath);
    console.log(`📝 Changed: ${relativePath}`);
    if (filePath.startsWith(typesDir)) {
      typesDirty = true;
    }
    debouncedBuildAndDeploy();
  });

  watcher.on('add', filePath => {
    const relativePath = path.relative(rootDir, filePath);
    console.log(`➕ Added: ${relativePath}`);
    if (filePath.startsWith(typesDir)) {
      typesDirty = true;
    }
    debouncedBuildAndDeploy();
  });

  watcher.on('unlink', filePath => {
    const relativePath = path.relative(rootDir, filePath);
    console.log(`➖ Removed: ${relativePath}`);
    if (filePath.startsWith(typesDir)) {
      typesDirty = true;
    }
    debouncedBuildAndDeploy();
  });

  watcher.on('error', error => {
    console.error('Watcher error:', error);
  });

  // Handle graceful shutdown
  process.on('SIGINT', () => {
    console.log('\n👋 Shutting down...');
    watcher.close();
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    console.log('\n👋 Shutting down...');
    watcher.close();
    process.exit(0);
  });
}

main().catch(error => {
  console.error('❌ Watch script failed:', error);
  process.exit(1);
});
