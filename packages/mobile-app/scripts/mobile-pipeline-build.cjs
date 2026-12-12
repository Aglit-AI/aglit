'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');
const {validateContext} = require('./mobile-staging-pipeline.cjs');

const root = path.resolve(__dirname, '../../..');

function run(script, args) {
  const child = spawnSync(process.execPath, [script, ...args], {cwd: root, stdio: 'inherit'});
  if (child.error) throw child.error;
  if (child.status !== 0) throw Object.assign(Error('Mobile build step failed: ' + path.basename(script)), {
    exitCode: child.status === 75 ? 75 : 1,
  });
}

async function main(platform, channel = 'all') {
  if (process.platform !== 'darwin' || !['ios', 'android'].includes(platform) ||
      !['all', 'staging', 'production'].includes(channel)) {
    throw Error('Use the original macOS Pipeline runner for iOS or Android');
  }
  const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8', timeout: 20000}).trim();
  const context = validateContext(process.env, git('rev-parse', 'HEAD'));
  if (process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT !== context.source ||
      git('status', '--porcelain', '--untracked-files=no')) {
    throw Error('Exact admitted mobile release source required');
  }

  const pool = 'staging-' + platform;
  if (!process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID) {
    if (channel !== 'production') require('./mobile-preparation-lifecycle.cjs').createLifecycle().retire(pool);
    const disk = require('../../../scripts/deploy/heavy-deploy-lease-disk-admission.cjs');
    run(path.join(root, 'scripts/deploy/with-heavy-deploy-lease.js'), [
      '--label', 'mobile-pipeline-' + platform,
      ...(platform === 'android' ? ['--disk-allowance-bytes', String(
        channel === 'staging' ? disk.ANDROID_ALLOWANCE_BYTES : disk.ANDROID_BUNDLE_ALLOWANCE_BYTES
      )] : []),
      '--', process.execPath, __filename, platform, channel,
    ]);
    return;
  }

  // The staging builder may change its process environment. Keep the two
  // signing identities and their release commands in separate processes.
  if (channel !== 'production') {
    if (platform === 'ios') {
      run(path.join(__dirname, 'mobile-staging-pipeline.cjs'), ['build']);
    } else {
      await require('./mobile-staging-android-pipeline.cjs').build(context);
    }
  }
  if (channel !== 'staging') {
    run(path.join(__dirname, 'package-commands.cjs'), ['build', '--' + platform]);
  }
}

if (require.main === module) main(process.argv[2], process.argv[3]).catch(error => {
  // Keep the lease's waiting frame terminal for the native capacity check.
  if (error.exitCode !== 75) console.error(error.message);
  process.exitCode = error.exitCode || 1;
});
