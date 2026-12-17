'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPublicKey, createHash } = require('node:crypto');
const { spawnSync, execFileSync } = require('node:child_process');
const { changedSourceNeedsNativeRelease, macDesktopReleaseInputs, stagingLaneNativeInputs, stagingApplicationLane,
  rootInputNeedsNativePackage } = require('./runtime-source-compatibility.cjs');
const { readOperatorFile } = require('../../../../scripts/deploy/pipeline-operator-config.cjs');

const buildInfoPath = 'dist-electron/desktop-app/build-info.json';
const pinnedKeyId = 'aca0642145c9026ddc7be93cecaad7dc02a8f63609a56f8beeaeda13ec551d63';

function needsNativePackage(repo, source) {
  const rootInput = rootInputNeedsNativePackage(repo, source);
  return file => {
    // Shared branding and builder inputs may change bytes outside the JS archive.
    if (/^packages\/(?:host-app\/electron|public-api\/company-assets)\//.test(file)) return true;
    if (file.startsWith('packages/')) return changedSourceNeedsNativeRelease(file);
    // Developer, CI and other-platform tooling never ships in the Mac package.
    return rootInput(file);
  };
}

function verifyMacBundle(bundle, environment) {
  const id = environment === 'staging' ? 'ai.aglit.desktop.staging' : 'ai.aglit.desktop';
  const requirement = '=identifier "' + id + '" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"';
  return [
    ['/usr/bin/codesign', ['--verify', '--deep', '--strict', '--test-requirement', requirement, bundle]],
  ].every(([program, args]) => spawnSync(program, args, {stdio: 'ignore', timeout: 30000}).status === 0);
}

function inspectBaseline({repo, source, environment, bundle, installed}) {
  const native = (reason, fields) => ({decision: 'native-required', reason, ...fields});
  if (process.platform !== 'darwin') return native('not-a-mac-build');
  try {
    if (environment !== 'staging' && environment !== 'production') return native('unsupported-environment');
    if (fs.realpathSync(bundle) !== bundle || !bundle.endsWith('.app')) return native('invalid-baseline-bundle');
    const resources = path.join(bundle, 'Contents/Resources/app.asar.unpacked');
    const file = path.join(resources, buildInfoPath);
    if (fs.realpathSync(file) !== file || !fs.statSync(file).isFile() || fs.statSync(file).size > 8 * 1024 * 1024)
      return native('invalid-baseline-metadata');
    const baseline = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (baseline.runtimeReleaseKeyId !== pinnedKeyId) return native('baseline-needs-key-enrollment');
    if (baseline.dirty !== false || baseline.runtimeMinified !== true ||
        !/^[a-f0-9]{40}$/.test(baseline.gitCommit || '') || !/^[a-f0-9]{64}$/.test(baseline.fingerprint || '') ||
        !/^[a-f0-9]{64}$/.test(baseline.supervisorFingerprint || '') ||
        installed && (installed.sourceCommit !== baseline.gitCommit || installed.version !== baseline.version))
      return native('invalid-baseline-metadata');

    const git = (args) => execFileSync('git', args, {cwd: repo, encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe']});
    if (!/^[a-f0-9]{40}$/.test(source || '') ||
        spawnSync('git', ['merge-base', '--is-ancestor', baseline.gitCommit, source], {cwd: repo, stdio: 'ignore', timeout: 15000}).status !== 0)
      return native('baseline-source-unavailable-or-unrelated');
    const changed = git(['diff', '--no-renames', '--name-only', '-z', baseline.gitCommit, source]).split('\0').filter(Boolean);
    const baselineFields = {baselineSource: baseline.gitCommit, baselineVersion: baseline.version};
    let blockers;
    if (environment === 'staging' && stagingApplicationLane()) {
      blockers = changed.filter(stagingLaneNativeInputs({repo, from: baseline.gitCommit, to: source, baselineRoot: resources}));
    } else {
      const releaseInput = macDesktopReleaseInputs(repo, source);
      const nativeInput = needsNativePackage(repo, source);
      blockers = changed.filter(file => releaseInput(file) && nativeInput(file));
    }
    if (blockers.length) return native('native-or-unclassified-input-changed', {...baselineFields, changedInputs: blockers.slice(0, 8)});
    const keyPath = path.join(os.homedir(), '.aglit-ai/pipelines/operator-credentials/desktop-runtime-signing.pem');
    const keyBytes = readOperatorFile(keyPath, {bound: true, maximumBytes: 8192});
    if (!keyBytes) return native('runtime-signer-unavailable', baselineFields);
    const key = createPublicKey(keyBytes);
    if (createHash('sha256').update(key.export({type: 'spki', format: 'der'})).digest('hex') !== pinnedKeyId)
      return native('runtime-signer-mismatch', baselineFields);
    if (!verifyMacBundle(bundle, environment)) return native('baseline-signature-or-ticket-unverified', baselineFields);
    return {decision: 'application-candidate', reason: 'compiled-native-comparison-required', ...baselineFields,
      baselineRoot: resources, baselineFingerprint: baseline.fingerprint};
  } catch {
    return native('baseline-check-unavailable');
  }
}

function installedMacEligibility(repo, source, environment) {
  const rootName = environment === 'staging' ? 'Aglit Computer Use (Staging)' : 'Aglit Computer Use';
  const root = path.join(os.homedir(), 'Library/Application Support', rootName);
  try {
    const receipt = readOperatorFile(path.join(root, 'installation.json'), {bound: true, maximumBytes: 65536});
    if (!receipt) return {decision: 'native-required', reason: 'installed-baseline-unavailable'};
    const installed = JSON.parse(receipt.toString('utf8'));
    if (installed.kind !== 'aglit-computer-use-installation-v1' || installed.root !== root ||
        (installed.environment || 'production') !== environment || typeof installed.executable !== 'string' ||
        !installed.executable.startsWith(root + path.sep) || fs.realpathSync(installed.executable) !== installed.executable)
      return {decision: 'native-required', reason: 'installed-baseline-identity-unverified'};
    const bundle = path.resolve(installed.executable, '../../..');
    if (!bundle.startsWith(root + path.sep)) return {decision: 'native-required', reason: 'installed-baseline-identity-unverified'};
    return inspectBaseline({repo, source, environment, bundle, installed});
  } catch {
    return {decision: 'native-required', reason: 'installed-baseline-unavailable'};
  }
}

module.exports = { inspectBaseline, installedMacEligibility, needsNativePackage };
