'use strict';
// Read the frozen native source; a configured stage name is not a store capability.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const iosSource = Object.freeze({
  'packages/mobile-app/scripts/package-commands.cjs': 'a47fdac8affba59dfe9e5babff68326e71f194e5c7ac2ef2ce255daa46b69c34',
  'packages/mobile-app/scripts/ios-package-upload.cjs': '71d01ea2210184872d7c0d0c3983c0562fcda92fb6efa43d450fbc99a59f5667',
  'packages/mobile-app/scripts/deploy-ios.js': '1e1a9a7dc2dc83a3132c786fd1238ae1f6c853699fd1a0ba57f3edfcf1030305',
  'scripts/deploy/ios-app-store-publication.cjs': '2e661031148ae63f7f8a36f6079414fd712b8af6966f0a3941dedff3a9bfb783',
});
function git(directory, args) {
  return execFileSync('git', ['--no-optional-locks', ...args], {cwd:directory,timeout:5000,maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe']});
}
function authored(directory, sourceCommit, relative) {
  const file = path.join(directory, relative), stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2*1024*1024 || fs.realpathSync(file) !== file) throw Error('Frozen mobile source unavailable');
  const bytes = fs.readFileSync(file);
  if (!git(directory, ['show', sourceCommit + ':' + relative]).equals(bytes)) throw Error('Mobile source changed');
  return bytes;
}
function mobileReleaseCapability(target, sourceCommit) {
  if (target.package !== 'packages/mobile-app' || !/^[a-f0-9]{40}$/.test(sourceCommit || '')) return undefined;
  const platform = target.buildScript === 'build:ios' ? 'ios' : target.buildScript === 'build:android' ? 'android' : undefined;
  if (!platform) return undefined;
  try {
    const directory = path.resolve(target.directory);
    if (fs.realpathSync(directory) !== directory || git(directory, ['rev-parse','--show-toplevel']).toString().trim() !== directory ||
        git(directory, ['rev-parse','HEAD']).toString().trim() !== sourceCommit) return undefined;
    const pkg = JSON.parse(authored(directory, sourceCommit, 'packages/mobile-app/package.json'));
    const stagingStage = platform === 'ios' ? 'testflight' : 'internal';
    if (pkg.name !== '@aglit-ai/mobile-app' || pkg.scripts?.[target.buildScript] !== 'node scripts/package-commands.cjs build --' + platform ||
        pkg.scripts?.['deploy:' + stagingStage] !== 'node scripts/package-commands.cjs ' + stagingStage + ' --' + platform) return undefined;
    // This reviewed iOS adapter binds the exact saved IPA and refuses unresolved
    // upload checkpoints before continuing into review/AFTER_APPROVAL. Android
    // still needs a durable exact-upload continuation before two-stage CD.
    let productionSupported = false;
    if (platform === 'ios' && pkg.scripts?.['deploy:production'] === 'node scripts/package-commands.cjs production') {
      try { productionSupported = Object.entries(iosSource).every(([file, digest]) => hash(authored(directory, sourceCommit, file)) === digest); }
      catch { /* A missing or changed adapter cannot claim production support. */ }
    }
    return {version:1,platform,sourceCommit,stagingStage,productionStage:'production',productionSupported};
  } catch { return undefined; }
}
function mobileDeploymentArguments(target, sourceCommit, stage) {
  if (target.package !== 'packages/mobile-app' || stage !== 'production') return [];
  const capability = mobileReleaseCapability(target, sourceCommit);
  if (!capability?.productionSupported || JSON.stringify(target.stages) !== JSON.stringify([capability.stagingStage, capability.productionStage])) {
    throw Object.assign(Error('Mobile production requires a verified native upload continuation and ordered staging/production stages; preserve the original artifact'), {packageCommandStarted:false,mobileProductionUnavailable:true});
  }
  // Both mobile targets can run on macOS. Never let the process OS select iOS
  // for an explicitly configured Android build.
  return ['--', '--' + capability.platform];
}
module.exports = { mobileReleaseCapability, mobileDeploymentArguments };
