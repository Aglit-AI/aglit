#!/usr/bin/env node

const fs = require('fs');
const { writeFileIfChanged } = require('./write-file-if-changed');
const path = require('path');

const rootDir = path.resolve(__dirname, '..', '..');
const sourcePath = path.join(rootDir, 'packages/types/src/task-interface-reference.ts');
const targets = [
  path.join(rootDir, 'packages/desktop-app/src/generated/task-interface-reference.ts'),
  path.join(rootDir, 'packages/desktop-app/api/src/generated/task-interface-reference.ts')
];

const writeModule = () => {
  if (!fs.existsSync(sourcePath)) {
    console.error('[task-interface-sync] Source file missing:', sourcePath);
    return;
  }

  const source = fs.readFileSync(sourcePath, 'utf-8');
  const payload = `export const TASK_INTERFACE_REFERENCE = ${JSON.stringify(source)};\n`;

  targets.forEach(target => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeFileIfChanged(target, payload, 'utf-8');
  });

  console.log('[task-interface-sync] Updated reference module.');
};

const run = () => {
  writeModule();

  if (process.argv.includes('--watch')) {
    console.log('[task-interface-sync] Watching for changes...');
    let timeout = null;
    const debouncedSync = () => {
      clearTimeout(timeout);
      timeout = setTimeout(writeModule, 50);
    };

    fs.watch(sourcePath, debouncedSync);
  }
};

run();
