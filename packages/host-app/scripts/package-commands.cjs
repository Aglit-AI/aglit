#!/usr/bin/env node
'use strict';
// Customer host installers use the existing native packager and verified publisher.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const state = path.join(root, '.deploy-state/host-app-package.json');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const platform = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : null;
function main() {
  const args = process.argv.slice(2).filter(arg => arg !== '--');
  if (args.includes('--help')) {
    console.log('build: signed native customer installers at the current version; deploy: publish that successful build through the verified GitHub workflow. Requires the existing customer baseline, factory/restore and signer inputs. No version bump.');
    return;
  }
  if (!platform || args.length !== 1 || !['build', 'deploy'].includes(args[0])) throw Error('Use build or deploy on the native Mac ARM64 or Windows x64 builder.');
  const version = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'))).version;
  if (args[0] === 'build') {
    fs.rmSync(state, { force: true });
    const directory = require('../../../scripts/deploy/build-github-package.cjs').build('host-app', platform);
    fs.mkdirSync(path.dirname(state), { recursive: true });
    fs.writeFileSync(state, JSON.stringify({ source: git('rev-parse', 'HEAD'), version, platform, directory }) + '\n', { mode: 0o600 });
    console.log(`Built host-app ${version}: ${directory}`);
    return;
  }
  if (!fs.existsSync(state)) throw Error('Run pnpm run build first in this checkout.');
  const built = JSON.parse(fs.readFileSync(state, 'utf8'));
  if (built.source !== git('rev-parse', 'HEAD') || built.version !== version || built.platform !== platform || !path.isAbsolute(built.directory)) throw Error('The selected source/version/platform changed; run pnpm run build again.');
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/deploy/github-package-release.cjs'), 'host-app', '--platform', platform, '--release-dir', built.directory, '--source', built.source, '--version', version], { cwd: root, stdio: 'inherit', env: process.env });
  if (result.error || result.status !== 0) throw Error(`Host publication failed (${result.status ?? 'start failure'})`);
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
