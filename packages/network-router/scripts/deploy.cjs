#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--host' ||
    !/^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(args[1])) {
  throw new Error('Usage: pnpm run deploy -- --host user@router-host (explicit authorized router required)');
}
const root = path.resolve(__dirname, '..', 'dist');
const files = ['usr/sbin/aglit-wwan-watchdog', 'etc/init.d/aglit-wwan-watchdog'];
// Read both built files before making any remote change. Never build during deploy.
const inputs = files.map(file => fs.readFileSync(path.join(root, file)));
for (const [index, file] of files.entries()) {
  execFileSync('ssh', [args[1], `cat > /${file}.aglit-new && chmod 755 /${file}.aglit-new && mv /${file}.aglit-new /${file}`], {
    input: inputs[index], stdio: ['pipe', 'inherit', 'inherit'], timeout: 30000,
  });
}
execFileSync('ssh', [args[1], '/etc/init.d/aglit-wwan-watchdog enable && /etc/init.d/aglit-wwan-watchdog restart'], {
  stdio: 'inherit', timeout: 30000,
});
console.log('Router watchdog installed, enabled and restarted');
