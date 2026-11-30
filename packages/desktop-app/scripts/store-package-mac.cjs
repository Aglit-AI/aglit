'use strict';
// Package-owned distribution build/upload. Downloaded Host artifacts are never inputs.
const fs=require('node:fs'),path=require('node:path'),{spawnSync,execFileSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const uploader=require('../../../scripts/deploy/mac-app-store-upload.cjs');
const artifact=require('../../../scripts/deploy/mac-app-store-artifact.cjs');
const {parseRelease,readMacStoreRelease,readProfile,unchangedProfile}=require('./mac-store-release-inputs.cjs');
const {toolchainPath,toolchainRequire}=require('../../../scripts/deploy/store-controller-toolchain.cjs');
const root=path.resolve(__dirname,'../../..');
const need=value=>{if(!value)throw Error('Pinned Mac App Store release inputs or original distribution build unavailable');};

// Use the compiler's existing task-local namespace; keep one release-scoped
// controller output and bind its cleanup to the original source manifest.
const {controllerOutput}=require('../../../scripts/deploy/controller-output-layout.cjs');
function storeControllerOutput(version,build,source){return controllerOutput(root,source,'mac-store-'+version+'-'+build);}
// Called only by the native child inside the existing heavy-build lease.
// An interrupted allocation is not a completed build. Preserve its outputs
// before retrying; never recycle an allocation that reached upload custody.
function retainIncompleteNativeBuild(work,controller){
 files.directory(work,true);
 for(const name of ['build-complete.json','upload-intent.json','uploaded-build.json'])need(!files.read(path.join(work,name)));
 const outputs=[];
 for(const [name,file] of [...['runtime','distribution','oauth-proxy'].map(name=>[name,path.join(work,name)]),['controller',controller],['native-build.log',path.join(work,'native-build.log')]]){
  let stat;try{stat=fs.lstatSync(file);}catch(error){if(error.code==='ENOENT')continue;throw error;}
  if(name==='native-build.log')need(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.uid===process.getuid()&&!(stat.mode&0o077));
  else files.directory(file);
  outputs.push({name,file});
 }
 if(!outputs.length)return;
 const parent=path.join(work,'incomplete-attempts');
 if(!fs.existsSync(parent))files.exclusiveDirectory(parent);else files.directory(parent,true);
 // Keep the two newest failed attempts for diagnosis. Refusing at three
 // wedged the lane forever after transient (e.g. low-disk) failures.
 const previous=fs.readdirSync(parent).map(name=>path.join(parent,name)).filter(file=>{const s=fs.lstatSync(file);return s.isDirectory()&&!s.isSymbolicLink();}).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs);
 for(const stale of previous.slice(1))fs.rmSync(stale,{recursive:true,force:true});
 need(fs.readdirSync(parent).length<3);
 const retained=path.join(parent,randomUUID());files.exclusiveDirectory(retained);
 files.exclusive(path.join(retained,'retained-inputs.json'),JSON.stringify({outputs,createdAt:new Date().toISOString()})+'\n');
 for(const {name,file} of outputs)fs.renameSync(file,path.join(retained,name));
 console.log('Retained incomplete Mac Store native outputs at '+retained);
}
function nativeBuild(work){
 need(process.platform==='darwin'&&process.arch==='arm64');
 const {pin,original,value}=readMacStoreRelease(root),version=value.marketingVersion,profile=readProfile(value.profile);
 need(work===path.join(root,'.deploy-state/mac-app-store',version+'-'+value.buildNumber));
 const intent=files.read(path.join(work,'build-intent.json'));
 const source=require('../../../scripts/deploy/package-build-receipt.cjs').sourceHead(root);
 const recorded=intent&&JSON.parse(intent.bytes);
 need(recorded?.source===source&&recorded.descriptorSha256===original.sha256);
 need(execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}).trim()==='');
 const env={...process.env,NODE_ENV:'production',AGLIT_PACKAGE_RELEASE_VERSION:version,AGLIT_MAC_STORE_MODE:'distribution',AGLIT_MAC_STORE_BUILD_NUMBER:value.buildNumber,AGLIT_MAC_STORE_PROFILE:value.profile.path,AGLIT_MAC_STORE_INSTALLER_IDENTITY:value.installerIdentity};
 for(const key of ['AGLIT_MAC_STORE_DEVELOPMENT_GUEST_RESOURCES','AGLIT_CUSTOMER_MAC_GUEST_ARCHIVE','AGLIT_CUSTOMER_SETUP_SOURCE','AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST','AGLIT_CUSTOMER_WINDOWS_GUEST_ARCHIVE','AGLIT_CUSTOMER_ENTRY_MANIFEST','AGLIT_CUSTOMER_CONTROLLER_BUILD','AGLIT_CUSTOMER_OUTPUT_DIR','AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY','AGLIT_MAC_STORE_RUNTIME_MANIFEST','CSC_LINK','CSC_KEY_PASSWORD','CSC_IDENTITY_AUTO_DISCOVERY','CSC_NAME','NODE_PATH','NODE_OPTIONS'])delete env[key];
 // Use the same code-owned v2 input names as native admission. The runtime
 // creates this release's entry before the controller compiler consumes it.
 for(const name of require('./cd-native-inputs-mac-store.schema.json').properties.inputs.required)need(typeof env[name]==='string'&&path.isAbsolute(env[name])&&path.resolve(env[name])===env[name]);
 const runtime=path.join(work,'runtime'),controller=storeControllerOutput(version,value.buildNumber,source),output=path.join(work,'distribution'),oauth=path.join(work,'oauth-proxy');
 retainIncompleteNativeBuild(work,controller);
 const log=fs.openSync(path.join(work,'native-build.log'),'wx',0o600);
 try{
 // A sync deadline must not wait on a child ignoring TERM. Failure returns to
 // the existing outer heavy-lease owner, which drains its entire native group.
 const run=(stage,args)=>{try{files.unchanged(pin.path,original);unchangedProfile(value.profile,profile);const result=spawnSync(process.execPath,args,{cwd:root,env,stdio:['ignore',log,log],timeout:30*60*1000,killSignal:'SIGKILL'});need(!result.error&&result.status===0&&!result.signal);files.unchanged(pin.path,original);unchangedProfile(value.profile,profile);}catch{throw Object.assign(Error('Mac App Store native build failed ('+stage+'); retain the original private output.'),{code:'AGLIT_MAC_STORE_NATIVE_BUILD',stage});}};
 run('runtime',['scripts/deploy/build-mac-store-runtime.cjs','--output',runtime,'--node-headers',value.nodeHeaders,'--version',version,'--guest-manifest',env.AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST]);
 Object.assign(env,{AGLIT_MAC_STORE_RUNTIME_MANIFEST:path.join(runtime,'runtime-build.json'),AGLIT_CUSTOMER_ENTRY_MANIFEST:path.join(runtime,'customer-host-entry.json'),AGLIT_CUSTOMER_CONTROLLER_BUILD:path.join(controller,'customer-controller-build.json'),AGLIT_CUSTOMER_OUTPUT_DIR:output,AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY:oauth});
 run('controller',['packages/desktop-app/scripts/build-store-controller.cjs',controller]);run('oauth',['scripts/dev/stage-oauth-proxy.mjs',oauth]);
 const own=toolchainRequire(root);
 // Only the public app/installer producer inherits this mask. Its private
 // work, input custody and log were created under the original operator mask.
 env.CSC_KEYCHAIN=require('../../../scripts/deploy/mac-store-signing-keychain.cjs').prepare().keychainPath;
 const packageMask=process.umask(0o022);
 try{
 run('package',[own.resolve('electron-builder/cli.js'),'--publish','never','--projectDir',path.join(root,toolchainPath()),'--config',path.join(root,'packages/desktop-app/electron-builder.mac-store.config.cjs'),'--mac','mas','--arm64']);
 }finally{process.umask(packageMask);}
 }finally{fs.closeSync(log);}
}
// These directories are private Store-only producer/staging outputs, never a
// downloaded-app baseline. Keep the small original intents and receipts.
function cleanupUploadedWork(work,candidate,observed){
 const result={store:'mac-app-store',version:candidate.version,build:candidate.build,buildId:observed.buildId,disposition:'removed',removed:[],deferred:[]};
 for(const name of ['distribution','runtime','oauth-proxy','controller']){
  const directory=name==='controller'?storeControllerOutput(candidate.version,candidate.build,candidate.sourceCommit):path.join(work,name);
  try{
   let stat;try{stat=fs.lstatSync(directory);}catch(error){if(error.code==='ENOENT')continue;throw error;}
   need(stat.isDirectory()&&!stat.isSymbolicLink());
   if(name==='controller'){const admitted=require('../../../scripts/deploy/customer-controller-package.cjs').admit(path.join(directory,'customer-controller-build.json'),candidate.sourceCommit,root);need(admitted.manifest.version===candidate.version);admitted.verify();}
   fs.rmSync(directory,{recursive:true});result.removed.push(name);
  }catch{result.disposition='deferred';result.deferred.push(name);}
 }
 // Cleanup never changes a verified upload into a retry, including on disk-full
 // receipt failure. The terminal upload receipt is durable before removal.
 try{files.exclusive(path.join(work,'upload-cleanup-'+randomUUID()+'.json'),JSON.stringify({...result,checkedAt:new Date().toISOString()})+'\n');}catch{}
 return result;
}
// Preserve completed builds awaiting promotion and existing upload custody;
// retire only incomplete, unsubmitted producer outputs.
function retireUnuploadedBuilds(parent,current,openSources){
 if(!openSources)return;
 for(const name of fs.readdirSync(parent)){
  const work=path.join(parent,name),match=/^(\d+\.\d+\.\d+)-([1-9][0-9]{0,3})$/.exec(name);
  if(!match||work===current)continue;
  try{
   files.directory(work,true);
   if(['build-complete.json','upload-intent.json','uploaded-build.json'].some(file=>files.read(path.join(work,file))))continue;
   const intent=files.read(path.join(work,'build-intent.json'));
   if(!intent)continue;
   const {source}=JSON.parse(intent.bytes);
   if(!/^[a-f0-9]{40}$/.test(source||'')||openSources.has(source))continue;
   for(const directory of [path.join(work,'distribution'),path.join(work,'runtime'),path.join(work,'oauth-proxy'),storeControllerOutput(match[1],match[2],source)]){
    let stat;try{stat=fs.lstatSync(directory);}catch(error){if(error.code==='ENOENT')continue;throw error;}
    need(stat.isDirectory()&&!stat.isSymbolicLink());files.directory(directory);
    fs.rmSync(directory,{recursive:true});
   }
  }catch{continue;}
 }
}
// Every master commit allocates a new build number, so completed but never
// uploaded payloads (~545 MB each) piled up on Mike. Like Desktop's
// retireSuperseded, keep the current build and the two newest completed ones;
// retire older payloads but keep their receipts and logs, except builds an
// unfinished run (such as one parked at Production) still references. Upload custody
// (upload-intent.json) is never touched, and retention never fails a build.
// Source commits of this pipeline's unfinished runs, including runs parked
// at a manual Production gate; a build such a run may still promote is never
// retired. The catalog (state.json openRunIds + retainedRunIds) is the
// authority, since a record can say cancelled while its run awaits closure.
// Deployed builds and each stage's newest candidate are pins even for closed
// runs. Older candidates are not: every finished commit stays a candidate (up
// to 20 per stage), so pinning them all kept every payload forever. Promoting
// an older candidate rebuilds from the kept source and caches. Without a
// readable catalog the references are unknown and no payload is retired.
function openRunSources(buildRoot=root,home=require('node:os').homedir()){
 const pipelineId=buildRoot.split(path.sep).find(part=>/^pipeline-[a-f0-9]{32}$/.test(part));
 if(!pipelineId)return null;
 const stateRoots=[
  path.join(home,'Library/Application Support/Aglit Computer Use (Staging)/Aglit AI (Staging)/pipelines'),
  path.join(home,'.aglit-ai/pipelines/device'),
 ];
 const readRun=(runs,id)=>{
  const run=JSON.parse(fs.readFileSync(path.join(runs,id+'.json'),'utf8'));
  if(!/^[a-f0-9]{40}$/.test(run?.sourceCommit||''))throw Error('run source');
  return run;
 };
 const sources=new Set();let found=false;
 for(const stateRoot of stateRoots){
  let catalog=null;
  try{
   const state=JSON.parse(fs.readFileSync(path.join(stateRoot,'state.json'),'utf8'));
   const entries=state?.pipelines;
   catalog=(Array.isArray(entries)?entries.find(entry=>entry?.id===pipelineId):entries?.[pipelineId])??null;
  }catch(error){if(error.code!=='ENOENT')return null;}
  if(!catalog)continue;
  found=true;
  if(!Array.isArray(catalog.openRunIds))return null;
  if(catalog.retainedRunIds!==undefined&&!Array.isArray(catalog.retainedRunIds))return null;
  for(const id of [...catalog.openRunIds,...(catalog.retainedRunIds??[])]){
   if(typeof id!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))return null;
   try{sources.add(readRun(path.join(stateRoot,'runs',pipelineId),id).sourceCommit);}catch{return null;}
  }
  for(const [index,candidates] of [[catalog.stageCandidates,true],[catalog.stageDeployed,false]]){
   if(!index||typeof index!=='object'||Array.isArray(index))return null;
   for(const entry of Object.values(index)){
    if(candidates&&!Array.isArray(entry))return null;
    const newest=candidates?[...entry].sort((a,b)=>(Date.parse(b?.recordedAt)||0)-(Date.parse(a?.recordedAt)||0))[0]:entry;
    for(const reference of candidates?entry:[entry]){
     if(!/^[a-f0-9]{40}$/.test(reference?.sourceCommit||''))return null;
     if(reference===newest)sources.add(reference.sourceCommit);
    }
   }
  }
 }
 return found?sources:null;
}
function retireSupersededBuilds(parent,current,keepNewest=2,openSources=openRunSources()){
 const result={kept:[],retired:[],deferred:[],protectedByOpenRuns:[]};
 // Without the run state, a parked Production run could lose its build: retire nothing.
 if(!openSources){result.deferred.push('run-state-unknown');return result;}
 const completed=fs.readdirSync(parent).flatMap(name=>{
  const match=/^(\d+\.\d+\.\d+)-([1-9][0-9]{0,3})$/.exec(name),work=path.join(parent,name);
  if(!match||work===current)return [];
  try{const s=fs.lstatSync(work);if(!s.isDirectory()||s.isSymbolicLink())return [];}catch{return [];}
  if(!fs.existsSync(path.join(work,'build-complete.json'))||fs.existsSync(path.join(work,'upload-intent.json'))||fs.existsSync(path.join(work,'uploaded-build.json')))return [];
  return [{name,work,version:match[1],build:Number(match[2])}];
 }).sort((a,b)=>a.version===b.version?b.build-a.build:b.version.localeCompare(a.version,undefined,{numeric:true}));
 for(const [index,entry] of completed.entries()){
  if(index<keepNewest){result.kept.push(entry.name);continue;}
  let source=null;try{source=JSON.parse(files.read(path.join(entry.work,'build-complete.json')).bytes).source;}catch{}
  if(typeof source!=='string'||!/^[a-f0-9]{40}$/.test(source)){result.deferred.push(entry.name);continue;}
  if(openSources.has(source)){result.protectedByOpenRuns.push(entry.name);continue;}
  const removed=[];
  try{
   files.directory(entry.work,true);
   for(const directory of [path.join(entry.work,'distribution'),path.join(entry.work,'runtime'),path.join(entry.work,'oauth-proxy'),storeControllerOutput(entry.version,String(entry.build),source)]){
    let s;try{s=fs.lstatSync(directory);}catch(error){if(error.code==='ENOENT')continue;throw error;}
    need(s.isDirectory()&&!s.isSymbolicLink());files.directory(directory);
    fs.rmSync(directory,{recursive:true});removed.push(path.basename(directory));
   }
   if(removed.length){
    try{files.exclusive(path.join(entry.work,'payload-retired-'+randomUUID()+'.json'),JSON.stringify({kind:'aglit-mac-store-payload-retired-v1',supersededBy:path.basename(current),removed,retiredAt:new Date().toISOString()})+'\n');}catch{}
    result.retired.push(entry.name);
   }
  }catch{result.deferred.push(entry.name);}
 }
 return result;
}
async function macAppStore({source,nativeAdmission},buildOnly){
 need(process.platform==='darwin'&&process.arch==='arm64'&&/^[a-f0-9]{64}$/.test(nativeAdmission?.identity||''));
 if(buildOnly&&require('./mac-store-release-allocation.cjs').sourceIdentity(root))await require('./mac-store-release-allocation.cjs').allocate(root,source,nativeAdmission);
 const {pin,original,value}=readMacStoreRelease(root);
 const profileSnapshot=readProfile(value.profile),profile=profileSnapshot.bytes;
 const key=files.read(value.appStoreConnect.keyPath);need(key);
 const parent=path.join(root,'.deploy-state/mac-app-store');await files.privateDirectory(parent,true);
 const work=path.join(parent,value.marketingVersion+'-'+value.buildNumber),recordFile=path.join(work,'build-complete.json');
 await nativeAdmission.verify();
 if(buildOnly){
  try{
   const openSources=openRunSources();
   retireUnuploadedBuilds(parent,work,openSources);
   console.log(JSON.stringify({phase:'mac-app-store-retention',...retireSupersededBuilds(parent,work,2,openSources)}));
  }catch(error){console.warn('Mac App Store build retention deferred: '+error.message);}
 }
 if(!fs.existsSync(work)){
  process.env.CSC_KEYCHAIN=require('../../../scripts/deploy/mac-store-signing-keychain.cjs').prepare().keychainPath;
  files.exclusiveDirectory(work);
  files.exclusive(path.join(work,'build-intent.json'),JSON.stringify({source,descriptorSha256:original.sha256,nativeBuildInputSha256:nativeAdmission.identity,createdAt:Date.now()})+'\n');
 }
 if(!files.read(recordFile)){
  files.directory(work,true);
  const intent=files.read(path.join(work,'build-intent.json'));need(intent);
  const savedIntent=JSON.parse(intent.bytes);
  need(savedIntent.source===source&&savedIntent.descriptorSha256===original.sha256&&savedIntent.nativeBuildInputSha256===nativeAdmission.identity);
  need(!files.read(path.join(work,'upload-intent.json'))&&!files.read(path.join(work,'uploaded-build.json')));
  const environment=require('./cd-native-inputs.cjs').buildEnvironment(process.env,nativeAdmission);
  const result=spawnSync(process.execPath,[path.join(root,'scripts/deploy/with-heavy-deploy-lease.js'),'--label','mac-app-store-distribution','--wait-ms','60000','--',process.execPath,path.join(root,'scripts/dev/low-resource-run.js'),'--',process.execPath,__filename,'--native-build',work],{cwd:root,env:environment,stdio:'inherit'});
  need(!result.error&&result.status===0&&!result.signal);await nativeAdmission.verify();
  const directory=path.join(work,'distribution/mas-arm64');files.directory(directory);
  const name='Aglit-'+value.marketingVersion+'-arm64.pkg';need(JSON.stringify(fs.readdirSync(directory).filter(file=>file.endsWith('.pkg')))===JSON.stringify([name]));
  const pkg=path.join(directory,name);
  const app=path.join(directory,'Aglit.app');
  artifact.verifyApplication(app,{version:value.marketingVersion,build:value.buildNumber,profile,source});artifact.verifyPackage(pkg,artifact.admitInstallerIdentity(value.installerIdentity));
  const held=await files.holdAssets(path.dirname(pkg),[path.basename(pkg)],4*1024**3);
  try{files.exclusive(recordFile,JSON.stringify({source,descriptorSha256:original.sha256,nativeBuildInputSha256:nativeAdmission.identity,app,candidate:{appId:uploader.appId,bundleId:uploader.bundleId,version:value.marketingVersion,build:value.buildNumber,sourceCommit:source,file:pkg,sha256:held.assets[0].sha256}})+'\n');held.assertUnchanged();}finally{held.close();}
  try{console.log(JSON.stringify({phase:'mac-app-store-retention',...retireSupersededBuilds(parent,work)}));}
  catch(error){console.warn('Mac App Store build retention deferred: '+error.message);}
 }
 const record=files.read(recordFile);need(record);const saved=JSON.parse(record.bytes);
 need(saved&&Object.keys(saved).sort().join(',')==='app,candidate,descriptorSha256,nativeBuildInputSha256,source'&&saved.source===source&&saved.descriptorSha256===original.sha256&&saved.nativeBuildInputSha256===nativeAdmission.identity&&saved.candidate?.version===value.marketingVersion&&saved.candidate.build===value.buildNumber&&saved.candidate.sourceCommit===source&&saved.candidate.file===path.join(work,'distribution/mas-arm64','Aglit-'+value.marketingVersion+'-arm64.pkg')&&saved.app===path.join(work,'distribution/mas-arm64/Aglit.app'));
 const uploadedFile=path.join(work,'uploaded-build.json'),uploaded=files.read(uploadedFile);
 const metadataCustody=async()=>{files.unchanged(pin.path,original);files.unchanged(recordFile,record);files.unchanged(value.appStoreConnect.keyPath,key);unchangedProfile(value.profile,profileSnapshot);await nativeAdmission.verify();need(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()===source&&execFileSync('git',['status','--porcelain','--untracked-files=no'],{cwd:root,encoding:'utf8'}).trim()==='');};
 const appleRequest=require('../../../scripts/deploy/pipeline-mobile-stores.cjs').createAppleApiClient({...value.appStoreConnect,privateKey:key.bytes});
 const prepareVersion=async verify=>uploader.prepareStoreVersion({candidate:saved.candidate,directory:work,
  account:{issuerId:value.appStoreConnect.issuerId,keyId:value.appStoreConnect.keyId},
  verify,request:require('./store-mac-review.cjs').appleRequest(value.appStoreConnect,key.bytes)});
 if(uploaded){
  const terminal=JSON.parse(uploaded.bytes);
  need(terminal.kind==='aglit-mac-store-uploaded-build-v1'&&JSON.stringify(terminal.candidate)===JSON.stringify(saved.candidate)&&terminal.processingState==='VALID'&&typeof terminal.buildId==='string');
  const intent=files.read(path.join(work,'upload-intent.json'));need(intent?.bytes.equals(Buffer.from(JSON.stringify(saved.candidate)+'\n')));
  const request=async route=>{await metadataCustody();files.unchanged(uploadedFile,uploaded);const result=await appleRequest(route);await metadataCustody();files.unchanged(uploadedFile,uploaded);return result;};
  const observed=await uploader.observeBuild(request,saved.candidate);
  need(observed?.processingState==='VALID'&&observed.buildId===terminal.buildId);
  if(!buildOnly)await prepareVersion(async()=>{await metadataCustody();files.unchanged(uploadedFile,uploaded);});
  const cleanup=cleanupUploadedWork(work,saved.candidate,observed);
  require('../../pipeline-app/src/pipeline-agent-candidate.cjs').writeCandidate({kind:'aglit-release-candidate-v1',sourceCommit:source,packagePath:'packages/host-app',platform:'mac',version:saved.candidate.version,build:String(saved.candidate.build),artifactSha256:saved.candidate.sha256,channel:'mac-app-store'});
  console.log(JSON.stringify({store:'mac-app-store',version:value.marketingVersion,build:value.buildNumber,built:true,...observed,reusedUploadedBuild:true,cleanup,submittedForReview:false,released:false}));return;
 }
 // Upload is a separate invocation from the build; restore the same private
 // signing scope before validating the retained package's installer identity.
 process.env.CSC_KEYCHAIN=require('../../../scripts/deploy/mac-store-signing-keychain.cjs').prepare().keychainPath;
 const held=await files.holdAssets(path.dirname(saved.candidate.file),[path.basename(saved.candidate.file)],4*1024**3);
 let uploadedBuild;
 try{
 need(held.assets[0].sha256===saved.candidate.sha256);
 const custody=async()=>{held.assertUnchanged();await metadataCustody();};
 const verify=async()=>{await custody();artifact.verifyApplication(saved.app,{version:value.marketingVersion,build:value.buildNumber,profile,source});artifact.verifyPackage(saved.candidate.file,artifact.admitInstallerIdentity(value.installerIdentity));};
 if(buildOnly){await verify();console.log(JSON.stringify({store:'mac-app-store',version:value.marketingVersion,build:value.buildNumber,built:true,uploaded:false,submittedForReview:false,released:false}));return;}

 const request=async route=>{await custody();const result=await appleRequest(route);await custody();return result;};
 const command=async validate=>{await verify();await uploader.runAltool(saved.candidate,value.appStoreConnect,validate);await verify();};
 uploadedBuild=await uploader.upload({candidate:saved.candidate,directory:work,verify,request,command,onObservation:value=>console.log(JSON.stringify(value))});
 need(uploadedBuild.processingState==='VALID');await custody();
 files.exclusive(uploadedFile,JSON.stringify({kind:'aglit-mac-store-uploaded-build-v1',candidate:saved.candidate,...uploadedBuild,checkedAt:new Date().toISOString()})+'\n');
 await prepareVersion(verify);
 }finally{held.close();}
 const cleanup=cleanupUploadedWork(work,saved.candidate,uploadedBuild);
 require('../../pipeline-app/src/pipeline-agent-candidate.cjs').writeCandidate({kind:'aglit-release-candidate-v1',sourceCommit:source,packagePath:'packages/host-app',platform:'mac',version:saved.candidate.version,build:String(saved.candidate.build),artifactSha256:saved.candidate.sha256,channel:'mac-app-store'});
 console.log(JSON.stringify({store:'mac-app-store',version:value.marketingVersion,build:value.buildNumber,...uploadedBuild,cleanup,submittedForReview:false,released:false}));
}
const buildMacAppStore=options=>macAppStore(options,true);
const publishMacAppStore=options=>macAppStore(options,false);
function cli(){
 try{const args=process.argv.slice(2);need(args.length===2&&args[0]==='--native-build');nativeBuild(args[1]);}
 catch(error){console.error(error?.code==='AGLIT_MAC_STORE_NATIVE_BUILD'&&['runtime','controller','oauth','package'].includes(error.stage)?'Mac App Store native build failed ('+error.stage+'); retain the original private output.':'Mac App Store distribution build is unconfirmed; retain the original private output.');process.exitCode=1;}
}
module.exports={retireSupersededBuilds,retireUnuploadedBuilds,openRunSources,parseRelease,readProfile,unchangedProfile,retainIncompleteNativeBuild,nativeBuild,buildMacAppStore,publishMacAppStore,cli};
if(require.main===module)cli();
