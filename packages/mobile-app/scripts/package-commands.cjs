#!/usr/bin/env node
'use strict';
// Compile with the existing native store tools; deployment only uploads that output.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const custody = require('./package-receipt-custody.cjs');
const { nativePackageManager } = require('../../../scripts/deploy/native-package-manager.cjs');
const root = path.resolve(__dirname, '../../..');
const pkg = path.resolve(__dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
function run(platform, args) {
  const script = path.join(__dirname, `deploy-${platform}.js`);
  const command = platform === 'android' && args.includes('--fresh-version-code')
    ? [path.join(root, 'scripts/deploy/with-heavy-deploy-lease.js'), '--label', 'android-package-build', '--', process.execPath, script, ...args]
    : [script, ...args];
  const result = spawnSync(process.execPath, command, { cwd: pkg, stdio: 'inherit', env: process.env });
  if (result.error || result.status !== 0) throw Error(`Mobile ${platform} command failed (${result.status ?? 'start failure'})`);
}
const digest = custody.digestArtifact;
async function main() {
  const args = process.argv.slice(2).filter(arg => arg !== '--');
  const action = args.shift();
  if (args.includes('--help') || action === '--help') {
    console.log('build [--ios|--android|--all]: signed native artifacts preserving the marketing version and reserving fresh native build numbers; deploy [--ios|--android|--all]: upload those exact artifacts. Every command defaults to iOS on macOS and Android on other hosts. deploy:testflight and deploy:internal select iOS and Android explicitly; deploy:production/review keep the native default unless --all is requested. Explicit --all verifies both saved artifacts before uploading either. Build never uploads; deploy never compiles or deploys public-api.');
    return;
  }
  if (!['build', 'deploy', 'testflight', 'internal', 'production'].includes(action)) throw Error('Unknown mobile package action.');
  const selectors = args.filter(arg => ['--ios', '--android', '--all'].includes(arg));
  if (selectors.length > 1 || args.some(arg => !selectors.includes(arg))) throw Error('Use one optional --ios, --android or --all selector.');
  const targets = selectors[0] === '--all' ? ['ios', 'android'] : [selectors[0]?.slice(2) || (process.platform === 'darwin' ? 'ios' : 'android')];
  if (action === 'testflight' && targets.some(target => target !== 'ios') || action === 'internal' && targets.some(target => target !== 'android')) throw Error('TestFlight requires iOS; internal requires Android.');
  if (targets.includes('ios') && process.platform !== 'darwin') throw Error('iOS requires the native macOS builder.');
  const source = git('rev-parse', 'HEAD');
  const version = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'))).version;
  const unchangedSource = () => {
    if (git('rev-parse', 'HEAD') !== source || git('status', '--porcelain', '--untracked-files=no')) throw Error('Mobile package source changed; preserve original artifacts and receipts.');
  };
  const stateDir = path.join(root, '.deploy-state');
  const builds = new Map();
  if (action === 'build') {
    if (git('status', '--porcelain', '--untracked-files=no')) throw Error('A committed source checkout is required.');
    // Metro consumes shared source exports, including generated runtime contracts.
    const pnpm = nativePackageManager('pnpm');
    const prepared = spawnSync(pnpm.executable, [...pnpm.args, '--filter', '@aglit-ai/types', 'run', 'generate:interfaces'], { cwd: root, stdio: 'inherit', env: process.env });
    if (prepared.error || prepared.status !== 0) throw Error(`Mobile shared interface generation failed (${prepared.status ?? 'start failure'})`);
  }
  if (action !== 'build') {
    if (git('status', '--porcelain', '--untracked-files=no')) throw Error('A committed source checkout is required.');
    // Validate the entire selected batch before the first irreversible store upload.
    for (const platform of targets) {
      const state = path.join(stateDir, `mobile-app-${platform}-package.json`);
      if (!fs.existsSync(state)) throw Error(`Run pnpm run build -- --${platform} first in this checkout.`);
      const built = JSON.parse(fs.readFileSync(state, 'utf8'));
      if (built.source !== source || built.version !== version || built.platform !== platform || !path.isAbsolute(built.artifact) || await digest(built.artifact) !== built.sha256) throw Error('Mobile source/version/artifact changed; run pnpm run build again.');
      builds.set(platform, built);
    }
  }
  for (const platform of targets) {
    const state = path.join(stateDir, `mobile-app-${platform}-package.json`);
    if (action === 'build') {
      if (git('status', '--porcelain', '--untracked-files=no')) throw Error('A committed source checkout is required.');
      const directory = path.join(os.homedir(), '.aglit-ai/release-artifacts', platform, crypto.randomUUID());
      const artifact = path.join(directory, platform === 'ios' ? 'AglitAI.ipa' : 'app-release.aab');
      const operation = await custody.begin({ action, platform, sourceRoot: root, source, version, outputDirectory: directory, artifact, stateFile: state });
      try {
        if (platform === 'ios') {
          run('ios', ['--build-only', '--skip-version-bump', '--fresh-build-number', '--skip-git', '--output-dir', directory]);
        } else {
          run('android', ['--android-only', '--build-only', '--no-bump', '--fresh-version-code', '--skip-git', '--skip-clean']);
          fs.mkdirSync(directory, { recursive: true });
          fs.copyFileSync(path.join(pkg, 'android/app/build/outputs/bundle/release/app-release.aab'), artifact, fs.constants.COPYFILE_EXCL);
        }
        const sha256 = await digest(artifact);
        unchangedSource();
        await operation.publish({ source, version, platform, directory, artifact, sha256 });
        unchangedSource();
        operation.finish(true);
      } catch (error) {
        try { operation.finish(false); } catch { console.error(`Preserve mobile package custody: ${operation.evidence}`); }
        throw error;
      }
      console.log(`Built mobile-app ${platform}: ${artifact}`);
      continue;
    }
    const built = builds.get(platform);
    const operation = await custody.begin({ action, platform, sourceRoot: root, source, version, outputDirectory: built.directory, artifact: built.artifact, stateFile: state });
    try {
      if (platform === 'ios') run('ios', ['--upload-only', '--skip-git', '--output-dir', built.directory, '--package-build-receipt', state, ...(action === 'testflight' ? ['--testflight-internal-only'] : []), ...(action === 'production' ? ['--submit-for-review', '--automatic-publication'] : ['--no-submit-for-review']), '--testflight']);
      else run('android', ['--android-only', '--submit-only', '--no-bump', '--skip-git', '--artifact', built.artifact, '--track', action === 'production' ? 'production' : 'internal', ...(action === 'production' ? ['--include-internal-track', '--send-for-review'] : [])]);
      unchangedSource();
      operation.finish(true);
    } catch (error) {
      try { operation.finish(false); } catch { console.error(`Preserve mobile package custody: ${operation.evidence}`); }
      throw error;
    }
  }
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { main };
