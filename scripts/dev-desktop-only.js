#!/usr/bin/env node

const { spawn, spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..');

spawnSync(process.execPath, [path.join('scripts', 'dev', 'run-lean-vm-preflight.js')], {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
});
process.env.AGLIT_LEAN_VM_PREFLIGHT_DONE = '1';

const child = spawn('node', [path.join('scripts', 'dev', 'dev-watch.js')], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    AGLIT_DEV_DESKTOP_ONLY: '1',
    AGLIT_DEV_LOG_DIR:
      process.env.AGLIT_DEV_LOG_DIR || path.join('/tmp', 'aglit-dev-desktop-only-logs'),
  },
});

child.on('exit', code => {
  process.exit(code ?? 1);
});
