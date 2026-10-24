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
  'packages/mobile-app/scripts/deploy-ios.js': '930951a63d680754f9fb9fa43d4cacad21fc504c09ed83119f46e08fe7b5a337',
  'scripts/deploy/ios-app-store-publication.cjs': '2e661031148ae63f7f8a36f6079414fd712b8af6966f0a3941dedff3a9bfb783',
});
const androidSource = Object.freeze({
  ...commonSource,
  'packages/mobile-app/scripts/deploy-android.js': 'ffaf9c7962286edd149670f307e0545c37ae8c7bc464426591856f10e0373315',
  'packages/mobile-app/scripts/android-package-production.cjs': '4f595a433b0e26c0226be1f7c6b3773aaa06f3f9af34df0d489d4b3197ec92ce',
});
// Continuous adapters are admitted as a separate exact source closure. Older
// retained artifacts keep their previously reviewed continuation capability.
const continuousCommonSource = Object.freeze({
  'packages/mobile-app/scripts/package-commands.cjs': '31f7439c14ac8dbc913c7a79a59a710ffb1465806052dc93bc31ff47a6598ad3',
  'packages/mobile-app/scripts/package-receipt-custody.cjs': '18fb021873f403d5cc55988a663f7626db7c5b429b8a0374d4bab00ad6369436',
  'scripts/deploy/mobile-release-version.cjs': '64587a4696e25ad42d6e6eed0f14183a1c788ec07500e94c352a7daad4184019',
  'scripts/deploy/package-release-version.cjs': '4c0627cd67974ae21251d88a644b4c70261cf70ba7970bf63e7aa43ca1a0fb36',
  'scripts/deploy/ios-release-window.cjs': '6b5d318ec966b39946f4a7c73c8dd670b2e4af7ad7209295f15d47642139b630',
});
const continuousIosSource = Object.freeze({
  ...continuousCommonSource,
  'packages/mobile-app/scripts/ios-package-upload.cjs': '34744235a1816f2a409603fab287389b98506c79c36d8206398c9d16c1a8f6db',
  'packages/mobile-app/scripts/deploy-ios.js': '4a0661526fe73544f13f6be4509428f2470d5c16bfe3e261bd55ea22700893ed',
  'scripts/deploy/ios-app-store-publication.cjs': '2e661031148ae63f7f8a36f6079414fd712b8af6966f0a3941dedff3a9bfb783',
});
const continuousAndroidSource = Object.freeze({
  ...continuousCommonSource,
  'packages/mobile-app/scripts/deploy-android.js': 'c55d416330220c5651f7f474655f8085515b2cd6c72407c61056fb4736ce2a0b',
  'packages/mobile-app/scripts/android-package-production.cjs': '1ca54b5caeb28ac4fc24d9b25da1a546e93e146dbd5a3a7e45be510637d7e98e',
  'packages/mobile-app/scripts/android-package-identity.cjs': '730a184f0bd0a4de287f5be30b0791df4e16421291ad19730c9f2cf737bc6068',
});
// Provider-baseline allocations have a separate exact closure; retained
// authored/history candidates keep their existing continuation capability.
const allocatedCommonSource = Object.freeze({
  ...continuousCommonSource,
  'packages/mobile-app/scripts/package-commands.cjs': '957b9cfe51012240f4b5f7dd4e47f99b1bd9f16a93bd75624c42e49a39a0b4de',
  'scripts/deploy/mobile-release-version.cjs': '25d43b43ce0ff19733136f99e5f13f4903f01d6f8267bb8fb3d839a5c8bed073',
  'scripts/deploy/mobile-version-allocation.cjs': 'd2fa2bfb4990ba36271a1fbeffab8626c6cb31a60749d88efd70a288c2eeabe2',
  'scripts/deploy/package-receipt-files.cjs': '9b6094eb795a8cf5a4d799f9808d1ec467e12680c81d37b4949a2c960bce5580',
});
const allocatedIosSource = Object.freeze({
  ...continuousIosSource,
  ...allocatedCommonSource,
  'packages/mobile-app/scripts/ios-package-upload.cjs': '1c8e686f7c95b829280e963fcbef8bbcec8f1e8f2b4ba4dfd8478403b58690fe',
  'packages/mobile-app/scripts/deploy-ios.js': '725248d105e3f80817a559ba11ad416657b91da2f41561c09d7092359c4e76fb',
});
const allocatedAndroidSource = Object.freeze({
  ...continuousAndroidSource,
  ...allocatedCommonSource,
  'packages/mobile-app/scripts/android-package-production.cjs': 'b7e4e9c085dc4c606e5874f86677fd61e579163edc5f85236a142afba94058fa',
  'packages/mobile-app/scripts/deploy-android.js': '8c3bd450ea359217ddd49ade012f4b678a37b262ce25805c244d32d0952bf6a6',
});
function git(directory, args) {
  return execFileSync('git', ['--no-optional-locks', ...args], {cwd:directory,timeout:5000,maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0'}});
}
function authored(directory, sourceCommit, relative) {
  const file = path.join(directory, relative), stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2*1024*1024 || fs.realpathSync(file) !== file) throw Error('Frozen mobile source unavailable');
  const bytes = fs.readFileSync(file);
  if (!git(directory, ['show', sourceCommit + ':' + relative]).equals(bytes)) throw Error('Mobile source changed');
  return bytes;
}
// Already built allocated artifacts retain their exact reviewed continuation.
// The standalone configuration-reader fix is a separate immutable recipe.
const standaloneAllocatedCommonSource=Object.freeze({
  ...allocatedCommonSource,
  'scripts/deploy/mobile-version-allocation.cjs':'a587c2a5b380228ee336928bbc59cb3e9a666c41cce4ca3dfcdf79936fc588d9',
});
const standaloneAllocatedIosSource=Object.freeze({...allocatedIosSource,...standaloneAllocatedCommonSource});
const standaloneAllocatedAndroidSource=Object.freeze({...allocatedAndroidSource,...standaloneAllocatedCommonSource});
// Repeated store submissions retain their original target receipt. Keep older
// uploaded candidates admitted by their original recipe as well.
const repeatableAllocatedIosSource=Object.freeze({...standaloneAllocatedIosSource,
  'packages/mobile-app/scripts/deploy-ios.js':'15a9bb34f58c93a527e62815fccc4335b52fb54f1360fde82b7dc1c6eb562261',
});
const packagePreparedSource=Object.freeze({...standaloneAllocatedCommonSource,
  'packages/mobile-app/scripts/package-commands.cjs':'21ed1b37bfee8427dc9225d4bebe7078711cb1cc02c925ccf8bb2605ec62e6ac',
  'scripts/deploy/package-build-dependencies.cjs':'cc05963c04db54db2955c1e04b839bac2b79c81c717ea2a3429661890cc2e1af',
});
const packagePreparedIosSource=Object.freeze({...repeatableAllocatedIosSource,...packagePreparedSource});
const packagePreparedAndroidSource=Object.freeze({...standaloneAllocatedAndroidSource,...packagePreparedSource});
const artifactSelectedSource=Object.freeze({
  'packages/mobile-app/scripts/package-commands.cjs':'cd38c0ccf356ab0ece31ba203021f480ba1de354ca7d4cebd29f1de341d66653',
  'packages/mobile-app/scripts/package-platform.cjs':'dba1c33f5f70867c07a7e36229e383eefc04668fb892d2203bdd5b7fac809253',
});
const artifactSelectedIosSource=Object.freeze({...packagePreparedIosSource,...artifactSelectedSource});
const artifactSelectedAndroidSource=Object.freeze({...packagePreparedAndroidSource,...artifactSelectedSource});
// Explicitly admit the reviewed automatic older-pending iOS replacement closure.
const supersedingAllocatedIosSource=Object.freeze({...artifactSelectedIosSource,
  'packages/mobile-app/scripts/package-commands.cjs':'9d3fc7e0cfbe6917cf8e035e06d4a23e79d23f5da0617e12614245a56fff8afa',
  'packages/mobile-app/scripts/package-receipt-custody.cjs':'6cd6e101ea3c9d31e21778af13af607109313f2e5c7a86cebe8beec3b9f8fa0c',
  'scripts/deploy/package-build-dependencies.cjs':'f8fb7c308b1eb812fb739fda7ec5172c5fc821ccaa0cb9cb1912e4076ede4c03',
  'packages/mobile-app/scripts/deploy-ios.js':'883c7e321ed87dd24526a5e2a72ec3284dbdcc123f2adbcf57abea54aa8b93cf',
  'scripts/deploy/mobile-version-allocation.cjs':'7aa522a6deed4065e62c2c5acdf733bba21bc636b072b85b1adc14d23f286491',
  'scripts/deploy/ios-release-window.cjs':'5f9f4c204a0e963ddb6dd7253db1643e2fa3cd362e32fc8a52b175ea1cf0f1b4',
  'scripts/deploy/ios-release-supersession.cjs':'a693c9d0371e7396f1c3f739529ad49e3cc4e43ac79117c8a81581d92c385143',
  'scripts/deploy/ios-release-supersession.schema.json':'3cc0e75e0ad46953198f1bcd2fa744c78e1430dbeba223a3648fa920c769adc9',
});
function sourceCapability(target,sourceCommit,read){
  if (target.package !== 'packages/mobile-app' || !/^[a-f0-9]{40}$/.test(sourceCommit || '')) return undefined;
  const platform = target.buildScript === 'build:ios' ? 'ios' : target.buildScript === 'build:android' ? 'android' : undefined;
  if (!platform) return undefined;
  const pkg = JSON.parse(read('packages/mobile-app/package.json'));
  const stagingStage = platform === 'ios' ? 'testflight' : 'internal';
  if (pkg.name !== '@aglit-ai/mobile-app' || pkg.scripts?.[target.buildScript] !== 'node scripts/package-commands.cjs build --' + platform ||
      pkg.scripts?.['deploy:' + stagingStage] !== 'node scripts/package-commands.cjs ' + stagingStage + ' --' + platform) return undefined;
  let productionSupported = false;
  if (process.platform === 'darwin' && pkg.scripts?.['deploy:production'] === 'node scripts/package-commands.cjs production') {
    const closures=platform==='ios'?[iosSource,continuousIosSource,allocatedIosSource,standaloneAllocatedIosSource,repeatableAllocatedIosSource,packagePreparedIosSource,artifactSelectedIosSource,supersedingAllocatedIosSource]:[androidSource,continuousAndroidSource,allocatedAndroidSource,standaloneAllocatedAndroidSource,packagePreparedAndroidSource,artifactSelectedAndroidSource];
    productionSupported=closures.some(closure=>{try{return Object.entries(closure).every(([file,digest])=>hash(read(file))===digest);}catch{return false;}});
  }
  return {version:1,platform,sourceCommit,stagingStage,productionStage:'production',productionSupported};
}
function mobileReleaseCapability(target, sourceCommit) {
  if(target.package!=='packages/mobile-app'||!/^[a-f0-9]{40}$/.test(sourceCommit||''))return undefined;
  try {
    const directory = path.resolve(target.directory);
    if (fs.realpathSync(directory) !== directory || git(directory, ['rev-parse','--show-toplevel']).toString().trim() !== directory ||
        git(directory, ['rev-parse','HEAD']).toString().trim() !== sourceCommit) return undefined;
    return sourceCapability(target,sourceCommit,file=>authored(directory,sourceCommit,file));
  } catch { return undefined; }
}
/** Reporting only. A retained idle candidate may have an unaffected observed
 * descendant checkout; this projection never authorizes a package command. */
function reportingMobileReleaseCapability(target,sourceCommit,state){
  const current=mobileReleaseCapability(target,sourceCommit);if(current)return current;
  if(target.package!=='packages/mobile-app'||state?.phase!=='idle'||state.sha!==sourceCommit||state.deployedSha!==sourceCommit||!/^[a-f0-9]{40}$/.test(state.observedSha||'')||state.observedSha===sourceCommit)return undefined;
  try{
    const directory=path.resolve(target.directory);
    if(fs.realpathSync(directory)!==directory||git(directory,['rev-parse','--show-toplevel']).toString().trim()!==directory||git(directory,['rev-parse','HEAD']).toString().trim()!==state.observedSha||git(directory,['status','--porcelain','--untracked-files=no']).length)return undefined;
    git(directory,['merge-base','--is-ancestor',sourceCommit,state.observedSha]);
    return sourceCapability(target,sourceCommit,file=>git(directory,['show',sourceCommit+':'+file]));
  }catch{return undefined;}
}

module.exports = { mobileReleaseCapability, reportingMobileReleaseCapability };
