#!/usr/bin/env node
'use strict';
// Compile/package once, then publish those exact bytes through independent inspection.
const fs = require('node:fs');
const path = require('node:path');
const receiptCustody = require('../../../scripts/deploy/package-build-receipt.cjs');
const receiptFiles = require('../../../scripts/deploy/package-receipt-files.cjs');
const { execFileSync, spawnSync } = require('node:child_process');
const { packageVersion } = require('../../../scripts/deploy/package-release-version.cjs');
const root = path.resolve(__dirname, '../../..');
const state = path.join(root, '.deploy-state/desktop-app-package.json');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const platform = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : null;
function policy(value = platform === 'win' ? 'unsigned-user-accepted' : 'signed') {
  if (!['signed', 'unsigned-user-accepted', 'unsigned-build-only'].includes(value) || value !== 'signed' && platform !== 'win') throw Error('Unsigned policy is supported only for native Windows builds.');
  return value;
}
const assets = (directory, version) => receiptCustody.assets(directory, version, 'desktop-app', platform);
async function main() {
  const [action, ...args] = process.argv.slice(2).filter(arg => arg !== '--');
  if (args.includes('--help') || action === '--help') {
    console.log('build: native installers once (unsigned Windows, signed Mac); deploy: publish that exact saved build to public Aglit-AI/desktop-app-release and wait for independent inspection/publication verification. Required stages: deploy:canary, deploy:verify-canary, deploy, deploy:verify-production, without rebuilding. Verify stages require actual cohort/runtime/tool proof. Use deploy --channel canary|stable (default stable). No device rollout. CD uses the shared source-derived numeric version; manual builds retain the committed version. Windows builds default to unsigned-user-accepted; signed Windows builds require an explicit policy and a configured signer. Native Mac ARM64 or Windows x64, same persistent clean checkout for build and deploy.');
    return;
  }
  if (!platform || !['build', 'deploy', 'verify-canary', 'verify-production'].includes(action) || !(args.length===0 || args.length===2 && args[0]==='--channel')) throw Error('Use build, deploy, verify-canary or verify-production with optional --channel canary|stable.');
  const verificationChannel=action==='verify-canary'?'canary':action==='verify-production'?'stable':null;
  const channel=args[1]??verificationChannel??'stable';
  if (!['canary','stable'].includes(channel) || verificationChannel && channel!==verificationChannel) throw Error('Use the required canary or stable verification channel.');
  const source = git('rev-parse', 'HEAD');
  if (action === 'build') {
    if(platform==='mac'&&process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===source)execFileSync(process.execPath,[path.join(root,'scripts/deploy/package-publication-owner.cjs'),'--preflight-mac'],{cwd:root,stdio:'pipe'});

    let nativeAdmission;
    if (platform === 'win' && (process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT !== undefined || process.env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT !== undefined)) {
      const native = require('../../../scripts/deploy/package-cd-windows-native-input.cjs');
      nativeAdmission = await native.admit({sourceRoot:root,source,packageName:'desktop-app'});
      const environment=native.environment(process.env,nativeAdmission);
      for(const key of Object.keys(process.env))if(!Object.hasOwn(environment,key))delete process.env[key];
      Object.assign(process.env,environment);
    }
    const continuous = process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT === source;
    const version = packageVersion(root, 'desktop-app', source, continuous);
    const windowsSigningPolicy = policy(process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY);
    if (windowsSigningPolicy === 'unsigned-build-only' && !nativeAdmission) throw Error('Closed Windows local build inputs required');
    if (process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY === 'signed') delete process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY;
    const operation = await receiptCustody.begin({ packageName: 'desktop-app', platform, sourceRoot: root, source, version, stateFile: state });
    try {
      await nativeAdmission?.verify();
      const directory = await require('../../../scripts/deploy/build-github-package.cjs').build('desktop-app', platform, windowsSigningPolicy, operation.reservation);
      const value = { source, version, platform, directory, continuous, windowsSigningPolicy, assets: await assets(directory, version) };
      await operation.publish(value);
      if (nativeAdmission) {
        await nativeAdmission.verify();
        require('../../../scripts/deploy/package-cd-windows-native-input.cjs').sealBuild({sourceRoot:root,source,packageName:'desktop-app',buildReceiptPath:state,identity:nativeAdmission.identity});
      }
      await operation.finish(true);
      console.log(`Built desktop-app ${value.version}: ${directory}`);
    } catch (error) {
      try { await operation.finish(false); } catch { /* Preserve the original capsule and failure. */ }
      throw error;
    }
    return;
  }
  if (!fs.existsSync(state)) throw Error('Run pnpm run build first in this checkout.');
  const originalReceipt=receiptFiles.read(state);
  if(!originalReceipt)throw Error('Original native package receipt required');
  const built = JSON.parse(originalReceipt.bytes);
  if (built.source !== source || typeof built.continuous !== 'boolean' || built.version !== packageVersion(root, 'desktop-app', source, built.continuous) || built.platform !== platform || typeof built.directory !== 'string' || !path.isAbsolute(built.directory)) throw Error('The selected source/version/platform changed; run pnpm run build again.');
  receiptCustody.validateBuild(built,'desktop-app',platform);
  let windowsSigningPolicy = policy(built.windowsSigningPolicy);
  if (JSON.stringify(built.assets) !== JSON.stringify(await assets(built.directory, built.version))) throw Error('Built artifact bytes changed; run pnpm run build again.');
  if (platform === 'win' && process.env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT !== undefined) {
    const native=require('../../../scripts/deploy/package-cd-windows-native-input.cjs');
    const admission=await native.admit({sourceRoot:root,source,packageName:'desktop-app'});
    native.verifyBuild({sourceRoot:root,source,packageName:'desktop-app',buildReceiptPath:state,identity:admission.identity});
  }
  let acceptance;
  try {
  if (windowsSigningPolicy === 'unsigned-build-only') {
    acceptance=await require('../../../scripts/deploy/package-windows-publication-acceptance.cjs').admit({packageName:'desktop-app',sourceRoot:root,source,version:built.version,channel,buildReceiptPath:state});
    windowsSigningPolicy=acceptance.policy;acceptance.verify();
  }
  receiptFiles.unchanged(state,originalReceipt);
  if (verificationChannel) {
    const verification = spawnSync(process.execPath, [path.join(root, 'scripts/deploy/verify-package-release-cohort.cjs'), '--package', 'desktop-app', '--channel', verificationChannel, '--build-receipt', state], { cwd: root, stdio: 'inherit', env: process.env });
    if (verification.error || verification.status !== 0) throw Error(`Required Desktop ${verificationChannel} cohort verification failed; saved build is retained.`);
    receiptFiles.unchanged(state,originalReceipt);acceptance?.verify();
    await require('../../../scripts/deploy/npm-desktop-runtime-release.cjs').verify(verificationChannel);
    return;
  }
  // Publish the same signed native bytes to npm first. A slow GitHub upload
  // cannot prevent npm consumers receiving this already-admitted canary/release.
  await require('../../../scripts/deploy/npm-desktop-runtime-release.cjs').publish(channel);
  receiptFiles.unchanged(state,originalReceipt);acceptance?.verify();
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/deploy/github-package-release.cjs'), 'desktop-app', '--mode', 'deploy', '--channel', channel, '--platform', platform, '--release-dir', built.directory, '--source', built.source, '--version', built.version, '--windows-signing-policy', windowsSigningPolicy], { cwd: root, stdio: 'inherit', env: process.env });
  if (result.error || result.status !== 0) throw Error(`Desktop publication failed (${result.status ?? 'start failure'}); retained build is available for inspection.`);
  receiptFiles.unchanged(state,originalReceipt);acceptance?.verify();
  } finally { acceptance?.close(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
