'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPublicKey } = require('node:crypto');
const { buildRuntimeRelease } = require('../build-runtime-release.cjs');
const { directory } = require('../../../../scripts/deploy/package-receipt-files.cjs');
const { readOperatorFile } = require('../../../../scripts/deploy/pipeline-operator-config.cjs');
const { assertBaseline, inspectArchive } = require('../../api/src/services/deploy/runtime-release.cjs');

async function buildMacApplication({source, environment, eligibility}) {
  const {baselineRoot, baselineFingerprint} = eligibility;
  const operator = path.join(os.homedir(), '.aglit-ai/pipelines/operator-credentials');
  const signingKeyPath = path.join(operator, 'desktop-runtime-signing.pem');
  const key = readOperatorFile(signingKeyPath, {bound: true, maximumBytes: 8192});
  if (!key) throw Error('Mac application signing key is unavailable');
  const verificationKey = createPublicKey(key).export({type: 'spki', format: 'pem'});
  const baseline = JSON.parse(fs.readFileSync(path.join(baselineRoot, 'dist-electron/desktop-app/build-info.json'), 'utf8'));
  if (baseline.gitCommit !== eligibility.baselineSource || baseline.fingerprint !== baselineFingerprint)
    throw Error('Mac application baseline changed after eligibility checks');

  const parent = path.join(os.homedir(), '.aglit-ai/pipelines/artifacts/mac-application');
  fs.mkdirSync(parent, {recursive: true, mode: 0o700});
  directory(parent, true);
  const target = path.join(parent, environment + '-' + source + '-' + baselineFingerprint);
  const artifact = path.join(target, 'application.runtime.gz');
  async function verified(archive) {
    const {envelope} = await inspectArchive(archive, verificationKey);
    assertBaseline(envelope.manifest, baseline);
    if (envelope.manifest.source !== source) throw Error('Built application source differs');
  }
  async function reuse() {
    directory(target, true);
    await verified(artifact);
    return {artifact, reused: true};
  }
  if (fs.existsSync(target)) return reuse();

  const scratch = fs.mkdtempSync(path.join(parent, '.build-'));
  const output = path.join(scratch, 'application.runtime.gz');
  const compiled = path.join(scratch, 'compiled');
  const oldObfuscation = process.env.AGLIT_BUILD_OBFUSCATE_FIRST_PARTY;
  try {
    if (environment === 'staging') process.env.AGLIT_BUILD_OBFUSCATE_FIRST_PARTY = '1';
    else delete process.env.AGLIT_BUILD_OBFUSCATE_FIRST_PARTY;
    const result = await buildRuntimeRelease({baselineRoot, output, signingKeyPath, workDirectory: compiled});
    if (result.source !== source || result.baselineFingerprint !== baselineFingerprint) throw Error('Built application identity changed');
    await verified(output);
    fs.rmSync(compiled, {recursive: true, force: true});
    // Publish the directory atomically and leave any verified concurrent result in place.
    try { fs.renameSync(scratch, target); }
    catch (error) {
      if (error.code === 'ENOTEMPTY' || error.code === 'EEXIST') return reuse();
      throw error;
    }
    return {artifact, reused: false};
  } catch (error) {
    if (error.code === 'runtime_baseline_mismatch') return null;
    throw error;
  } finally {
    if (oldObfuscation === undefined) delete process.env.AGLIT_BUILD_OBFUSCATE_FIRST_PARTY;
    else process.env.AGLIT_BUILD_OBFUSCATE_FIRST_PARTY = oldObfuscation;
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

module.exports = { buildMacApplication };
