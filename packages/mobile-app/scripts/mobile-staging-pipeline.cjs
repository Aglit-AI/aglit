'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../../..'),bundle='ai.aglit.mobile.staging',appId='6831792164';
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function validateContext(env,head){
 if(!/^[a-f0-9]{40}$/.test(env.AGLIT_PIPELINE_SOURCE_COMMIT||'')||head!==env.AGLIT_PIPELINE_SOURCE_COMMIT||!/^[a-f0-9-]{36}$/.test(env.AGLIT_PIPELINE_RUN_ID||'')||!path.isAbsolute(env.AGLIT_PIPELINE_CACHE_DIRECTORY||'')||!path.isAbsolute(env.AGLIT_PIPELINE_RESULT_FILE||''))throw Error('Exact admitted staging Pipeline context required');
 return {source:head,run:env.AGLIT_PIPELINE_RUN_ID,attempt:path.basename(path.dirname(env.AGLIT_PIPELINE_RESULT_FILE)),cache:env.AGLIT_PIPELINE_CACHE_DIRECTORY};
}
function validateReceipt(receipt,source){
 if(receipt.kind!=='aglit-staging-ios-build-v1'||receipt.sourceCommit!==source||receipt.bundleId!==bundle||receipt.internalOnly!==true||receipt.uploaded!==false||!path.isAbsolute(receipt.ipa||'')||!/^[a-f0-9]{64}$/.test(receipt.sha256||''))throw Error('Exact genuine signed staging build required');
 return receipt;
}
async function readSelectedCandidate(selected,context){
 if(selected.version!==1||selected.run!==context.run||selected.source!==context.source||!path.isAbsolute(selected.out||''))throw Error('Same-run staging candidate required');
 const receipt=validateReceipt(readPrivate(path.join(selected.out,'staging-build.json')),context.source);
 if(selected.sha256!==receipt.sha256||await require('./package-receipt-custody.cjs').digestArtifact(receipt.ipa)!==receipt.sha256)throw Error('Original signed staging artifact changed');
 return receipt;
}
async function assertStagingAppIdentity(client){
 if(!client||client.appId!==appId||typeof client.getAppIdentity!=='function')throw Error('Exact existing staging App Store app required');
 const app=await client.getAppIdentity();
 if(app?.data?.attributes?.bundleId!==bundle)throw Error('Exact existing staging App Store app required');
 return app;
}
function writeNew(file,value){fs.writeFileSync(file,JSON.stringify(value,null,2),{flag:'wx',mode:0o600});}
function readPrivate(file){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.uid!==process.getuid()||s.mode&0o077||s.size>65536)throw Error('Original private staging operator configuration required');return JSON.parse(fs.readFileSync(file,'utf8'));}
function run(args,cwd=root,env=process.env){execFileSync(args[0],args.slice(1),{cwd,env,stdio:'inherit',timeout:3*60*60*1000});}
async function timed(phase,action){
 const started=performance.now();let succeeded=false;
 try{const result=await action();succeeded=true;return result;}
 finally{console.log(JSON.stringify({kind:'aglit-staging-ios-timing-v1',phase,elapsedMs:Math.round(performance.now()-started),succeeded}));}
}
async function prepareStagingDependencies(){
 const inputs=['package.json','pnpm-lock.yaml','pnpm-workspace.yaml'].map(name=>{
  const file=path.join(root,name),s=fs.lstatSync(file,{bigint:true});
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||s.size<1n||s.size>4n*1024n*1024n||fs.realpathSync(file)!==file)throw Error('Canonical staging dependency inputs required');
  const bytes=fs.readFileSync(file),stamp=v=>[v.dev,v.ino,v.size,v.mtimeNs,v.ctimeNs].join(':');
  if(stamp(fs.lstatSync(file,{bigint:true}))!==stamp(s))throw Error('Staging dependency inputs changed');
  return {name,file,bytes,stamp:stamp(s)};
 });
 const manifest=JSON.parse(inputs[0].bytes),sharpRange=manifest.dependencies?.sharp||manifest.devDependencies?.sharp;
 if(typeof sharpRange!=='string'||typeof manifest.packageManager!=='string')throw Error('Declared pinned staging preparation dependencies required');
 const env={};for(const key of ['PATH','Path','HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP','SystemRoot','SYSTEMROOT','COMSPEC','PATHEXT','PNPM_HOME','COREPACK_HOME'])if(typeof process.env[key]==='string')env[key]=process.env[key];env.CI='true';
 const pipelineCache=process.env.AGLIT_PIPELINE_CACHE_DIRECTORY;
 if(path.isAbsolute(pipelineCache||'')){
  const store=path.join(pipelineCache,'pnpm-store');
  if(process.env.npm_config_store_dir===store)env.npm_config_store_dir=store;
 }
 const manager=require('../../../scripts/deploy/native-package-manager.cjs').nativePackageManager('pnpm',{env});
 const version=execFileSync(manager.executable,[...manager.args,'--version'],{cwd:root,env,encoding:'utf8',timeout:60000}).trim();
 if(manifest.packageManager.split('+')[0]!=='pnpm@'+version)throw Error('Pinned staging preparation package manager required');
 const unchanged=()=>{for(const x of inputs){const s=fs.lstatSync(x.file,{bigint:true});if(!s.isFile()||s.isSymbolicLink()||[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':')!==x.stamp||!fs.readFileSync(x.file).equals(x.bytes))throw Error('Staging dependency inputs changed');}};
 unchanged();
 run([manager.executable,...manager.args,'--filter','.','install','--frozen-lockfile','--ignore-scripts'],root,env);
 unchanged();
 const sharp=require('sharp');if(typeof sharp!=='function'||!require('semver').satisfies(sharp.versions?.sharp||'',sharpRange))throw Error('Declared native Sharp preparation dependency required');
 const png=await sharp({create:{width:1,height:1,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).png().toBuffer();
 if(png.length<8||!png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('Native Sharp preparation readiness required');
 unchanged();
 return {kind:'aglit-staging-preparation-dependencies-v1',packageManager:'pnpm@'+version,sharpVersion:sharp.versions.sharp,pngBytes:png.length,pngSha256:hash(png),inputs:Object.fromEntries(inputs.map(x=>[x.name,hash(x.bytes)]))};
}
function stagingIosToolchainEnvironment(environment){
 const env={...environment,LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8',EXPO_NO_DOTENV:'1'};
 require('./resolve-xcode.cjs').selectXcode(env);
 return env;
}
async function main(action){
 if(process.platform!=='darwin'||!['build','testflight'].includes(action))throw Error('Native staging build or TestFlight action required');
 const git=(...a)=>execFileSync('git',a,{cwd:root,encoding:'utf8',timeout:20000}).trim();
 const context=validateContext(process.env,git('rev-parse','HEAD'));
 if(git('status','--porcelain','--untracked-files=no'))throw Error('Committed Pipeline source required');
 if(action==='testflight')require('./resolve-xcode.cjs').selectXcode();
 if(action==='build'&&!process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID){
  const retired=require('./mobile-preparation-lifecycle.cjs').createLifecycle().retire('staging-ios');
  if(retired.length)console.log(`Retired ${retired.length} closed iOS preparations before disk admission`);
  const r=spawnSync(process.execPath,[path.join(root,'scripts/deploy/with-heavy-deploy-lease.js'),'--label','mobile-staging-pipeline','--',process.execPath,__filename,action],{stdio:'inherit',env:process.env});
  if(r.status!==0)throw Object.assign(Error('Staging build admission failed'),{exitCode:r.status===75?75:1});
  return;
 }
 const selection=path.join(context.cache,'staging-ios-'+context.run+'.json');
 const selected=fs.existsSync(selection)?readPrivate(selection):null;
 // A distributed run deleted its local payload after upload (see below); a
 // re-run of either step is complete and must not look for the ipa again.
 if(selected&&selected.run===context.run&&selected.source===context.source&&path.isAbsolute(selected.out||'')&&require('../../../scripts/deploy/delete-uploaded-artifacts.cjs').deletedAfterUpload(selected.out)){
  const done=readPrivate(path.join(selected.out,'pipeline-upload.json'));
  if(done.phase==='internal-testflight-completed'&&done.run===context.run&&done.sha256===selected.sha256){console.log('Staging iOS build already distributed to internal TestFlight; local payload was deleted after upload');return;}
 }
 const candidate=selected&&await readSelectedCandidate(selected,context);
 if(action==='build'&&candidate){
  console.log('Reusing the signed Staging iOS candidate for this run');
  return;
 }
 if(action==='testflight'&&!candidate)throw Error('Same-run staging candidate required');
 const config=readPrivate(path.join(os.homedir(),'.aglit-ai/staging/mobile-ios-release.json'));
 if(Object.keys(config).sort().join(',')!=='registration,signing,version'||config.version!==1||![config.registration,config.signing].every(x=>typeof x==='string'&&path.isAbsolute(x)))throw Error('Closed original staging registration/signing configuration required');
 const {operatorConfigurationRoots,readOperatorFile}=require('../../../scripts/deploy/pipeline-operator-config.cjs');
 const roots=operatorConfigurationRoots({sourceRoot:root,packagePath:'packages/mobile-app'});
 const allowed=new Set(['APP_STORE_CONNECT_KEY_ID','APP_STORE_CONNECT_ISSUER_ID','APP_STORE_CONNECT_KEY_PATH','APP_STORE_CONNECT_PRIVATE_KEY_PATH','ASC_KEY_ID','ASC_ISSUER_ID','ASC_KEY_PATH']);
 for(const f of[path.join(roots.operatorRoot,'.env.development'),path.join(roots.operatorRoot,'.env.production'),path.join(roots.operatorPackageRoot,'.env.local')]){
  const b=readOperatorFile(f,{bound:roots.bound});if(!b)continue;
  for(const line of b.toString('utf8').split('\n')){const m=line.match(/^([^=:#]+)=(.*)$/);if(m&&allowed.has(m[1].trim())&&!process.env[m[1].trim()])process.env[m[1].trim()]=m[2].trim().replace(/^['"]|['"]$/g,'');}
 }
 if(![...allowed].some(name=>process.env[name])){
  const stored=require('../../../scripts/deploy/app-store-connect-credential.cjs').storedAppStoreCredential(appId,{native:true});
  if(stored)Object.assign(process.env,{ASC_KEY_ID:stored.keyId,ASC_ISSUER_ID:stored.issuerId,ASC_KEY_PATH:stored.keyPath});
 }
 const keyId=process.env.APP_STORE_CONNECT_KEY_ID||process.env.ASC_KEY_ID,raw=process.env.APP_STORE_CONNECT_KEY_PATH||process.env.APP_STORE_CONNECT_PRIVATE_KEY_PATH||process.env.ASC_KEY_PATH;
 if(!keyId||!raw)throw Error('Original ASC key configuration required');
 const key=path.resolve(roots.operatorPackageRoot,raw);if(path.basename(key)!=='AuthKey_'+keyId+'.p8')throw Error('Original ASC key path required');readOperatorFile(key,{bound:roots.bound,optional:false});
 for(const name of ['APP_STORE_CONNECT_KEY_PATH','APP_STORE_CONNECT_PRIVATE_KEY_PATH','ASC_KEY_PATH'])process.env[name]=key;
 const setIdentity=()=>Object.assign(process.env,{ASC_APP_ID:appId,APP_STORE_CONNECT_APP_ID:appId,APPLE_BUNDLE_ID:bundle,APPLE_TEAM_ID:'JXF6MR68Q8'});setIdentity();
 const flags=['--submit-only','--testflight-internal-only','--no-submit-for-review','--no-submit-beta-review','--skip-git'];
 process.argv=[process.execPath,path.join(__dirname,'deploy-ios.js'),...flags,...(candidate?['--output-dir',path.join(selected.out,'export')]:[])];
 const native=require('./deploy-ios.js');setIdentity();
 const client=native.createReadOnlyAppStoreClient();await assertStagingAppIdentity(client);
 if(action==='build'){
  console.log(JSON.stringify({...await timed('prepare-dependencies',prepareStagingDependencies),sourceCommit:context.source}));
  const version=JSON.parse(fs.readFileSync(path.join(root,'packages/mobile-app/app.json'))).expo.version;
  const build=String(await native.reserveFreshBuildNumber(version));
  const parent=path.join(os.homedir(),'.aglit-ai/pipelines/mobile-staging-ios');fs.mkdirSync(parent,{recursive:true,mode:0o700});
  const out=require('./mobile-preparation-lifecycle.cjs').createLifecycle().pipelineOutput('staging-ios');
  try{
  await timed('prepare-source',()=>require('./prepare-staging-client.cjs').prepare(out,{sourceRef:context.source,build,platform:'ios',registration:config.registration},{pipelineSource:true}));
  const source=path.join(out,'source'),mobile=path.join(source,'packages/mobile-app');
  const stagingEnv={...process.env};for(const line of fs.readFileSync(path.join(out,'staging.env'),'utf8').trim().split('\n')){const i=line.indexOf('=');stagingEnv[line.slice(0,i)]=JSON.parse(line.slice(i+1));}
  const env=stagingIosToolchainEnvironment(stagingEnv);
  const manager=require('../../../scripts/deploy/native-package-manager.cjs').nativePackageManager('pnpm',{env});
  await timed('install-dependencies',()=>run([manager.executable,...manager.args,'--filter','@aglit-ai/mobile-app...','install','--frozen-lockfile','--ignore-scripts'],source,env));
  run([process.execPath,'-e',"require('./scripts/mobile/prepare-build-source.cjs').prepareBuildSource(process.cwd())"],source,env);
  const pod=require('./ios-pod-command.cjs').iosPodCommand();if(execFileSync(pod,['--version'],{env,encoding:'utf8',timeout:60000}).trim()!=='1.16.2')throw Error('Pinned CocoaPods 1.16.2 required');
  await timed('install-pods',()=>run([pod,'install','--deployment'],path.join(mobile,'ios'),env));
  await timed('archive',()=>run([process.execPath,path.join(mobile,'scripts/build-staging-client.cjs'),'archive',out,'--registration',config.registration],source,env));
  run([process.execPath,path.join(source,'scripts/deploy/ios-signing-keychain.cjs'),'--prepare','--output-dir',out],source,env);
  await timed('export',()=>run([process.execPath,path.join(mobile,'scripts/build-staging-client.cjs'),'export',out,'--registration',config.registration,'--signing',config.signing],source,env));
  const receipt=validateReceipt(readPrivate(path.join(out,'staging-build.json')),context.source);
  if(await require('./package-receipt-custody.cjs').digestArtifact(receipt.ipa)!==receipt.sha256)throw Error('Signed staging artifact changed');
  writeNew(selection,{version:1,run:context.run,source:context.source,out,sha256:receipt.sha256});console.log('Pipeline selected genuine signed staging iOS candidate');return;
  }catch(error){try{require('./mobile-preparation-lifecycle.cjs').createLifecycle().failConsumer(out,'staging-ios');}catch{}throw error;}
  finally{
   // Run after archive/export children have closed, including failed attempts.
   // The lifecycle preserves selected artifacts and unknown/active inputs.
   try{require('./mobile-preparation-lifecycle.cjs').createLifecycle().retire('staging-ios');}
   catch(error){console.error('Prepared-input retirement deferred: '+error.message);}
  }
 }
 const receipt=candidate;
 const identity=native.assertExportedIpaApnsEnvironment(receipt.ipa);if(identity.bundleId!==bundle||identity.version!==receipt.version||identity.build!==receipt.build)throw Error('Signed staging identity differs');
 const journal=path.join(selected.out,'pipeline-upload.json');let state;
 if(fs.existsSync(journal)){
  state=readPrivate(journal);
  if(Object.keys(state).sort().join(',')!=='phase,run,sha256,source'||state.source!==context.source||state.run!==context.run||state.sha256!==receipt.sha256||!['upload-command-succeeded','internal-testflight-completed'].includes(state.phase))throw Error('Preserve unconfirmed or changed upload outcome; inspect Apple before retry');
  console.log('Resuming confirmed staging upload without rebuilding or uploading again');
 }else{
  const existing=await client.get('/builds?filter[app]='+appId+'&filter[version]='+receipt.build+'&limit=200');if(!Array.isArray(existing.data)||existing.data.length)throw Error('Staging build collision or unconfirmed inventory');
  require('../../../scripts/deploy/ios-upload-scratch.cjs').checkStagingUploadCapacity();
  state={phase:'upload-starting',source:context.source,run:context.run,sha256:receipt.sha256};writeNew(journal,state);
  try{await timed('upload',()=>native.uploadToAppStore(receipt.ipa));state.phase='upload-command-succeeded';}catch(e){state.phase='upload-failed-or-uncertain';throw e;}finally{fs.writeFileSync(journal,JSON.stringify(state,null,2),{mode:0o600});}
 }
 await timed('testflight-availability',()=>native.submitBuildToTestFlight({
  version:identity.version,build:identity.build,groupSelectors:['Aglit Staging Internal'],submitBetaReview:false,internalOnly:true,
 }));
 state.phase='internal-testflight-completed';fs.writeFileSync(journal,JSON.stringify(state,null,2),{mode:0o600});console.log('Pipeline completed staging internal TestFlight distribution');
 // Delete after upload (Allen, 2026-11-22): TestFlight now holds this build and
 // App Store Connect its dSYMs; keep only the journal and build receipts.
 try{
  const payloads=fs.readdirSync(selected.out).filter(name=>name.endsWith('.xcarchive')||name==='export');
  if(path.dirname(receipt.ipa).startsWith(selected.out+path.sep))payloads.push(path.relative(selected.out,receipt.ipa));
  require('../../../scripts/deploy/delete-uploaded-artifacts.cjs').deleteUploadedArtifacts({directory:selected.out,payloads,
   upload:{store:'app-store-connect',appId,bundleId:bundle,version:identity.version,build:String(identity.build),sha256:receipt.sha256,testflight:'internal'}});
 }catch(error){console.error('Uploaded artifact deletion deferred: '+error.message);}
 // The archive writer is closed by the time the independent upload finishes.
 try{require('./mobile-preparation-lifecycle.cjs').createLifecycle().retire('staging-ios');}
 catch(error){console.error('Prepared-input retirement deferred: '+error.message);}
}
module.exports={validateContext,validateReceipt,assertStagingAppIdentity,prepareStagingDependencies,stagingIosToolchainEnvironment,main};
// Exit 75 forwards the heavy lease's terminal waiting frame; adding a message after it
// would invalidate that frame and turn a disk wait into a failed build.
if(require.main===module)main(process.argv[2]).catch(e=>{if(e.exitCode!==75)console.error(e.message);process.exitCode=e.exitCode||1;});
