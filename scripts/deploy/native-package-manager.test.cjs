const { test } = require('node:test');
const assert = require('node:assert/strict');
const { nativePackageManager } = require('./native-package-manager.cjs');

test('Windows package managers run Node CLI files with literal path arguments', () => {
  const nodeExecutable = 'C:\\Program Files\\nodejs\\node.exe';
  for (const [name, cli] of [
    ['npm', 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js'],
    ['pnpm', 'D:\\Build $(literal)\\node_modules\\corepack\\dist\\pnpm.js'],
  ]) {
    assert.deepEqual(nativePackageManager(name, { platform: 'win32', nodeExecutable, env: {},
      findShims: () => ['D:\\Build $(literal)\\pnpm.cmd'], exists: file => file === cli }),
      { executable: nodeExecutable, args: [cli] });
  }
});
test('missing Windows CLI fails explicitly; other platforms retain native executables', () => {
  assert.throws(() => nativePackageManager('pnpm', { platform: 'win32', env: {}, exists: () => false,
    findShims: () => [] }), /Cannot locate/);
  assert.deepEqual(nativePackageManager('npm', { platform: 'darwin' }), { executable: 'npm', args: [] });
});
