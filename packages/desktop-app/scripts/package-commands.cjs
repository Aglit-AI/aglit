#!/usr/bin/env node
'use strict';
// Compile/package once, then publish those exact bytes through independent inspection.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { assetNames } = require('../../../scripts/deploy/github-package-contract.cjs');
const { execFileSync, spawnSync } = require('node:child_process');
const { packageVersion } = require('../../../scripts/deploy/package-release-version.cjs');
const root = path.resolve(__dirname, '../../..');
const state = path.join(root, '.deploy-state/desktop-app-package.json');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const platform = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : null;
function policy(value = 'signed') {
  if (!['signed', 'unsigned-user-accepted'].includes(value) || value !== 'signed' && platform !== 'win') throw Error('Unsigned policy is supported only for explicitly accepted Windows releases.');
  return value;
}
async function assets(directory, version) {
  const result = [];
  for (const name of assetNames(version, platform, 'desktop-app')) {
    const file = path.join(directory, name), info = fs.lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink()) throw Error('Native package asset must be a regular file.');
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    result.push({ name, size: info.size, sha256: hash.digest('hex') });
  }
  return result;
}
async function main() {
  const [action, ...args] = process.argv.slice(2).filter(arg => arg !== '--');
  if (args.includes('--help') || action === '--help') {
    console.log('build: signed native installers once; deploy: publish that exact saved build to public Aglit-AI/desktop-app-release and wait for independent inspection/publication verification. Required stages: deploy:canary, deploy:verify-canary, deploy, deploy:verify-production, without rebuilding. Verify stages require actual cohort/runtime/tool proof. Use deploy --channel canary|stable (default stable). No device rollout. CD uses the shared source-derived numeric version; manual builds retain the committed version. Set AGLIT_GITHUB_WINDOWS_SIGNING_POLICY=unsigned-user-accepted only for approved unsigned Windows builds. Native Mac ARM64 or Windows x64, same persistent clean checkout for build and deploy.');
    return;
  }
  if (!platform || !['build', 'deploy', 'verify-canary', 'verify-production'].includes(action) || !(args.length===0 || args.length===2 && args[0]==='--channel')) throw Error('Use build, deploy, verify-canary or verify-production with optional --channel canary|stable.');
  const verificationChannel=action==='verify-canary'?'canary':action==='verify-production'?'stable':null;
  const channel=args[1]??verificationChannel??'stable';
  if (!['canary','stable'].includes(channel) || verificationChannel && channel!==verificationChannel) throw Error('Use the required canary or stable verification channel.');
  const source = git('rev-parse', 'HEAD');
  if (action === 'build') {
    const continuous = process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT === source;
    const version = packageVersion(root, 'desktop-app', source, continuous);
    const windowsSigningPolicy = policy(process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY);
    if (process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY === 'signed') delete process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY;
    fs.rmSync(state, { force: true });
    const directory = require('../../../scripts/deploy/build-github-package.cjs').build('desktop-app', platform, windowsSigningPolicy);
    const value = { source, version, platform, directory, continuous, windowsSigningPolicy, assets: await assets(directory, version) };
    fs.mkdirSync(path.dirname(state), { recursive: true });
    fs.writeFileSync(state, JSON.stringify(value) + '\n', { mode: 0o600 });
    console.log(`Built desktop-app ${value.version}: ${directory}`);
    return;
  }
  if (!fs.existsSync(state)) throw Error('Run pnpm run build first in this checkout.');
  const built = JSON.parse(fs.readFileSync(state, 'utf8'));
  if (built.source !== source || typeof built.continuous !== 'boolean' || built.version !== packageVersion(root, 'desktop-app', source, built.continuous) || built.platform !== platform || typeof built.directory !== 'string' || !path.isAbsolute(built.directory)) throw Error('The selected source/version/platform changed; run pnpm run build again.');
  const windowsSigningPolicy = policy(built.windowsSigningPolicy);
  if (JSON.stringify(built.assets) !== JSON.stringify(await assets(built.directory, built.version))) throw Error('Built artifact bytes changed; run pnpm run build again.');
  if (verificationChannel) {
    const verification = spawnSync(process.execPath, [path.join(root, 'scripts/deploy/verify-package-release-cohort.cjs'), '--package', 'desktop-app', '--channel', verificationChannel, '--build-receipt', state], { cwd: root, stdio: 'inherit', env: process.env });
    if (verification.error || verification.status !== 0) throw Error(`Required Desktop ${verificationChannel} cohort verification failed; saved build is retained.`);
    return;
  }
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/deploy/github-package-release.cjs'), 'desktop-app', '--mode', 'deploy', '--channel', channel, '--platform', platform, '--release-dir', built.directory, '--source', built.source, '--version', built.version, '--windows-signing-policy', windowsSigningPolicy], { cwd: root, stdio: 'inherit', env: process.env });
  if (result.error || result.status !== 0) throw Error(`Desktop publication failed (${result.status ?? 'start failure'}); retained build is available for inspection.`);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
