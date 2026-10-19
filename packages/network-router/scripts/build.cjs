#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const files = [
  ['router/gl-sft1200/aglit-wwan-watchdog', 'usr/sbin/aglit-wwan-watchdog'],
  ['router/gl-sft1200/init.d/aglit-wwan-watchdog', 'etc/init.d/aglit-wwan-watchdog'],
];
for (const [source] of files) execFileSync('sh', ['-n', path.join(root, source)], { stdio: 'inherit' });
for (const [source, target] of files) {
  const output = path.join(root, 'dist', target);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.copyFileSync(path.join(root, source), output);
  fs.chmodSync(output, 0o755);
}
console.log('Router install tree built in dist/');
