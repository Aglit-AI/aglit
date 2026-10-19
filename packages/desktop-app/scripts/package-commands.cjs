#!/usr/bin/env node
'use strict';
// Package-owned entrypoint: compile/package once, then publish or install those bytes.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const state = path.join(root, '.deploy-state/desktop-app-package.json');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const platform = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : null;
const manifest = () => JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json')));
function run(script, args) {
  const result = spawnSync(process.execPath, [path.join(root, script), ...args], { cwd: root, stdio: 'inherit', env: process.env });
  if (result.error || result.status !== 0) throw Error(`Package command failed: ${script} (${result.status ?? 'start failure'})`);
}
async function main() {
  const [action, ...args] = process.argv.slice(2).filter(arg => arg !== '--');
  if (args.includes('--help') || action === '--help') {
    console.log('build: signed native installers at the current version; deploy: publish the last successful build through the verified GitHub release workflow. deploy:milly/agle/team: install its ZIP on registered same-platform employee VMs. Team is the enabled collaboration group for this native platform only; queue Mac and Windows targets separately for the full team. No version bump. Run on the native Mac ARM64 or Windows x64 builder, in the same persistent checkout for build and deploy.');
    return;
  }
  if (!platform || !['build', 'deploy', 'milly', 'agle', 'team'].includes(action) || args.length) throw Error('Use build, deploy, milly, agle or team without extra arguments; package version and native platform select the artifact.');
  if (action === 'build') {
    fs.rmSync(state, { force: true });
    const directory = require('../../../scripts/deploy/build-github-package.cjs').build('desktop-app', platform);
    const value = { source: git('rev-parse', 'HEAD'), version: manifest().version, platform, directory };
    fs.mkdirSync(path.dirname(state), { recursive: true });
    fs.writeFileSync(state, JSON.stringify(value) + '\n', { mode: 0o600 });
    console.log(`Built desktop-app ${value.version}: ${directory}`);
    return;
  }
  if (!fs.existsSync(state)) throw Error('Run pnpm run build first in this checkout.');
  const built = JSON.parse(fs.readFileSync(state, 'utf8'));
  if (built.source !== git('rev-parse', 'HEAD') || built.version !== manifest().version || built.platform !== platform || !path.isAbsolute(built.directory)) throw Error('The selected source/version/platform changed; run pnpm run build again.');
  if (action === 'deploy') {
    run('scripts/deploy/github-package-release.cjs', ['desktop-app', '--platform', platform, '--release-dir', built.directory, '--source', built.source, '--version', built.version]);
    return;
  }
  const registry = JSON.parse(fs.readFileSync(path.join(root, 'packages/pipeline-app/data/managed-device-registry.json')));
  const selected = registry.filter(device => action === 'team' ? device.tags?.includes('collaboration') && device.platform === platform : device.deviceName?.toLowerCase() === action);
  if (!selected.length || selected.some(device => !device.rolloutEnabled || device.runtimeTarget === 'host' || !device.vmName || device.platform !== platform || !/^[a-f0-9]{16}$/.test(device.deviceId))) throw Error('Stage requires enabled registered VMs matching the built platform.');
  const names = require('../../../scripts/deploy/github-package-contract.cjs').assetNames(built.version, platform);
  const archive = path.join(built.directory, names.find(name => name.endsWith('.zip')));
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(archive)) hash.update(chunk);
  run('packages/desktop-app/scripts/deploy.js', ['--managed-rollout', '--managed-release-archive', archive, '--managed-release-sha256', hash.digest('hex'), '--managed-release-source', built.source, '--os', platform, ...(platform === 'mac' ? ['--managed-release-signed-mac-vm'] : []), ...selected.flatMap(device => ['--managed-device', device.deviceId])]);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
