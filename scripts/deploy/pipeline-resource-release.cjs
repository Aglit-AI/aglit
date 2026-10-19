'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const {authorizePipelineRelease}=require('./pipeline-release-authorize.cjs');
const resource=process.argv[2],output=process.argv[3],root=path.resolve(__dirname,'../..');
const sha=process.env.AGLIT_DEPLOY_SOURCE_REVISION,jobId=process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID;
// LaunchAgents do not inherit the interactive shell's UTF-8 locale. CocoaPods
// normalizes paths before installation and rejects the default ASCII encoding.
if(resource==='testflight'){process.env.LANG='en_US.UTF-8';process.env.LC_ALL='en_US.UTF-8';process.env.AGLIT_IOS_PROJECT_ARCHIVE='1';}
if(!['public-worker','testflight','google-play','website','web-app','model-proxy','customer-download-mac','customer-download-win'].includes(resource)||!path.isAbsolute(output)||!/^[a-f0-9]{40}$/.test(sha||'')||!/^[A-Za-z0-9._-]{1,128}$/.test(jobId||'')||execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()!==sha)throw Error('Resource source provenance mismatch');
function run(exe,args,cwd=root){
 const stage=args.includes('pages')&&args.includes('deploy')?'publication':args.includes('build')||args.includes('build:app')?'compilation':args.includes('--upload-only')||args.includes('--submit-only')?'upload':args.includes('scripts/deploy/pipeline-cloud-ios.cjs')?'cloud-compile-export':args.includes('install')?'dependencies':null;
 const finish=stage?require('./build-stage.cjs').startStage(resource==='google-play'?'mobile-android':resource==='testflight'?'mobile-ios':['website','web-app'].includes(resource)?'web':'public-api',stage):()=>{};
 const result=spawnSync(exe,args,{cwd,env:process.env,stdio:'inherit'});finish(result.status===0?'succeeded':'failed');
 if(result.error||result.status!==0)throw Error('Resource release command failed; inspect its bounded runner log');
}
function preserveAndroidSigner(configRoot){
 const source=path.join(configRoot,'packages/mobile-app/android/app/release.keystore');
 const target=path.join(root,'packages/mobile-app/android/app/release.keystore');
 if(!['ANDROID_KEYSTORE_PASSWORD','ANDROID_KEY_ALIAS','ANDROID_KEY_PASSWORD'].every(key=>typeof process.env[key]==='string'&&process.env[key].trim()))throw Error('Existing Android signing credentials are required');
 const stat=fs.lstatSync(source);
 if(!stat.isFile()||stat.isSymbolicLink()||fs.realpathSync(source)!==source||stat.size===0||stat.size>1024*1024)throw Error('Existing private Android signer is unavailable or job signer already exists');
 const fd=fs.openSync(source,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const opened=fs.fstatSync(fd);
  if(opened.ino!==stat.ino||opened.dev!==stat.dev)throw Error('Android signer changed before admission');
  const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd);
  if(after.ino!==stat.ino||after.dev!==stat.dev||after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)throw Error('Android signer changed during admission');
  if(fs.existsSync(target)){
   const existing=fs.lstatSync(target);
   if(!existing.isFile()||existing.isSymbolicLink()||fs.realpathSync(target)!==target||process.platform!=='win32'&&(existing.mode&0o077))throw Error('Cached Android signer is not private');
  }else fs.writeFileSync(target,bytes,{flag:'wx',mode:0o600});
  const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
  if(digest(fs.readFileSync(target))!==digest(bytes))throw Error('Job Android signer differs from admitted operator signer');
 }finally{fs.closeSync(fd);}
}
function verifySharedGeneratedImports(){
 const typesRoot=path.join(root,'packages/types/src');
 const index=fs.readFileSync(path.join(typesRoot,'index.ts'),'utf8');
 for(const match of index.matchAll(/(?:from\s*|import\s*)['"](\.\/generated\/[^'"]+)['"]/g)){
  if(!fs.existsSync(path.join(typesRoot,match[1]+'.ts')))throw Error('Shared generated mobile contract is missing');
 }
}
function loadEnv(file){if(!fs.existsSync(file))return;for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/)){const match=line.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);if(match&&!process.env[match[1]])process.env[match[1]]=match[2].replace(/^(['"])(.*)\1$/,'$2');}}
function requireUnusedIosBuild(){
 const app=JSON.parse(fs.readFileSync(path.join(root,'packages/mobile-app/app.json'),'utf8'));
 const build=app.expo?.ios?.buildNumber;
 if(app.expo?.ios?.bundleIdentifier!=='ai.aglit.mobile'||!/^\d+$/.test(build))throw Error('Invalid mobile build identity');
 const observed=spawnSync(process.execPath,['packages/mobile-app/scripts/asc-status.js','--builds','--build',build,'--limit','5','--json'],{cwd:root,env:process.env,encoding:'utf8',timeout:45000,maxBuffer:256000});
 if(observed.status!==0)throw Error('Apple build observation unavailable; no upload started');
 const data=JSON.parse(observed.stdout.slice(observed.stdout.indexOf('{'))).builds,url=new URL(data.links.self);
 if(url.origin!=='https://api.appstoreconnect.apple.com'||url.pathname!=='/v1/builds'||url.searchParams.get('filter[app]')!=='6754395814'||url.searchParams.get('filter[version]')!==build||!Array.isArray(data.data)||data.data.length||data.meta?.paging?.total!==0)throw Error('This build is already uploaded or its availability is unverified; preserve it');
}
function internalIosTestFlightGroups(){
 const observed=spawnSync(process.execPath,['packages/mobile-app/scripts/asc-status.js','--beta-groups','--json'],{cwd:root,env:process.env,encoding:'utf8',timeout:45000,maxBuffer:256000});
 if(observed.status!==0)throw Error('Existing internal TestFlight groups could not be verified');
 const groups=JSON.parse(observed.stdout.slice(observed.stdout.indexOf('{'))).betaGroups,url=new URL(groups.links.self);
 if(url.origin!=='https://api.appstoreconnect.apple.com'||url.pathname!=='/v1/apps/6754395814/betaGroups'||!Array.isArray(groups.data)||groups.links.next)throw Error('Unbound internal TestFlight group observation');
 const ids=groups.data.filter(g=>g.attributes?.isInternalGroup===true).map(g=>g.id);
 if(!ids.length||ids.some(id=>typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)))throw Error('An existing internal TestFlight group is required');
 return ids.join(',');
}
function artifactMetadata(file){
 const stat=fs.lstatSync(file),canonical=fs.realpathSync(file),canonicalOutput=fs.realpathSync(output);
 if(!stat.isFile()||stat.isSymbolicLink()||canonical!==file||canonicalOutput!==output||!canonical.startsWith(output+path.sep))throw Error('Release artifact or its ancestors are not private regular paths');
 const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(65536),fd=fs.openSync(file,'r');
 try{let count;while((count=fs.readSync(fd,buffer,0,buffer.length,null))>0)hash.update(buffer.subarray(0,count));const after=fs.fstatSync(fd);if(after.ino!==stat.ino||after.dev!==stat.dev||after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)throw Error('Release artifact changed during hashing');}finally{fs.closeSync(fd);}
 return {file:path.relative(output,file),sha256:hash.digest('hex')};
}
function iosArtifactMetadata(file){
 const metadata=artifactMetadata(file);
 // Read only the known app plist. Xcode DerivedData and xcarchive contain
 // legitimate symlinks and never participate in artifact discovery.
 const plist=execFileSync('unzip',['-p',file,'Payload/AglitAI.app/Info.plist'],{maxBuffer:256000,timeout:20000});
 const converted=spawnSync('plutil',['-convert','json','-o','-','-'],{input:plist,encoding:'utf8',timeout:10000,maxBuffer:256000});
 if(converted.status!==0)throw Error('Exported IPA metadata could not be verified');
 const native=JSON.parse(converted.stdout),version=JSON.parse(fs.readFileSync(path.join(root,'packages/mobile-app/package.json'),'utf8')).version;
 const sourcePlist=fs.readFileSync(path.join(root,'packages/mobile-app/ios/AglitAI/Info.plist'),'utf8');
 const build=sourcePlist.match(/<key>CFBundleVersion<\/key>\s*<string>(\d+)<\/string>/)?.[1];
 if(!build||native.CFBundleShortVersionString!==version||String(native.CFBundleVersion)!==build||typeof native.CFBundleIdentifier!=='string')throw Error('Exported IPA version/build differs from the frozen source');
 return {...metadata,version,build,bundleId:native.CFBundleIdentifier};
}
(async()=>{
 // Resolve the authenticated operation before adopting any shared build lane.
 // Listener preparation uses this frozen source and its private release-tooling
 // checkout; an uncertain Worker publication retains its lane and generated bytes.
 const preparation=await require('./pipeline-release-authorize.cjs').authorizePipelineListenerPreparation();
 if(preparation?.listenerUpdateOnly===true){
  if(resource!=='public-worker'||preparation.authorized!==false||preparation.listenerPreparationAuthorized!==true||preparation.sourceSha!==sha)throw Error('Original listener-only workflow required');
  const listener=require('./pipeline-listener-update.cjs');let listenerReceipt;
  try{listenerReceipt=await listener.updateListener({root,output,jobId,source:sha,authorization:preparation});}
  catch(error){console.error('AGLIT_PIPELINE_LISTENER_FAILURE='+listener.classifyListenerFailure(String(error.message)));throw error;}
  fs.writeFileSync(path.join(output,'resource-receipt.json'),JSON.stringify({version:1,jobId,sha,resourceId:resource,operation:'listener-update',createdAt:Date.now(),evidence:'Original build and command listeners loaded reviewed source '+sha+'; no Worker publication performed',artifacts:[],listenerReceipt})+'\n',{flag:'wx',mode:0o600});return;
 }
 if(await require('./pipeline-selected-source-cache.cjs').runCachedResource({resource,output,sha,jobId}))return;
 const authorization=await authorizePipelineRelease();
 if(authorization?.compileOnly){
  if(resource!=='testflight'||authorization.resume||authorization.submitForReview||authorization.pairedMobileRelease||process.env.AGLIT_PIPELINE_DEPENDENCIES_READY!=='1')throw Error('Invalid compilation-only Pipeline job');
  run('pnpm',['--filter','@aglit-ai/types','run','generate:interfaces']);verifySharedGeneratedImports();
  run(process.execPath,['scripts/deploy/pipeline-local-ios.cjs',output,'--compile-only']);
  const measurement=JSON.parse(fs.readFileSync(path.join(output,'cache-measurement.json'),'utf8'));
  if(measurement.source!==sha||measurement.runId!==jobId||measurement.signed!==false||measurement.uploaded!==false||fs.existsSync(path.join(output,'ios')))throw Error('Compilation-only output mismatch');
  const evidence=`Native cache check: ${(measurement.elapsedMs/1000).toFixed(1)}s compile; ${measurement.directHits+measurement.preprocessedHits} cache hits, ${measurement.misses} misses, ${measurement.cacheableCalls} cacheable calls; no signing or upload`;
  await authorizePipelineRelease();
  fs.writeFileSync(path.join(output,'resource-receipt.json'),JSON.stringify({version:1,jobId,sha,resourceId:resource,compileOnly:true,createdAt:Date.now(),evidence,artifacts:[],measurement})+'\n',{flag:'wx',mode:0o600});return;
 }
 const configRoot=process.env.AGLIT_DEPLOY_CONFIG_ROOT;if(!configRoot||!path.isAbsolute(configRoot))throw Error('Operator configuration unavailable');
 loadEnv(path.join(configRoot,'.env.shared'));loadEnv(path.join(configRoot,'.env.production'));loadEnv(path.join(configRoot,'.env.local'));loadEnv(path.join(configRoot,'packages/mobile-app/.env.local'));
 // Keep private keys in the existing operator store; source worktrees never
 // receive copied key files or reinterpret relative paths inside release source.
 for(const key of ['APP_STORE_CONNECT_KEY_PATH','APP_STORE_CONNECT_PRIVATE_KEY_PATH','APP_STORE_CONNECT_API_KEY_PATH','ASC_KEY_PATH','GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH'])if(process.env[key]&&!path.isAbsolute(process.env[key]))process.env[key]=path.resolve(configRoot,'packages/mobile-app',process.env[key]);

 if(['customer-download-mac','customer-download-win'].includes(resource)){
  const download=require('./pipeline-customer-download-release.cjs');
  await download.release({root,output,run:download.runNative});return;
 }

 if(['testflight','google-play'].includes(resource)){
  if(!process.env.AGLIT_DEPLOY_WORK_DIR)throw Error('Persistent mobile cache root is required');
  Object.assign(process.env,require('./pipeline-build-cache.cjs').buildCacheEnvironment(process.env.AGLIT_DEPLOY_WORK_DIR,root,output));
 }
 let evidence,artifacts=[],testFlightGroups,publicationProof;
 if(resource==='public-worker'){
  const proofFile=path.join(output,'public-worker-publication-proof.json');
  process.env.AGLIT_PIPELINE_PUBLICATION_PROOF=proofFile;
  run(process.execPath,['packages/pipeline-app/scripts/deploy.cjs']);
  publicationProof=require('./pipeline-public-worker-publication.cjs').readPublication(proofFile,{root,jobId,source:sha});
  evidence='Workers published; production hosted UI matched every built entry asset; credential scan passed';
 }else if(resource==='model-proxy'){
  if(process.env.AGLIT_PIPELINE_DEPENDENCIES_READY!=='1')throw Error('Native model proxy compilation is required');
  const config=JSON.parse(fs.readFileSync(process.env.AGLIT_PIPELINE_RUNNER_CONFIG));
  evidence=await require('./pipeline-model-proxy.cjs').release({config,root,output,jobId,source:sha});
 }else if(['website','web-app'].includes(resource)){
  const webRoot=path.join(root,'packages/web-app');
  const bundle=resource==='website'?'dist':'dist-app';
  const pm=require('./native-package-manager.cjs').nativePackageManager('pnpm');
  const pnpm=(args,cwd=root)=>run(pm.executable,[...pm.args,...args],cwd);
  if(process.env.AGLIT_PIPELINE_DEPENDENCIES_READY!=='1')throw Error('Pipeline dependency preparation is required');
  pnpm(['--filter','@aglit-ai/types','run','generate:interfaces']);
  pnpm(['--filter','@aglit-ai/types','exec','tsc']);
  pnpm(['--filter','@aglit-ai/crypto','run','build']);
  pnpm(['--filter','@aglit-ai/public-api-client','run','build']);
  pnpm(['--filter','@aglit-ai/web-app','run',resource==='website'?'build':'build:app']);
  // Nx can correctly restore unchanged assets across source revisions. Stamp
  // delivery provenance after restoration so the public revision cannot be stale.
  fs.writeFileSync(path.join(webRoot,bundle,'release.json'),JSON.stringify({version:1,entry:resource==='website'?'website':'app',revision:sha})+'\n');
  run(process.execPath,['scripts/deploy/security-scan-web.js','--dirs',path.join(webRoot,bundle)]);
  await authorizePipelineRelease();
  // Frozen built files are the exact upload input; Wrangler does not rebuild Pages.
  run(process.execPath,[path.join(root,'scripts/deploy/with-cloudflare-token.mjs'),'--',pm.executable,...pm.args,'exec','wrangler','pages','deploy',bundle,
    '--project-name='+ (resource==='website'?'aglit-home':'aglit-app'),'--branch=main','--commit-hash='+sha,'--commit-dirty'],webRoot);
  evidence='Cloudflare Pages publication completed for exact source '+sha+'; credential scan passed';
 }else{
  const script=resource==='testflight'?'packages/mobile-app/scripts/deploy-ios.js':'packages/mobile-app/scripts/deploy-android.js';
  if(!fs.readFileSync(path.join(root,script),'utf8').includes('authorizePipelineRelease'))throw Error('Source predates guarded Pipeline store upload support');
  if(resource==='testflight'){
   run('xcodebuild',['-version']);run('pod',['--version']);
   requireUnusedIosBuild();testFlightGroups=internalIosTestFlightGroups();
  }else preserveAndroidSigner(configRoot);
  if(process.env.AGLIT_PIPELINE_DEPENDENCIES_READY!=='1')throw Error('Pipeline dependency preparation is required');
  run('pnpm',['--filter','@aglit-ai/types','run','generate:interfaces']);
  verifySharedGeneratedImports();
  await authorizePipelineRelease();
  if(resource==='testflight'){
   const iosOutput=path.join(output,'ios');
   if(fs.existsSync(iosOutput))throw Error('iOS release output must be a fresh per-job directory');
   // Existing retained cloud artifacts keep their exact recovery/admission path.
   // Every new compile runs on the managed release Mac with persistent caches.
   run(process.execPath,[authorization?.resume?(authorization.resume.compiler==='local-xcode'?'scripts/deploy/pipeline-resume-local-ios.cjs':'scripts/deploy/pipeline-cloud-ios.cjs'):'scripts/deploy/pipeline-local-ios.cjs',output]);
   if(fs.readdirSync(iosOutput).filter(name=>name.endsWith('.ipa')).join(',')!=='AglitAI.ipa')throw Error('Exactly one new exported IPA is required');
   const artifact=path.join(iosOutput,'AglitAI.ipa'),metadata=iosArtifactMetadata(artifact);
   await authorizePipelineRelease();
   requireUnusedIosBuild();
   fs.writeFileSync(path.join(iosOutput,'upload-started.json'),JSON.stringify({jobId,source:sha,...metadata,startedAt:Date.now()})+'\n',{flag:'wx',mode:0o600});
   run(process.execPath,[script,'--upload-only','--skip-git',...(authorization?.pairedMobileRelease||authorization?.submitForReview?['--submit-for-review']:['--no-submit-for-review']),'--testflight','--testflight-groups',testFlightGroups,'--no-submit-beta-review','--output-dir',iosOutput]);
   if(artifactMetadata(artifact).sha256!==metadata.sha256)throw Error('Uploaded IPA changed after admission');
   if(authorization?.submitForReview){
    const targets=JSON.parse(fs.readFileSync(path.join(iosOutput,'store-targets.json'),'utf8'));
    const beta=targets.targets?.find(t=>t.target==='testflight'),review=targets.targets?.find(t=>t.target==='app-store');
    if(targets.version!==metadata.version||targets.build!==metadata.build||beta?.state!=='submitted'||beta.result?.internalBuildState!=='IN_BETA_TESTING'||review?.state!=='submitted'||!review.result?.submissionId||review.result?.buildId!==beta.result?.buildId||review.result?.releaseType!==(authorization.automaticPublication?'AFTER_APPROVAL':'MANUAL')||!['WAITING_FOR_REVIEW','IN_REVIEW','COMPLETE'].includes(review.result?.state))throw Error('Exact TestFlight build and authorized App Store review mode were not verified');
   }
   artifacts=[metadata];evidence=authorization?.submitForReview?(authorization.automaticPublication?'One signed IPA verified in TestFlight, then submitted for App Store review with publication after Apple approval':'One signed IPA verified in TestFlight, then submitted for App Store review with manual publication'):authorization?.pairedMobileRelease?'One signed IPA distributed to TestFlight and submitted for App Store review; production availability is separate':'Signed IPA uploaded to TestFlight; Apple processing and installed-device acceptance are separate';
  }else{
   run(process.execPath,[script,'--build-only','--no-bump','--skip-git','--skip-clean']);
   const artifact=path.join(root,'packages/mobile-app/android/app/build/outputs/bundle/release/app-release.aab');
   const retained=path.join(output,'app-release.aab');fs.copyFileSync(artifact,retained,fs.constants.COPYFILE_EXCL);artifacts=[artifactMetadata(retained)];
   await authorizePipelineRelease();
   run(process.execPath,[script,'--submit-only','--artifact',retained,'--no-bump','--skip-git','--track','production',...(authorization?.pairedMobileRelease?['--include-internal-track']:[]),'--send-for-review','--no-console-automation']);
   if(artifactMetadata(retained).sha256!==artifacts[0].sha256)throw Error('Uploaded Android bundle changed after admission');
   evidence=authorization?.pairedMobileRelease?'One signed Android bundle assigned to internal and production tracks and submitted for review; publication is separate':'Signed Android bundle submitted on production track for review; store publication is separate';
  }
  if(artifacts.length!==1)throw Error('Exactly one newly built signed mobile artifact is required');
 }
 const receipt={version:1,jobId,sha,...(authorization?.resume?{nativeSourceSha:authorization.resume.source,resumedFromJobId:authorization.resume.targetJobId}:{}),resourceId:resource,createdAt:Date.now(),evidence,artifacts,...(publicationProof?{publicationProof}:{})};
 fs.writeFileSync(path.join(output,'resource-receipt.json'),JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o600});
})().catch(()=>{
 if(resource==='public-worker')try{require('./pipeline-web-retained-preparation.cjs').retainFailedWebPreparation({root,output,jobId,sha});}catch{console.error('Compiled web preparation could not be sealed; original quarantine remains protected');}
 console.error('Resource release failed; retained exact source and outputs for inspection');process.exitCode=1;
});
