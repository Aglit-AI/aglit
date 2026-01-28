#!/usr/bin/env node

const { spawn } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..');
const isWin = process.platform === 'win32';

const command = isWin ? 'node' : 'sh';
const args = isWin ? [path.join('scripts', 'dev-watch.js')] : [path.join('scripts', 'dev-tmux.sh')];

const child = spawn(command, args, {
  cwd: root,
  stdio: 'inherit',
  shell: isWin,
});

child.on('exit', code => {
  process.exit(code ?? 1);
});
