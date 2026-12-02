#!/usr/bin/env node
'use strict';
// Build/export only. No Store upload, review, production receipts or publication.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const {execFileSync, spawnSync} = require('node:child_process');
const operatorSource = path.resolve(__dirname, '../../..');
const bundleId = 'ai.aglit.mobile.staging', teamId = 'JXF6MR68Q8';
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function readJson(file) {
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid()||stat.size>1024**2)throw Error('Owned bounded staging descriptor required');
  return JSON.parse(fs.readFileSync(file,'utf8'));
}
function readPlist(file) {
  return JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',file],{encoding:'utf8',timeout:10000,maxBuffer:1024**2}));
}
function inspect(output, registration) {
  const pipeline=fs.realpathSync(path.join(os.homedir(),'.aglit-ai/pipelines'));
  if(!path.isAbsolute(output)||!output.startsWith(pipeline+path.sep)||fs.realpathSync(output)!==output)throw Error('Canonical prepared staging output required');
  const receipt=readJson(path.join(output,'staging-client.json'));
  if(receipt.kind!=='aglit-isolated-staging-client-v1'||receipt.bundleId!==bundleId||receipt.platform!=='ios'||receipt.appOrigin!=='https://staging.aglit.ai'||receipt.javascriptSource!=='frozen-commit'||receipt.metroOrigin!==null||receipt.releaseConfiguration!=='Release'||!/^[a-f0-9]{40}$/.test(receipt.sourceCommit)||!/^[1-9][0-9]{0,8}$/.test(receipt.build))throw Error('Exact frozen iOS staging candidate required');
  const source=path.join(output,'source'), mobile=path.join(source,'packages/mobile-app'), ios=path.join(mobile,'ios');
  if(fs.realpathSync(source)!==source||fs.realpathSync(mobile)!==mobile||fs.realpathSync(ios)!==ios||fs.existsSync(path.join(source,'.git')))throw Error('Original generated staging source snapshot required');
  const admittedRegistration=require('./prepare-staging-client.cjs').readRegistration(registration,'ios');
  if(receipt.registrationSha256!==admittedRegistration.registrationSha256||receipt.firebaseSha256!==sha(admittedRegistration.firebase))throw Error('Staging registration changed after preparation');
  if(receipt.firebaseSha256!==sha(fs.readFileSync(path.join(ios,'AglitAI/GoogleService-Info.plist'))))throw Error('Prepared staging Firebase configuration changed');
  const application=JSON.parse(fs.readFileSync(path.join(mobile,'app.json'),'utf8'));
  if(application.expo?.ios?.bundleIdentifier!==bundleId||application.expo?.scheme!=='aglit-ai-staging'||application.expo?.ios?.buildNumber!==receipt.build)throw Error('Prepared native staging identity changed');
  const env={...process.env};
  for(const key of Object.keys(env))if(key.startsWith('EXPO_PUBLIC_')||['AGLIT_PACKAGE_CD_SOURCE_COMMIT','AGLIT_MOBILE_PACKAGE_SOURCE_COMMIT','AGLIT_PIPELINE_RESOURCE_JOB_ID','AGLIT_IOS_PROJECT_ARCHIVE','SKIP_BUNDLING'].includes(key))delete env[key];
  for(const line of fs.readFileSync(path.join(output,'staging.env'),'utf8').trim().split('\n')){
    const index=line.indexOf('='),key=line.slice(0,index),value=JSON.parse(line.slice(index+1));
    if(index<1||!/^(EXPO_PUBLIC_[A-Z_]+|NODE_ENV|EXPO_NO_DOTENV|AGLIT_DEV_AUTO_CONNECT_METRO|APPLE_BUNDLE_ID)$/.test(key)||typeof value!=='string'||/[\r\n\0]/.test(value))throw Error('Closed public staging build environment required');
    env[key]=value;
  }
  if(env.NODE_ENV!=='production'||env.APPLE_BUNDLE_ID!==bundleId||env.AGLIT_DEV_AUTO_CONNECT_METRO!=='0'||env.EXPO_PUBLIC_API_BASE_URL_IOS!=='https://staging.aglit.ai/api'||env.EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_IOS!=='https://staging.aglit.ai'||env.EXPO_NO_DOTENV!=='1')throw Error('Staging build endpoints differ');
  Object.assign(env,{CI:'1',LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8',RCT_NO_LAUNCH_PACKAGER:'1',RAYON_NUM_THREADS:'1'});
  return {receipt,source,mobile,ios,application,env};
}
function nativeInputProof(args) {
  const flag=args.find(value=>value.startsWith('AGLIT_MOBILE_CODEX_LDFLAGS='));
  const library=/^AGLIT_MOBILE_CODEX_LDFLAGS="([^"\r\n]+)"(?: |$)/.exec(flag??'')?.[1];
  if(!library||!path.isAbsolute(library))throw Error('Original device-native Codex library required');
  const cohort=path.resolve(path.dirname(library),'../../..');
  if(!/^[a-f0-9]{64}$/.test(path.basename(cohort))||cohort!==path.join(os.homedir(),'.aglit-ai/pipelines/mobile-native-ios/cohorts',path.basename(cohort))||fs.realpathSync(cohort)!==cohort)throw Error('Original owned device-native cohort required');
  const file=path.join(cohort,'manifest.json'),manifest=readJson(file),bytes=fs.readFileSync(file);
  if(manifest.owner!=='aglit-mobile-release-native-v1'||manifest.fingerprint!==path.basename(cohort)||JSON.stringify(manifest.xcodebuildArgs)!==JSON.stringify(args)||manifest.artifacts?.codex?.path!==library)throw Error('Native archive inputs changed');
  for(const artifact of Object.values(manifest.artifacts)){
    const stat=fs.lstatSync(artifact.path);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid()||stat.size!==artifact.bytes)throw Error('Original native artifact required');
    const fd=fs.openSync(artifact.path,'r'),hash=crypto.createHash('sha256'),buffer=Buffer.alloc(1024**2);
    try{let count;while((count=fs.readSync(fd,buffer,0,buffer.length,null))>0)hash.update(buffer.subarray(0,count));}
    finally{fs.closeSync(fd);}
    if(hash.digest('hex')!==artifact.sha256)throw Error('Native archive artifact changed');
  }
  return {bytes,receipt:{kind:'aglit-staging-device-native-inputs-v1',fingerprint:manifest.fingerprint,manifestSha256:sha(bytes)}};
}
function signingConfiguration(file) {
  const config=readJson(file);
  if(Object.keys(config).sort().join(',')!=='certificateSha1,keychain,profiles,teamId,version'||config.version!==1||config.teamId!==teamId||!/^[a-fA-F0-9]{40}$/.test(config.certificateSha1)||typeof config.keychain!=='string'||!path.isAbsolute(config.keychain))throw Error('Explicit original staging signer and profiles required');
  const key=fs.lstatSync(config.keychain);
  if(!key.isFile()||key.isSymbolicLink()||key.uid!==process.getuid()||key.mode&0o077)throw Error('Original private signing keychain required');
  // Preserve the original three-profile descriptor for older admitted runs.
  const originalBundleIds={
    app:bundleId,
    notificationService:bundleId+'.NotificationServiceV2',
    voiceLiveActivity:bundleId+'.VoiceLiveActivityV2',
  };
  if(!config.profiles||Object.keys(config.profiles).sort().join(',')!==Object.values(originalBundleIds).sort().join(','))throw Error('Exact original staging distribution profiles required');
  const bundleIds={...originalBundleIds,notificationContent:bundleId+'.NotificationContent'};
  const profileFiles={
    ...config.profiles,
    [bundleIds.notificationContent]:path.join(os.homedir(),'.aglit-ai/staging/mobile-ios-notification-content.mobileprovision'),
  };
  const profiles={};
  for(const bundle of Object.values(bundleIds)){
    const file=profileFiles[bundle];
    if(typeof file!=='string'||!path.isAbsolute(file))throw Error('Explicit installed staging profile path required');
    const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid()||stat.size>1024**2)throw Error('Original bounded local staging profile required');
    const raw=execFileSync('/usr/bin/security',['cms','-D','-i',file],{stdio:['ignore','pipe','pipe'],timeout:10000,maxBuffer:1024**2});
    const parsed=JSON.parse(execFileSync('/usr/bin/python3',['-c',`import plistlib,json,sys,hashlib
p=plistlib.loads(sys.stdin.buffer.read())
print(json.dumps({'name':p.get('Name'),'expiry':str(p.get('ExpirationDate')),'devices':p.get('ProvisionedDevices'),'allDevices':p.get('ProvisionsAllDevices',False),'entitlements':p.get('Entitlements'),'certificates':[hashlib.sha1(c).hexdigest() for c in p.get('DeveloperCertificates',[])]}))`],{input:raw,encoding:'utf8',timeout:10000,maxBuffer:1024**2}));
    const e=parsed.entitlements;
    if(e?.['application-identifier']!==teamId+'.'+bundle||e['get-task-allow']!==false||JSON.stringify(e['com.apple.security.application-groups'])!==JSON.stringify(['group.'+bundleId+'.shared'])||parsed.devices||parsed.allDevices||typeof parsed.name!=='string'||!parsed.name||!Number.isFinite(Date.parse(parsed.expiry))||Date.parse(parsed.expiry)<=Date.now()||!parsed.certificates.includes(config.certificateSha1.toLowerCase())||bundle===bundleId&&e['aps-environment']!=='production')throw Error('Exact App Store staging profile/entitlements/signer required');
    profiles[bundle]={name:parsed.name,path:file,certificateFingerprints:parsed.certificates};
  }
  const identities=execFileSync('/usr/bin/security',['find-identity','-v','-p','codesigning',config.keychain],{encoding:'utf8',timeout:10000});
  if(!identities.toLowerCase().includes(config.certificateSha1.toLowerCase()))throw Error('Original local distribution signing identity unavailable');
  return {...config,bundleId,bundleIds,hasDistributionProfiles:true,distributionProfiles:profiles,distributionCertificate:config.certificateSha1.toUpperCase()};
}
// Cache ownership is operator policy, not frozen application source. Older
// source snapshots must not restore an obsolete per-source compiler pool.
function acquireStagingCompilerCache(ios,env) {
  return require('./ios-native-compiler-cache.cjs').acquireCompilerCache(ios,env);
}
async function run(action,output,registration,signingFile) {
  if(process.platform!=='darwin'||!['archive','build','export'].includes(action))throw Error('Native macOS build or export action required');
  const candidate=inspect(output,registration), signing=action==='archive'?null:signingConfiguration(signingFile);
  if(!process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID){
    const result=spawnSync(process.execPath,[path.join(operatorSource,'scripts/deploy/with-heavy-deploy-lease.js'),'--label','mobile-staging-ios','--',process.execPath,__filename,action,output,'--registration',registration,...(action==='archive'?[]:['--signing',signingFile])],{cwd:operatorSource,stdio:'inherit',env:process.env});
    if(result.status!==0)throw Object.assign(Error('Staging native admission failed'),{exitCode:result.status===75?75:1});return;
  }
  const {source,mobile,ios,receipt,application,env}=candidate;
  const archive=path.join(output,'AglitStaging.xcarchive'), archiveReceipt=path.join(output,'archive-completed.json'), exported=path.join(output,'export');
  const scene=require(path.join(source,'scripts/mobile/ios-scene-lifecycle.cjs'));
  scene.validateSource({iosRoot:ios,kind:'staging'});
  if(action==='build'||action==='archive'){
    if(fs.existsSync(archive)||fs.existsSync(archiveReceipt)||fs.existsSync(exported))throw Error('Preserve the original staging build output; use its verified export action or retire closed generated output');
    // Dependencies/Pods are prepared through the existing frozen install before this action.
    // Xcode's Release archive builds the embedded JS and assets. Validate that
    // archive below instead of running a separate Metro export and discarding it.
    const previous={...process.env};Object.assign(process.env,env);
    try {require(path.join(source,'scripts/mobile/prepare-build-source.cjs')).prepareBuildSource(source);}
    finally {for(const key of Object.keys(process.env))if(!Object.hasOwn(previous,key))delete process.env[key];Object.assign(process.env,previous);}
    const nativeEnvironment={...process.env};Object.assign(process.env,env);let args;
    try {args=require(path.join(source,'scripts/mobile/device-native-inputs.cjs')).prepareDeviceNativeInputs(source);}
    finally {for(const key of Object.keys(process.env))if(!Object.hasOwn(nativeEnvironment,key))delete process.env[key];Object.assign(process.env,nativeEnvironment);}
    const nativeInputs=nativeInputProof(args);
    const cache=acquireStagingCompilerCache(ios,env);
    try{
      execFileSync('xcodebuild',['archive','-showBuildTimingSummary','-workspace','AglitAI.xcworkspace','-scheme','AglitAI','-configuration','Release','-sdk','iphoneos','-destination','generic/platform=iOS','-derivedDataPath',cache.directory,'-archivePath',archive,'-jobs','1','CODE_SIGNING_ALLOWED=NO','CODE_SIGNING_REQUIRED=NO','CODE_SIGN_IDENTITY=','CURRENT_PROJECT_VERSION='+receipt.build,'MARKETING_VERSION='+application.expo.version,'DEVELOPMENT_TEAM='+teamId,'AppIdentifierPrefix='+teamId+'.','APS_ENVIRONMENT=production','COMPILER_INDEX_STORE_ENABLE=NO','CLANG_INDEX_STORE_ENABLE=NO',...cache.nativeCacheArguments(),...args],{cwd:ios,env,stdio:'inherit',timeout:2*60*60*1000});
      cache.close();
    }catch(error){
      try{cache.closeAfterFailure();}catch(cleanupError){console.error(cleanupError.message);}
      throw error;
    }
    const app=path.join(archive,'Products/Applications/AglitAI.app');
    const identity=scene.validateArchive({appPath:app,expectedBundleId:bundleId,expectedVersion:application.expo.version,expectedBuild:receipt.build,kind:'staging'});
    const info=readPlist(path.join(app,'Info.plist'));
    if(nativeInputProof(args).receipt.manifestSha256!==nativeInputs.receipt.manifestSha256)throw Error('Native inputs changed during archive');
    fs.writeFileSync(path.join(output,'native-inputs.json'),nativeInputs.bytes,{flag:'wx',mode:0o600});
    fs.writeFileSync(archiveReceipt,JSON.stringify({kind:'aglit-staging-unsigned-archive-v1',sourceCommit:receipt.sourceCommit,...identity,nativeInputs:nativeInputs.receipt,binarySha256:sha(fs.readFileSync(path.join(app,info.CFBundleExecutable))),javascriptSha256:sha(fs.readFileSync(path.join(app,'main.jsbundle')))},null,2)+'\n',{flag:'wx',mode:0o600});
  }
  // Unsigned archive creation and credential-backed export are separate phases.
  // The file signer verifies the archived identity and native signatures before upload.
  if(action==='archive'){console.log(JSON.stringify(readJson(archiveReceipt)));return;}
  const saved=readJson(archiveReceipt), app=path.join(archive,'Products/Applications/AglitAI.app'), info=readPlist(path.join(app,'Info.plist'));
  if(saved.kind!=='aglit-staging-unsigned-archive-v1'||saved.sourceCommit!==receipt.sourceCommit||saved.bundleId!==bundleId||saved.build!==receipt.build||saved.binarySha256!==sha(fs.readFileSync(path.join(app,info.CFBundleExecutable)))||saved.javascriptSha256!==sha(fs.readFileSync(path.join(app,'main.jsbundle'))))throw Error('Original unsigned staging archive changed; preserve it rather than replay signing');
  if(fs.existsSync(exported))throw Error('Original staging export exists; preserve its outcome');
  fs.mkdirSync(exported,{mode:0o700});
  // Reuse existing protected signing and entitlement admission, never export keys.
  Object.assign(process.env,env,{AGLIT_IOS_CODE_SIGN_KEYCHAIN:signing.keychain,APPLE_TEAM_ID:teamId,APPLE_BUNDLE_ID:bundleId});
  const native=require(path.join(source,'packages/mobile-app/scripts/deploy-ios.js'));
  native.signImportedArchive(archive,exported,signing);
  const ipa=native.exportArchive(archive,exported,signing,saved,{internalOnly:true,allowProvisioningUpdates:false});
  const identity=native.assertExportedIpaApnsEnvironment(ipa);
  if(identity.bundleId!==bundleId||identity.build!==receipt.build||identity.version!==application.expo.version)throw Error('Exported staging native identity differs');
  const result={kind:'aglit-staging-ios-build-v1',sourceCommit:receipt.sourceCommit,...identity,ipa,sha256:sha(fs.readFileSync(ipa)),internalOnly:true,uploaded:false};
  fs.writeFileSync(path.join(output,'staging-build.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
  // Retire superseded prepared inputs only after the replacement IPA is verified.
  // The normal transaction owns this lifecycle; no background cleanup job is added.
  try { console.log(JSON.stringify(require('./mobile-preparation-lifecycle.cjs').createLifecycle().complete(output))); }
  catch (error) { console.error('Prepared-input retirement deferred: '+error.message); }
  console.log(JSON.stringify(result));
}
module.exports={run,acquireStagingCompilerCache};
if(require.main===module){
  const [action,output,registrationFlag,registration,signingFlag,signingFile,...extra]=process.argv.slice(2);
  if(registrationFlag!=='--registration'||!registration||extra.length||(action==='archive'?(signingFlag!==undefined||signingFile!==undefined):(signingFlag!=='--signing'||!signingFile)))throw Error('Usage: build-staging-client.cjs archive PREPARED_OUTPUT --registration JSON; build|export additionally require --signing JSON');
  run(action,output,registration,signingFile).catch(error=>{console.error(error.message);process.exitCode=error.exitCode||1;});
}
