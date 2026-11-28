#!/usr/bin/env node
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { controllerOutputRoot } = require('../../../scripts/deploy/controller-output-layout.cjs');

const repo = path.resolve(__dirname, '../../..');
function inheritsPipelineBuild() {
  // Report why a pipeline build did not inherit its leases; the fallback proof is far stricter.
  const not = reason => { if (process.env.AGLIT_PIPELINE_SOURCE !== undefined) console.error('[host-build] pipeline build lease not inherited: ' + reason); return false; };
  const lane = process.env.AGLIT_PIPELINE_BUILD_LANE || '.';
  const sourceMatches = path.resolve(lane, 'reusable-v1/source') === repo ||
    process.platform === 'win32' && process.arch === 'x64' && process.versions.node.split('.')[0] === '24' && path.basename(lane) === 'h' && path.resolve(lane, 's') === repo;
  if (process.env.AGLIT_LOW_RESOURCE_ALLOW_CONCURRENT !== '1') return not('concurrent build admission absent');
  if (process.env.AGLIT_PIPELINE_SOURCE !== repo) return not('pipeline source differs from this checkout');
  if (!sourceMatches) return not('build lane differs from this checkout');
  const root = process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT;
  const pid = Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID);
  if (!root || !Number.isInteger(pid) || pid < 1) return not('heavy build lease owner absent');
  try {
    const owner = JSON.parse(fs.readFileSync(path.join(root, 'build.lease/owner.json'), 'utf8'));
    // The pipeline's own host lease, or the native package builder's lease it takes for this build.
    if (owner.pid !== pid || owner.family !== 'build' ||
        !/^(?:pipeline-host-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|github-package-build)$/.test(owner.label)) return not('build lease owner differs');
    process.kill(pid, 0);
    return true;
  } catch { return not('build lease owner unavailable'); }
}
// The native package builder (build-github-package.cjs) compiles Host under its own
// github-package-build lease and release markers; on Windows that job does not
// carry the pipeline variables above. Its live lease owner is the admitted owner.
function inheritsPackageBuild() {
  if (process.env.AGLIT_GITHUB_RELEASE !== '1' || process.env.AGLIT_GITHUB_RELEASE_PACKAGE !== 'host-app') return false;
  const root = process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT;
  const pid = Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID);
  if (!root || !Number.isInteger(pid) || pid < 1) return false;
  try {
    const owner = JSON.parse(fs.readFileSync(path.join(root, 'build.lease/owner.json'), 'utf8'));
    if (owner.pid !== pid || owner.family !== 'build' || owner.label !== 'github-package-build') return false;
    process.kill(pid, 0);
    return true;
  } catch { return false; }
}
if (process.argv.length > 3 || !['darwin', 'win32'].includes(process.platform)) {
  console.error('Usage: build [absolute-output-directory] on macOS or Windows');
  process.exitCode = 1;
} else {
  const source = require('../../../scripts/deploy/package-build-receipt.cjs').sourceHead(repo,false);
  const buildRoot = controllerOutputRoot(repo,source);
  try { fs.mkdirSync(buildRoot, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const directory = fs.lstatSync(buildRoot);
  if (!directory.isDirectory() || directory.isSymbolicLink() ||
      fs.realpathSync(buildRoot) !== buildRoot ||
      (process.platform === 'darwin' && (directory.uid !== process.getuid() ||
        (directory.mode & 0o022)))) throw new Error('Owned canonical host build directory required');
  const output = process.argv[2] || path.join(buildRoot,'customer-controller-'+randomUUID());
  // The Windows native package job already wraps this process in both canonical queues.
  // Keep their actual owners visible to compile.cjs when it verifies the process ancestry.
  const packageBuild = inheritsPackageBuild();
  const inheritedPipeline = (process.platform !== 'win32' || !packageBuild) &&
    (packageBuild || inheritsPipelineBuild());
  const inheritedWindowsQueues = process.platform === 'win32' && !inheritedPipeline &&
    (process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID !== undefined ||
      ['AGLIT_LOW_RESOURCE_LEASE_HELD', 'AGLIT_LOW_RESOURCE_ACTIVE'].some(name =>
        process.env[name] !== undefined && process.env[name] !== '0'));
  if (inheritedWindowsQueues) {
    // A nested wrapper would be the nearest ancestor without owning these leases.
    // Prove the original canonical owners before compiling directly under them.
    require('../../../scripts/deploy/customer-controller-windows-custody.cjs').admitCanonicalWindowsQueues(repo);
  }
  const env = { ...process.env, NODE_ENV: 'production', AGLIT_LOW_RESOURCE_SERIALIZE: '1',
    AGLIT_LOW_RESOURCE_ALLOW_CONCURRENT: inheritedPipeline ? '1' : '0', AGLIT_LOW_RESOURCE_NICE: '19' };
  if (process.platform === 'win32' && inheritedPipeline) {
    // Windows native custody admits the actual standalone compiler queues.
    // The outer Pipeline lease is per job; acquire the distinct global and
    // finite leases here rather than presenting that outer lease as either.
    env.AGLIT_LOW_RESOURCE_ALLOW_CONCURRENT = '0';
    env.AGLIT_LOW_RESOURCE_LEASE_HELD = '0';
    delete env.AGLIT_LOW_RESOURCE_LOCK_ROOT;
    delete env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID;
    delete env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT;
    delete env.AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH;
  }
  const result = spawnSync(process.execPath, inheritedWindowsQueues ? [
    path.join(repo, 'packages/desktop-app/scripts/compile-store-controller.cjs'), output,
  ] : [
    path.join(repo, 'scripts/deploy/with-heavy-deploy-lease.js'),
    '--label', 'host-app-build', '--wait-ms', '1800000', '--',
    process.execPath, path.join(repo, 'scripts/dev/low-resource-run.js'), '--',
    process.execPath, path.join(repo, 'packages/desktop-app/scripts/compile-store-controller.cjs'), output,
  ], {
    cwd: repo,
    stdio: 'inherit',
    env,
  });
  if (result.error) console.error('Host build could not start its resource queues');
  process.exitCode = result.status ?? 1;
}
