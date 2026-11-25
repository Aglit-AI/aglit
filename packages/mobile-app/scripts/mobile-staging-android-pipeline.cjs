'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const files = require('../../../scripts/deploy/package-receipt-files.cjs');
const {digestArtifact} = require('./package-receipt-custody.cjs');
const {prepare, readRegistration, settings} = require('./prepare-staging-client.cjs');
const {validateContext, prepareStagingDependencies} = require('./mobile-staging-pipeline.cjs');

const root = path.resolve(__dirname, '../../..');
const pipelineRoot = path.join(os.homedir(), '.aglit-ai', 'pipelines');
const outputRoot = path.join(pipelineRoot, 'mobile-staging-android');
const operator = path.join(pipelineRoot, 'operator-credentials', 'mobile-staging-android');
const registration = path.join(operator, 'registration.json');
const signing = path.join(operator, 'signing.json');
const selectionFile = context => path.join(context.cache, 'staging-android-' + context.run + '.json');

function validateSelection(value, context) {
  const receipt = value?.receipt;
  const directory = receipt && path.dirname(receipt.artifact || '');
  if (value?.run !== context.run || receipt?.kind !== 'aglit-android-channel-build-v1' ||
      receipt.sourceCommit !== context.source || receipt.channel !== 'staging' || receipt.variant !== 'release' ||
      receipt.packageName !== settings.bundleId || receipt.appOrigin !== settings.appOrigin ||
      receipt.metroDeveloperSupport !== false || receipt.credentialScanPassed !== true ||
      receipt.arm64NativeClosure !== true || receipt.embeddedJavaScript !== true || receipt.embeddedConfiguredOriginPresent !== true ||
      receipt.embeddedRegisteredAndroidClientsPresent !== true || !/^[1-9][0-9]{0,8}$/.test(receipt.build) ||
      !/^[a-f0-9]{64}$/.test(receipt.artifactSha256) || !/^[a-f0-9]{64}$/.test(receipt.signingCertificateSha256) ||
      path.dirname(directory) !== outputRoot || !(/^slot-[012]$/.test(path.basename(directory)) || path.basename(directory).startsWith('pipeline-' + context.run + '-')) ||
      receipt.artifact !== path.join(directory, 'Aglit-staging-' + receipt.build + '-arm64.apk')) {
    throw Error('Exact same-run signed Android staging APK required');
  }
  return receipt;
}

async function originalArtifact(value, context) {
  const receipt = validateSelection(value, context);
  const original = files.read(path.join(path.dirname(receipt.artifact), 'android-build-completed.json'));
  if (!original || JSON.stringify(JSON.parse(original.bytes)) !== JSON.stringify(receipt) ||
      await digestArtifact(receipt.artifact) !== receipt.artifactSha256) {
    throw Error('Original signed Android staging APK changed');
  }
  return receipt;
}

function reserveVersionCode() {
  const file = path.join(outputRoot, 'pipeline-version-code.json');
  const previous = files.read(file);
  const last = previous ? JSON.parse(previous.bytes).code : 0;
  if (!Number.isSafeInteger(last) || last < 0 || last >= 999999999) throw Error('Invalid staging APK version reservation');
  // The independent staging package already has manually installed builds.
  const code = Math.max(last + 1, Math.floor(Date.now() / 1000) - 1700000000);
  if (code > 999999999) throw Error('Staging APK version code exhausted');
  const next = JSON.stringify({code}) + '\n';
  if (previous) files.replace(file, next, previous); else files.exclusive(file, next);
  return String(code);
}

async function build(context) {
  const selection = selectionFile(context);
  const previous = files.read(selection);
  if (previous) {
    await originalArtifact(JSON.parse(previous.bytes), context);
    console.log('Reusing the signed Staging Android APK for this run');
    return;
  }

  readRegistration(registration, 'android');
  const signingConfig = files.read(signing);
  if (!signingConfig || !/^[a-f0-9]{64}$/.test(JSON.parse(signingConfig.bytes).stagingCertificateSha256 || '')) {
    throw Error('Original Android staging signer required');
  }
  const {resolveJavaHome, resolveAndroidHome} = require('./resolve-java');
  const java = resolveJavaHome();
  const sdk = resolveAndroidHome();
  if (!java || !sdk) throw Error('Original Android SDK and pinned Java installation required');

  await prepareStagingDependencies();
  await files.privateDirectory(outputRoot, true);
  const output = require('./mobile-preparation-lifecycle.cjs').createLifecycle().pipelineOutput('staging-android');
  try {
    await prepare(output, {
      sourceRef: context.source,
      build: reserveVersionCode(),
      platform: 'android',
      registration,
    }, {
      pipelineSource: true,
      consume: async () => {
        await require('./build-android-channel-client.cjs')
          .build(output, {registration, signing, sdk, java}, {completePreparation: false});
        // The builder has independently checked the signed APK and copied it out
        // of the frozen source projection. Production uses its own checkout.
        fs.rmSync(path.join(output, 'source'), {recursive: true});
      },
    });
  } catch (error) {
    // Only a completed build removed its source projection, so a failed or
    // interrupted one left about 6 GB in the slot (Mike, 2026-11-24). Nothing
    // reuses a projection without a completed build beside it.
    if (!fs.existsSync(path.join(output, 'android-build-completed.json')))
      try { fs.rmSync(path.join(output, 'source'), {recursive: true, force: true}); } catch { /* The storage budget collects it later. */ }
    throw error;
  }
  const held = files.read(path.join(output, 'android-build-completed.json'));
  if (!held) throw Error('Original signed Android staging result required');
  const value = {run: context.run, receipt: JSON.parse(held.bytes)};
  await originalArtifact(value, context);
  files.exclusive(selection, JSON.stringify(value) + '\n');
}

async function stage() {
  if (process.platform !== 'darwin') throw Error('Original Android Pipeline runner required');
  const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8', timeout: 20000}).trim();
  const context = validateContext(process.env, git('rev-parse', 'HEAD'));
  if (git('status', '--porcelain', '--untracked-files=no')) throw Error('Committed Pipeline source required');
  const selection = files.read(selectionFile(context));
  if (!selection) throw Error('Build this run’s signed Android staging APK first');
  const receipt = await originalArtifact(JSON.parse(selection.bytes), context);
  const result = {
    kind: 'aglit-android-staging-apk-v1',
    packageName: receipt.packageName,
    sourceCommit: receipt.sourceCommit,
    version: receipt.version,
    build: receipt.build,
    artifact: receipt.artifact,
    artifactSha256: receipt.artifactSha256,
    distribution: 'authorized-sideload',
  };
  files.directory(path.dirname(process.env.AGLIT_PIPELINE_RESULT_FILE), true);
  files.exclusive(process.env.AGLIT_PIPELINE_RESULT_FILE, JSON.stringify({version: 1, message: JSON.stringify(result)}) + '\n');
  console.log(JSON.stringify(result));
}

module.exports = {build, validateSelection};
if (require.main === module) stage().catch(error => {
  console.error(error.message);
  process.exitCode = error.exitCode || 1;
});
