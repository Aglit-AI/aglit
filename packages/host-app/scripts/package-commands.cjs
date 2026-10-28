#!/usr/bin/env node
'use strict';
// One native build; deploy publishes those exact bytes through the existing verified publisher.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync,spawnSync,spawn}=require('node:child_process');
const {packageVersion}=require('../../../scripts/deploy/package-release-version.cjs');
const receiptCustody=require('../../../scripts/deploy/package-build-receipt.cjs');
const receiptFiles=require('../../../scripts/deploy/package-receipt-files.cjs');
const root=path.resolve(__dirname,'../../..'),state=path.join(root,'.deploy-state/host-app-package.json');
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
const platform=process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null;
const assets=(directory,version)=>receiptCustody.assets(directory,version,'host-app',platform);
async function prepareNativeBuild(source,requireMacAppStore=false){
 const selector=process.env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT;
 if(platform==='win'&&(selector!==undefined||process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==undefined)){
  const native=require('../../../scripts/deploy/package-cd-windows-native-input.cjs');
  const admission=await native.admit({sourceRoot:root,source,packageName:'host-app',selector});
  const environment=native.environment(process.env,admission);
  for(const key of Object.keys(process.env))if(!Object.hasOwn(environment,key))delete process.env[key];
  Object.assign(process.env,environment);return admission;
 }
 if(selector===undefined){
  if(process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==undefined&&platform==='mac')throw Error('Mac Host CD requires its configured native input descriptor');
  return;
 }
 const stateDirectory=process.env.AGLIT_PACKAGE_CD_STATE_DIRECTORY;
 if(process.platform!=='darwin'||process.arch!=='arm64'||typeof stateDirectory!=='string'||!path.isAbsolute(stateDirectory)||path.resolve(stateDirectory)!==stateDirectory)throw Error('Canonical native Host CD input and state paths are required');
 require('./cd-native-source.cjs').materializeNativeSource(root,source,requireMacAppStore);
 const native=require('./cd-native-inputs.cjs');
 const admission=await native.admit({package:'packages/host-app',platform:'darwin',buildScript:'build',nativeBuildInput:selector});
 let preparedTools;
 async function close(){
  let failure;
  try{await admission.close();}catch(error){failure=error;}
  try{preparedTools?.close();}catch(error){failure??=error;}
  if(failure)throw failure;
 }
 try{
 if(requireMacAppStore&&!admission.macAppStore)throw Error('Pinned Mac App Store native inputs required');
 preparedTools=await native.dependencies({source:root,revision:source,stateDirectory,environment:native.buildEnvironment(process.env,admission),run:async(command,args,options)=>{
  await admission.verify();
  await new Promise((resolve,reject)=>{
   const child=spawn(command,args,options);child.once('error',reject);
   child.once('close',(code,signal)=>code===0?resolve():reject(Error('Host dependency command failed ('+(signal??code)+')')));
  });
 }});
 await admission.verify();
 // The package command owns its native environment. The controller supplies
 // only the configured descriptor path, never individual input overrides.
 for(const key of Object.keys(process.env))if(!(key in preparedTools.environment))delete process.env[key];
 Object.assign(process.env,preparedTools.environment);
 return{identity:admission.identity,environment:admission.environment,macAppStore:admission.macAppStore,async verify(){await admission.verify();preparedTools.verify();},close};
 }catch(error){try{await close();}catch{console.warn('Host native input cleanup remains incomplete; preserve its original receipts.');}throw error;}
}
function nativeReceiptFile(built){
 const payload=path.dirname(built.directory);
 if(platform==='mac'&&fs.existsSync(path.join(payload,'allocation-owner.json'))){
  const original=require('../../../scripts/deploy/package-output-allocation.cjs').releasedDirectory(built.directory,root,built.source);
  return path.join(original.allocation.capsule,'host-native-inputs.json');
 }
 return path.join(payload,'host-native-inputs.json');
}
function nativeReceipt(built,identity){return Buffer.from(JSON.stringify({source:built.source,buildReceiptSha256:receiptFiles.hash(Buffer.from(JSON.stringify(built)+'\n')),nativeBuildInputSha256:identity})+'\n');}
async function verifyNativeReceipt(built){
 if(platform==='win'&&(process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==undefined||process.env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT!==undefined)){
  const native=require('../../../scripts/deploy/package-cd-windows-native-input.cjs');
  const admission=await native.admit({sourceRoot:root,source:built.source,packageName:'host-app'});
  native.verifyBuild({sourceRoot:root,source:built.source,packageName:'host-app',buildReceiptPath:state,identity:admission.identity});return;
 }
 if(platform!=='mac'||process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===undefined&&process.env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT===undefined)return;
 const admission=await require('./cd-native-inputs.cjs').admit({package:'packages/host-app',platform:'darwin',buildScript:'build',nativeBuildInput:process.env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT});
 try{
 const original=receiptFiles.read(nativeReceiptFile(built));
 if(!original||!original.bytes.equals(nativeReceipt(built,admission.identity)))throw Error('Original Host native input receipt is unavailable or changed; preserve the saved build');
 await admission.verify();
 }finally{await admission.close();}
}

