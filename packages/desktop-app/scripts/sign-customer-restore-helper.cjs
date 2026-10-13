'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');

// electron-builder 26.15.3 passes its complete SignOptions and per-file callback
// to mac.sign. Keep its signer/retry implementation, identity, keychain, runtime
// flags and all ordinary per-file options; change only the standalone VZ helper.
module.exports = async function signCustomerRestoreHelper(options) {
  const builderRequire = createRequire(require.resolve('electron-builder/package.json'));
  const { sign } = builderRequire('app-builder-lib/out/codeSign/macCodeSign');
  if (!options || typeof options.app !== 'string' || !path.isAbsolute(options.app) ||
      options.platform !== 'darwin' || !options.identity || typeof options.optionsForFile !== 'function') {
    throw new Error('Complete production Mac signing options required');
  }
  const app = fs.realpathSync(options.app);
  const helper = path.join(app, 'Contents/Resources/customer-restore-image');
  const stat = fs.lstatSync(helper);
  if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(helper) !== helper)
    throw new Error('Packaged restore helper must be a regular native file');
  const entitlements = path.join(__dirname, '../resources/entitlements.customer-restore.plist');
  const original = options.optionsForFile;
  let selected = false;
  await sign({ ...options, optionsForFile(file) {
    const existing = original(file);
    if (path.resolve(file) !== helper) return existing;
    selected = true;
    return { ...existing, entitlements };
  } });
  if (!selected) throw new Error('Restore helper was not included in production signing');
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', helper], { stdio: 'ignore', timeout: 30000 });
  const plist = execFileSync('/usr/bin/codesign', ['--display', '--entitlements', ':-', helper],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 });
  const actual = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'],
    { input: plist, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 10000 }));
  if (Object.keys(actual).join(',') !== 'com.apple.security.virtualization' ||
      actual['com.apple.security.virtualization'] !== true)
    throw new Error('Restore helper must carry exactly its required virtualization entitlement');
};
