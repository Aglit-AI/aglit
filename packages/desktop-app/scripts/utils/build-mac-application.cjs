'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPublicKey, randomUUID } = require('node:crypto');
const { buildRuntimeRelease } = require('../build-runtime-release.cjs');
const { directory, privateDirectory, exclusiveDirectory } = require('../../../../scripts/deploy/package-receipt-files.cjs');
const { readOperatorFile } = require('../../../../scripts/deploy/pipeline-operator-config.cjs');
const { assertBaseline, inspectArchive } = require('../../api/src/services/deploy/runtime-release.cjs');

async function buildApplication({source, environment, eligibility}) {
  const {baselineRoot, baselineFingerprint} = eligibility;
  const operator = path.join(os.homedir(), '.aglit-ai/pipelines/operator-credentials');
  const windows = process.platform === 'win32';
  const signingKeyPath = windows ? eligibility.signing.signingKeyPath : path.join(operator, 'desktop-runtime-signing.pem');
  const verificationKey = windows ? eligibility.signing.publicKey :
    createPublicKey(readOperatorFile(signingKeyPath, {bound: true, maximumBytes: 8192, optional: false})).export({type: 'spki', format: 'pem'});
  const baseline = JSON.parse(fs.readFileSync(path.join(baselineRoot, 'dist-electron/desktop-app/build-info.json'), 'utf8'));
  if (baseline.gitCommit !== eligibility.baselineSource || baseline.fingerprint !== baselineFingerprint)
    throw Error('Application baseline changed after eligibility checks');

  const parent = path.join(os.homedir(), '.aglit-ai/pipelines/artifacts', windows ? 'windows-application' : 'mac-application');
  await privateDirectory(parent, true);
  const target = path.join(parent, environment + '-' + source + '-' + baselineFingerprint);
  const artifact = path.join(target, 'application.runtime.gz');
  async function verified(archive) {
    const {envelope} = await inspectArchive(archive, verificationKey);
    assertBaseline(envelope.manifest, baseline);
    if (windows) await eligibility.signing.assertUnchanged();
    if (envelope.manifest.source !== source) throw Error('Built application source differs');
  }
  async function reuse() {
    directory(target, true);
    await verified(artifact);
    return {artifact, reused: true};
  }
  if (fs.existsSync(target)) return reuse();

  const scratch = path.join(parent, '.build-' + randomUUID());
  exclusiveDirectory(scratch);
  const output = path.join(scratch, 'application.runtime.gz');
  const compiled = path.join(scratch, 'compiled');
  try {
    const result = await buildRuntimeRelease({baselineRoot, output, signingKeyPath, workDirectory: compiled});
    if (result.source !== source || result.baselineFingerprint !== baselineFingerprint) throw Error('Built application identity changed');
    await verified(output);
    fs.rmSync(compiled, {recursive: true, force: true});
    // Publish the directory atomically and leave any verified concurrent result in place.
    try { fs.renameSync(scratch, target); }
    catch (error) {
      if (error.code === 'ENOTEMPTY' || error.code === 'EEXIST' || windows && error.code === 'EPERM' && fs.existsSync(target)) return reuse();
      throw error;
    }
    return {artifact, reused: false};
  } catch (error) {
    if (error.code === 'runtime_baseline_mismatch') {
      lastSkip = {reason: error.overlayReason || 'compiled-native-comparison-changed', detail: String(error.message).slice(0, 300)};
      return null;
    }
    throw error;
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

// Why the last build returned null (a deliberate skip), for the caller's log.
let lastSkip = null;
const lastApplicationSkip = () => lastSkip;
module.exports = { buildApplication, buildMacApplication: buildApplication, lastApplicationSkip };
