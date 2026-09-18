#!/usr/bin/env node
// All package checks share the finite-work lease used by commit/build checks.
const { spawn } = require('node:child_process');
const path = require('node:path');

const args = process.argv.slice(2);
if (args.some(arg => arg === '--watch' || arg === '-w')) {
  console.error('Use the explicit type-check:watch command for continuous checking.');
  process.exit(2);
}
const child = spawn(
  process.execPath,
  [
    path.join(__dirname, 'low-resource-run.js'),
    '--',
    process.execPath,
    require.resolve('typescript/bin/tsc'),
    '--noEmit',
    '--incremental',
    ...args,
  ],
  { stdio: 'inherit', env: process.env }
);
child.on('error', error => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
