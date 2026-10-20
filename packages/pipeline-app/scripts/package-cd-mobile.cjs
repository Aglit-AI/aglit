'use strict';
// Read the frozen native source; a configured stage name is not a store capability.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const commonSource = Object.freeze({
  'packages/mobile-app/scripts/package-commands.cjs': 'af8895fa73afb21e4497e2efe3f078edd2265426004146c9896c5f087f244e10',
  'packages/mobile-app/scripts/package-receipt-custody.cjs': '18fb021873f403d5cc55988a663f7626db7c5b429b8a0374d4bab00ad6369436',
});
const iosSource = Object.freeze({
  ...commonSource,
  'packages/mobile-app/scripts/ios-package-upload.cjs': '485513dc073a9798ad6cf73d1d454068a998a15c437220b214eef5e434b3f2df',
  'packages/mobile-app/scripts/deploy-ios.js': '32770aaa65cfa28a07972f5e8133cb7821c0162887f87284bf0b48b55bc14e4a',
  'scripts/deploy/ios-app-store-publication.cjs': '2e661031148ae63f7f8a36f6079414fd712b8af6966f0a3941dedff3a9bfb783',
});
const androidSource = Object.freeze({
  ...commonSource,
  'packages/mobile-app/scripts/deploy-android.js': 'ffaf9c7962286edd149670f307e0545c37ae8c7bc464426591856f10e0373315',
  'packages/mobile-app/scripts/android-package-production.cjs': '4f595a433b0e26c0226be1f7c6b3773aaa06f3f9af34df0d489d4b3197ec92ce',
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
    // Reviewed adapters bind the exact saved native artifact. iOS refuses an
    // unresolved upload checkpoint; Android reconciles provider digest/version
    // and the internal track, then journals its no-upload production edit.
    let productionSupported = false;
    if (process.platform === 'darwin' && pkg.scripts?.['deploy:production'] === 'node scripts/package-commands.cjs production') {
      try { productionSupported = Object.entries(platform === 'ios' ? iosSource : androidSource).every(([file, digest]) => hash(authored(directory, sourceCommit, file)) === digest); }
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
