#!/usr/bin/env node
'use strict';
// Run only after reviewed physical customer installation/security acceptance.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseOptions, packageCustomerMac } = require('./package-customer-mac.cjs');
const { stageR2CustomerRelease } = require('./desktop-release-storage.cjs');

async function publishCustomerMac(options) {
  const allowed = ['app', 'release-dir', 'source', 'version', 'publish'];
  if (Object.keys(options).some(name => !allowed.includes(name)) || options.publish !== 'customer-r2') throw new Error('Explicit --publish customer-r2 is required');
  for (const name of ['app', 'release-dir', 'source', 'version']) {
    if (typeof options[name] !== 'string' || !options[name]) throw new Error('Required option: --' + name);
  }
  await packageCustomerMac({ app: options.app, source: options.source, version: options.version, 'verify-only': true });
  const dmg = path.join(options['release-dir'], `Aglit.Customer-${options.version}-mac-arm64.dmg`);
  for (const [program, args] of [
    ['codesign', ['--verify', '--strict', dmg]],
    ['xcrun', ['stapler', 'validate', dmg]],
    ['spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', dmg]],
  ]) {
    const result = spawnSync(program, args, { encoding: 'utf8', timeout: 120000 });
    if (result.error || result.status !== 0) throw new Error('Customer installer verification failed: ' + program);
  }
  const staged = await stageR2CustomerRelease({ releaseDir: options['release-dir'], sourceCommit: options.source, version: options.version });
  return await staged.publish();
}

if (require.main === module) {
  if (!process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID) {
    const result = spawnSync(process.execPath, [path.join(__dirname, 'with-heavy-deploy-lease.js'), '--label', 'customer-installer-publish', '--wait-ms', '60000', '--', process.execPath, __filename, ...process.argv.slice(2)], { stdio: 'inherit' });
    process.exitCode = result.status ?? 1;
  } else {
    publishCustomerMac(parseOptions(process.argv.slice(2)))
      .then(receipt => console.log(JSON.stringify(receipt, null, 2)))
      .catch(error => { console.error(error.message); process.exitCode = 1; });
  }
}
module.exports = { publishCustomerMac };