async function closeNativeBuildInputs(admission,operation){
 if(platform!=='mac'||!admission)return;
 if(operation){
  const lifecycle=require('../../../scripts/deploy/package-output-lifecycle.cjs'),context=lifecycle.frozenContext(path.dirname(operation.evidence),root);
  const execution=context&&receiptFiles.read(path.join(context.execution,'root.json'));
  const state=execution&&JSON.parse(execution.bytes);
  if(!state||state.state!=='closed'||state.nativeRecordedProcessGroupsClosedVerified!==true||state.nativeDescendantClosureVerified!==false||!lifecycle.inspectGroups(context).closed){
   console.warn('[PackageOutput] Host native input scope retained; original native groups are not confirmed closed.');return;
  }
 }
 await admission.close();
}

async function main(){
 const args=process.argv.slice(2).filter(arg=>arg!=='--');
 if(args.length===1&&args[0]==='--help'){
  console.log('build: native customer release using existing baseline/factory/restore inputs (unsigned Windows, signed Mac); deploy: publish that exact build to the public GitHub release repository. CD uses the shared monotonic release version. Optional --channel canary|stable (default stable), Required stages deploy:canary, deploy:verify-canary, deploy, deploy:verify-production use the same saved build; verify stages require actual cohort/runtime/tool proof. Optional --windows-signing-policy signed|unsigned-user-accepted; Windows defaults to unsigned-user-accepted.');
  return;
 }
 const options={};
 for(let i=1;i<args.length;i+=2){
  const key=args[i],value=args[i+1];
  if(!['--channel','--windows-signing-policy'].includes(key)||Object.hasOwn(options,key)||!value)throw Error('Use optional --channel canary|stable and --windows-signing-policy.');
  options[key]=value;
 }
 if(!platform||!['build','deploy','verify-canary','verify-production','mac-app-store-build','mac-app-store'].includes(args[0]))throw Error('Use build, deploy, verify-canary, verify-production, mac-app-store-build or mac-app-store on the original native runner.');
 const macStore=args[0]==='mac-app-store'||args[0]==='mac-app-store-build';
 if(macStore&&(platform!=='mac'||Object.keys(options).length))throw Error('Mac App Store build/upload accepts no overrides and requires the original Mac runner.');
 const verificationChannel=args[0]==='verify-canary'?'canary':args[0]==='verify-production'?'stable':null;
 const channel=options['--channel']??verificationChannel??'stable';
 if(!['canary','stable'].includes(channel)||verificationChannel&&channel!==verificationChannel)throw Error('Use the required canary or stable verification channel.');
 let policy=options['--windows-signing-policy']??process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY??(platform==='win'?'unsigned-user-accepted':'signed');
 if(!['signed','unsigned-user-accepted','unsigned-build-only'].includes(policy)||platform!=='win'&&policy!=='signed')throw Error('Explicit Windows signing policy required');
 const source=git('rev-parse','HEAD');
 if(macStore){
  const nativeAdmission=await prepareNativeBuild(source,true);
  try{
   if(!nativeAdmission?.macAppStore)throw Error('Pinned Mac App Store native inputs required');
   const store=require('./package-mac-store.cjs');
   await store[args[0]==='mac-app-store-build'?'buildMacAppStore':'publishMacAppStore']({source,nativeAdmission});
  }finally{await nativeAdmission?.close();}
  return;
 }
 if(args[0]==='build'){
  if(platform==='mac'&&process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===source)execFileSync(process.execPath,[path.join(root,'scripts/deploy/package-publication-owner.cjs'),'--preflight-mac'],{cwd:root,stdio:'pipe'});
  const nativeAdmission=await prepareNativeBuild(source);
  let operation;
  try{
  if(nativeAdmission?.policy){if(options['--windows-signing-policy']!==undefined&&options['--windows-signing-policy']!==nativeAdmission.policy)throw Error('Frozen Windows build policy differs');policy=nativeAdmission.policy;}
  if(policy==='unsigned-build-only'&&!nativeAdmission)throw Error('Closed Windows local build inputs required');
  const continuous=process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===source,version=packageVersion(root,'host-app',source,continuous);
  operation=await receiptCustody.begin({packageName:'host-app',platform,sourceRoot:root,source,version,stateFile:state});
  try{
   if(nativeAdmission)await nativeAdmission.verify();
   const directory=await require('../../../scripts/deploy/build-github-package.cjs').build('host-app',platform,policy,operation.reservation);
   const built={source,version,platform,directory,continuous,windowsSigningPolicy:policy,assets:await assets(directory,version)};
   await operation.publish(built);
   if(nativeAdmission){await nativeAdmission.verify();if(platform==='win')require('../../../scripts/deploy/package-cd-windows-native-input.cjs').sealBuild({sourceRoot:root,source,packageName:'host-app',buildReceiptPath:state,identity:nativeAdmission.identity});else receiptFiles.exclusive(nativeReceiptFile(built),nativeReceipt(built,nativeAdmission.identity));}
   await operation.finish(true);
   console.log('Built host-app '+version+': '+directory);
  }catch(error){try{await operation.finish(false);}catch{/* Preserve original capsule and failure. */}throw error;}
  }finally{await closeNativeBuildInputs(nativeAdmission,operation);}
  if(platform==='win'&&nativeAdmission?.policy==='unsigned-build-only'){
   const store=spawnSync(process.execPath,[path.join(root,'scripts/deploy/with-heavy-deploy-lease.js'),'--label','host-store-package','--wait-ms','60000','--',process.execPath,path.join(root,'scripts/dev/low-resource-run.js'),'--',process.execPath,path.join(__dirname,'package-windows-store.cjs')],{cwd:root,env:process.env,stdio:'inherit',windowsHide:true});
   if(store.error)throw store.error;
   if(store.status!==0||store.signal)throw Error('Windows Store package did not finish; preserve the original Host build and Store output');
  }
  return;
 }
 if(!fs.existsSync(state))throw Error('Run pnpm run build first in this checkout.');
 const originalReceipt=receiptFiles.read(state);if(!originalReceipt)throw Error('Original native package receipt required');
 const built=JSON.parse(originalReceipt.bytes);
 receiptCustody.validateBuild(built,'host-app',platform);
 if(built.windowsSigningPolicy==='unsigned-build-only')policy='unsigned-build-only';
 if(Object.keys(built).sort().join(',')!=='assets,continuous,directory,platform,source,version,windowsSigningPolicy'||
  typeof built.continuous!=='boolean'||built.source!==source||built.version!==packageVersion(root,'host-app',source,built.continuous)||
  built.platform!==platform||built.windowsSigningPolicy!==policy||typeof built.directory!=='string'||!path.isAbsolute(built.directory)||
  JSON.stringify(built.assets)!==JSON.stringify(await assets(built.directory,built.version)))throw Error('Built source/version/platform/policy or artifact bytes changed; run pnpm run build again.');
 await verifyNativeReceipt(built);
 let acceptance;
 try{
 if(policy==='unsigned-build-only'){
  acceptance=await require('../../../scripts/deploy/package-windows-publication-acceptance.cjs').admit({packageName:'host-app',sourceRoot:root,source,version:built.version,channel,buildReceiptPath:state});
  policy=acceptance.policy;acceptance.verify();
 }
 receiptFiles.unchanged(state,originalReceipt);
 if(verificationChannel){
  if(process.env.AGLIT_PACKAGE_CD_EMPLOYEE_ID!==undefined){
   await require('../../../scripts/deploy/original-package-qualification.cjs').verifyPublished(verificationChannel,process.env.AGLIT_PACKAGE_CD_EMPLOYEE_ID);
   receiptFiles.unchanged(state,originalReceipt);
  }
  const verification=spawnSync(process.execPath,[path.join(root,'scripts/deploy/verify-package-release-cohort.cjs'),'--package','host-app','--channel',verificationChannel,'--build-receipt',state],{cwd:root,stdio:'inherit',env:process.env});
  if(verification.error||verification.status!==0)throw Error('Required Host '+verificationChannel+' cohort verification failed; saved build is retained.');
  receiptFiles.unchanged(state,originalReceipt);acceptance?.verify();
  return;
 }
 const result=spawnSync(process.execPath,[path.join(root,'scripts/deploy/github-package-release.cjs'),'host-app','--mode','deploy','--channel',channel,'--platform',platform,'--release-dir',built.directory,'--source',source,'--version',built.version,'--windows-signing-policy',policy],{cwd:root,stdio:'inherit',env:process.env});
 if(result.error||result.status!==0)throw Error('Host publication failed ('+(result.status??'start failure')+')');
 receiptFiles.unchanged(state,originalReceipt);acceptance?.verify();
 }finally{acceptance?.close();}
}
void main().catch(error=>{console.error(error.message);process.exitCode=1;});
