'use strict';
// Every supported target enters its existing artifact/privacy admission path.
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const [target, ...args] = process.argv.slice(2).filter(value => value !== '--');
if (!['cli', 'desktop-app', 'host-app'].includes(target)) {
  console.error('Usage: pnpm run release <cli|desktop-app|host-app> [release options]. CLI: --check inspects without publishing; native targets require their saved build options.');
  process.exitCode = 2;
} else {
  const command = target === 'cli' ? ['npm-package-release.cjs', ...args] : ['github-package-release.cjs', target, ...args];
  const result = spawnSync(process.execPath, [path.join(__dirname, command[0]), ...command.slice(1)], {stdio: 'inherit', shell: false});
  process.exitCode = result.error || result.signal ? 1 : result.status;
}
