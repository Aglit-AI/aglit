#!/usr/bin/env node
'use strict';
// Run only after the owner reviews actual Windows Download/install/account/browser evidence.
// This publishes the shared unsigned customer NSIS installer, never a fleet ZIP.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { stageR2CustomerWindowsRelease } = require('./desktop-release-storage.cjs');

const optionNames = new Set(['release-dir', 'source', 'version', 'installer-sha256',
  'allow-unsigned-windows', 'native-acceptance', 'publish']);
function parseWindowsPublishOptions(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const name = argument.startsWith('--') ? argument.slice(2) : '';
    if (!optionNames.has(name) || Object.hasOwn(options, name)) throw new Error('Unknown or duplicate Windows publish option');
    if (name === 'allow-unsigned-windows') options[name] = true;
    else {
      const value = argv[++index];
      if (!value || value.startsWith('--')) throw new Error('Windows publish option value required');
      options[name] = value;
    }
  }
  return options;
}

async function publishCustomerWindows(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(name => !optionNames.has(name)) ||
      options.publish !== 'customer-r2' || options['allow-unsigned-windows'] !== true ||
      options['native-acceptance'] !== 'reviewed-customer-e2e')
    throw new Error('Explicit customer publication, unsigned Windows policy and reviewed native acceptance required');
  for (const name of ['release-dir', 'source', 'version', 'installer-sha256']) {
    if (typeof options[name] !== 'string' || !options[name]) throw new Error('Required Windows customer publish option');
  }
  const staged = await stageR2CustomerWindowsRelease({ releaseDir: options['release-dir'],
    sourceCommit: options.source, version: options.version, installerSha256: options['installer-sha256'],
    allowUnsignedWindows: true });
  return staged.publish({ nativeAcceptance: options['native-acceptance'] });
}

if (require.main === module) {
  Promise.resolve().then(async () => {
    const options = parseWindowsPublishOptions(process.argv.slice(2));
    if (!process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID) {
      const wrapped = spawnSync(process.execPath, [path.join(__dirname, 'with-heavy-deploy-lease.js'),
        '--label', 'customer-windows-installer-publish', '--wait-ms', '60000', '--',
        process.execPath, __filename, ...process.argv.slice(2)], { stdio: 'inherit' });
      process.exitCode = wrapped.status ?? 1;
      return;
    }
    const receipt = await publishCustomerWindows(options);
    console.log(JSON.stringify(receipt, null, 2));
  }).catch(() => {
    console.error('Customer Windows publication rejected. Preserve staged artifacts and inspect the closed release evidence.');
    process.exitCode = 1;
  });
}

module.exports = { publishCustomerWindows, parseWindowsPublishOptions };
