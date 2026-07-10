#!/usr/bin/env node

const { spawn, spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..');
const devEnv = { ...process.env };
delete devEnv.AGLIT_SUPERVISED_GENERATION;
delete devEnv.AGLIT_DEPLOY_GENERATION_ID;
delete devEnv.AGLIT_MANAGED_GENERATION_NICE;

spawnSync(process.execPath, [path.join('scripts', 'dev', 'run-lean-vm-preflight.js')], {
  cwd: root,
  stdio: 'inherit',
  env: devEnv,
});
process.env.AGLIT_LEAN_VM_PREFLIGHT_DONE = '1';
devEnv.AGLIT_LEAN_VM_PREFLIGHT_DONE = '1';

const child = spawn('node', [path.join('scripts', 'dev', 'dev-watch.js')], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...devEnv,
    NODE_ENV: 'development',
    AGLIT_DEV_DESKTOP_ONLY: '1',
    AGLIT_DEV_LOG_DIR:
      process.env.AGLIT_DEV_LOG_DIR || path.join('/tmp', 'aglit-dev-desktop-only-logs'),
  },
});

child.on('exit', code => {
  process.exit(code ?? 1);
});
