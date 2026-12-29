'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');
const receipts = require('../../../../scripts/deploy/package-receipt-files.cjs');
const runtime = require('../../api/src/services/deploy/runtime-release.cjs');
const {stagingLaneNativeInputs} = require('./runtime-source-compatibility.cjs');

const marker = 'aglit-windows-staging-application-v1';

async function publisher() {
  if (process.platform !== 'win32' || process.arch !== 'x64' || process.env.AGLIT_DESKTOP_ENVIRONMENT !== 'staging')
    throw Error('Original Windows x64 Staging publisher required');
  const execution = path.join(os.homedir(), '.aglit-ai/pipelines/execution.json');
  if (process.env.AGLIT_PIPELINE_RUNNER_CONFIG !== execution) return null;
  const selected = receipts.readProtectedWindowsConfiguration(execution);
  if (!selected) throw Error('Original Windows Pipeline configuration is unavailable');
  const configurationPath = JSON.parse(selected.bytes).windowsRuntimePublisherConfiguration;
  if (configurationPath === undefined) return null;
  const original = receipts.readProtectedWindowsConfiguration(configurationPath);
  if (!original) throw Error('Configured Windows publisher is unavailable');
  const guard = await require('../../../../scripts/deploy/pipeline-windows-runtime-publisher.cjs')
    .inspectWindowsRuntimePublisher({configurationPath, configurationDigest: original.sha256});
  const signingKeyPath = JSON.parse(original.bytes).runtimeRelease.signingKeyPath;
  async function assertUnchanged() {
    await guard.assertUnchanged();
    const current = receipts.readProtectedWindowsConfiguration(execution);
    if (!current || current.sha256 !== selected.sha256) throw Error('Windows publisher selection changed');
  }
  await assertUnchanged();
  return {signingKeyPath, publicKey: guard.proof.publicKey, keyId: guard.proof.keyId, assertUnchanged};
}

function installedBaseline(verifyNative = false) {
  require('../../../cli/src/environment.cjs').configure('staging');
  const installation = require('../../../cli/src/installation.cjs');
  const installed = installation.readInstallation();
  if (installed.kind !== 'aglit-computer-use-installation-v1') throw Error('Installed Windows Staging release required');
  if (verifyNative) installation.verifyRuntime(installed.executable, installed);
  const baselineRoot = path.join(path.dirname(installed.executable), 'resources/app.asar.unpacked');
  const info = path.join(baselineRoot, 'dist-electron/desktop-app/build-info.json');
  installation.canonical(info);
  const baseline = JSON.parse(runtime.regularFile(info, 16 * 1024 ** 2));
  if (baseline.gitCommit !== installed.sourceCommit || !/^[a-f0-9]{40}$/.test(baseline.gitCommit) ||
      !/^[a-f0-9]{64}$/.test(baseline.fingerprint) || baseline.version !== installed.version ||
      baseline.dirty !== false || baseline.runtimeMinified !== true) throw Error('Windows Staging native build metadata differs');
  const nativeEntry = path.join(baselineRoot, 'dist-electron/desktop-app/electron/runtime-native-entry.js');
  const enrolled = /^[a-f0-9]{64}$/.test(baseline.runtimeReleaseKeyId || '') &&
    runtime.regularFile(nativeEntry, 64 * 1024 ** 2).includes(Buffer.from(marker));
  return {source: installed.sourceCommit, version: installed.version, fingerprint: baseline.fingerprint,
    baselineRoot, keyId: baseline.runtimeReleaseKeyId, enrolled};
}

async function eligibility(repo, source) {
  const baseline = installedBaseline();
  const fields = {baselineSource: baseline.source, baselineVersion: baseline.version};
  const native = (reason, extra) => ({decision: 'native-required', reason, ...fields, ...extra});
  if (!baseline.enrolled) return native('windows-native-enrollment-required');
  const gitOptions = {cwd: repo, encoding: 'utf8', timeout: 20000, windowsHide: true};
  if (spawnSync('git', ['merge-base', '--is-ancestor', baseline.source, source], gitOptions).status !== 0)
    return native('baseline-source-unavailable-or-unrelated');
  const names = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', baseline.source, source], gitOptions).split('\0').filter(Boolean);
  const changed = names.filter(stagingLaneNativeInputs({repo, from: baseline.source, to: source, baselineRoot: baseline.baselineRoot}));
  if (changed.length) return native('native-or-unclassified-input-changed', {changedInputs: changed.slice(0, 8)});
  const signing = await publisher();
  if (!signing) return native('windows-publisher-not-configured');
  if (signing.keyId !== baseline.keyId) throw Error('Windows Staging baseline enrolled a different runtime publisher');
  const verified = installedBaseline(true);
  if (verified.source !== baseline.source || verified.fingerprint !== baseline.fingerprint || verified.keyId !== signing.keyId)
    throw Error('Installed Windows baseline changed during verification');
  return {decision: 'application-candidate', reason: 'compiled-native-comparison-required', ...fields,
    baselineRoot: baseline.baselineRoot, baselineFingerprint: baseline.fingerprint, signing};
}

// Windows OpenSSH runs the builder's Windows shell. Keep binary stdout outside
// PowerShell's text pipeline, and let the receiver resume at a verified offset.
function remoteTransfer(remote) {
  if (!/^\.aglit-ai\/pipelines\/artifacts\/windows-application\/staging-[a-f0-9]{40}-[a-f0-9]{64}\/application\.runtime\.gz$/.test(remote))
    throw Error('Exact Windows archive coordinate required');
  const encode = script => 'powershell.exe -NoProfile -NonInteractive -EncodedCommand ' +
    Buffer.from("$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop';$p=Join-Path $env:USERPROFILE '" + remote + "';" + script, 'utf16le').toString('base64');
  return {
    probe: encode("if(!(Test-Path -LiteralPath $p -PathType Leaf)){exit 44};[Console]::WriteLine((Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant());[Console]::WriteLine((Get-Item -LiteralPath $p).Length)"),
    copy(offset) {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 128 * 1024 ** 2)
        throw Error('Invalid Windows archive resume offset');
      return encode("$f=[IO.File]::OpenRead($p);try{$f.Position=" + offset + ";$f.CopyTo([Console]::OpenStandardOutput())}finally{$f.Dispose()}");
    },
  };
}

function cli() {
  const location = path.join(os.homedir(), '.aglit-ai/npm-staging/node_modules/@aglit-ai/cli');
  const manifest = JSON.parse(fs.readFileSync(path.join(location, 'package.json'), 'utf8'));
  if (manifest.name !== '@aglit-ai/cli' || manifest.bin?.['aglit-staging'] !== 'bin/aglit.cjs')
    throw Error('Installed Windows Staging CLI entry point required');
  return path.join(location, 'bin/aglit.cjs');
}

module.exports = {publisher, installedBaseline, eligibility, remoteTransfer, cli};
