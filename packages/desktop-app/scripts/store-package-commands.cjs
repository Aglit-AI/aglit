#!/usr/bin/env node
'use strict';
// Store builds retain the original native inputs and artifact custody.
const path=require('node:path');
const {execFileSync,spawnSync,spawn}=require('node:child_process');
const {packageVersion}=require('../../../scripts/deploy/package-release-version.cjs');
const {desktopPath,toolchainPath}=require('../../../scripts/deploy/store-controller-toolchain.cjs');
const receiptCustody=require('../../../scripts/deploy/package-build-receipt.cjs');
const root=path.resolve(__dirname,'../../..'),host=path.join(root,'packages/host-app'),state=path.join(root,'.deploy-state/host-app-package.json');
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
const platform=process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null;
const waitingForCapacityExitCode=75;
const assets=(directory,version)=>receiptCustody.assets(directory,version,'host-app',platform);
async function prepareNativeBuild(source,requireMacAppStore=false){
 const selector=process.env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT;
 if(platform==='win'&&(selector!==undefined||process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==undefined)){
  if(typeof selector!=='string'||!path.isAbsolute(selector)||path.resolve(selector)!==selector)
   throw Error('Windows Store build needs the Host native input of this runner at ~/.aglit-ai/pipelines/native-inputs/host-app/windows.json (guest image, OpenVMM assets and Codex MSIX); the Staging runner lists it in its execution configuration');
  // The OpenVMM input contract uses the selected Store toolchain's pinned schema validator.
  require('../../../scripts/deploy/package-build-dependencies.cjs').ensurePackageDependencies(path.join(root,toolchainPath()));
  const native=require('../../../scripts/deploy/package-cd-windows-native-input.cjs');
  const admission=await native.admit({sourceRoot:root,source,packageName:'host-app',toolPackage:toolchainPath()===desktopPath?'desktop-store-controller':'host-app',selector});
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
 // Reject stale frozen policy before dependency provisioning or Store runtime outputs.
 if(requireMacAppStore)require('./compile-store-controller.cjs').managedViewerPolicyInputs(source);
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
 preparedTools=await require('./store-mac-build-dependencies.cjs').dependencies({source:root,revision:source,stateDirectory,environment:native.buildEnvironment(process.env,admission),run:async(command,args,options)=>{
  await admission.verify();
  await new Promise((resolve,reject)=>{
   const child=spawn(command,args,options);child.once('error',reject);
   child.once('close',(code,signal)=>code===0?resolve():reject(Object.assign(Error('Host dependency command failed ('+(signal??code)+')'),code===waitingForCapacityExitCode&&!signal?{exitCode:waitingForCapacityExitCode}:{})));
  });
 }});
 await admission.verify();
 // The package command owns its native environment. The controller supplies
 // only the configured descriptor path, never individual input overrides.
 for(const key of Object.keys(process.env))if(!(key in preparedTools.environment))delete process.env[key];
 Object.assign(process.env,preparedTools.environment);
 return{identity:admission.identity,environment:admission.environment,async verify(){await admission.verify();preparedTools.verify();},close};
 }catch(error){try{await close();}catch{console.warn('Host native input cleanup remains incomplete; preserve its original receipts.');}throw error;}
}
async function main(){
 const args=process.argv.slice(2).filter(arg=>arg!=='--');
 if(args.length===1&&args[0]==='--help'){
  console.log('Desktop Store packaging: build (Mac App Store or native Windows AppX), mac-app-store-build, deploy (Mac: upload and review), mac-app-store (upload only), mac-app-store-review (submit exact upload).');
  return;
 }
 if(args.length!==1||!['build','deploy','mac-app-store-build','mac-app-store','mac-app-store-review','desktop-mac-app-store-release','desktop-mac-app-store-review'].includes(args[0]))throw Error('Host GitHub publication retired; use the app store build and upload commands.');
 if(!platform)throw Error('Original Mac arm64 or Windows x64 store runner required');
 const macStore=platform==='mac';
 if(!macStore&&args[0]==='deploy')throw Error('Windows Store deploy is not scripted yet; the Pipeline Windows Store workflows submit it');
 if(!macStore&&args[0]!=='build')throw Error('Mac App Store command requires the original Mac runner');
 delete process.env.AGLIT_STORE_CONTROLLER_TOOLCHAIN;
 const sameDirectory=(left,right)=>platform==='win'?left.toLowerCase()===right.toLowerCase():left===right;
 if([path.join(root,'packages/desktop-app'),path.join(root,desktopPath)].some(directory=>sameDirectory(process.cwd(),directory)))process.env.AGLIT_STORE_CONTROLLER_TOOLCHAIN='desktop';
 const source=git('rev-parse','HEAD');
 const desktopReview=args[0]==='desktop-mac-app-store-review';
 if(macStore&&(desktopReview||args[0]==='mac-app-store-review')){
  await require('./store-mac-review.cjs').main({source,packageName:desktopReview?'desktop-app':'host-app'});return;
 }
 // Native input preparation rewrites this process environment; review runs with the original one.
 const originalEnvironment={...process.env};
 if(macStore){
  const nativeAdmission=await prepareNativeBuild(source,true);
  try{
   if(!nativeAdmission)throw Error('Original Mac App Store native inputs required');
   const store=require('./store-package-mac.cjs');
   await store[['mac-app-store','deploy','desktop-mac-app-store-release'].includes(args[0])?'publishMacAppStore':'buildMacAppStore']({source,nativeAdmission});
  }catch(error){
   if(error.code!=='MAC_STORE_VERSION_PENDING')throw error;
   const env=originalEnvironment,file=env.AGLIT_PIPELINE_RESULT_FILE;
   if(!file||!path.isAbsolute(file)||env.AGLIT_PIPELINE_PENDING_RESULT_VERSION!=='1'||
      env.AGLIT_PIPELINE_SOURCE_COMMIT!==source||!/^[a-f0-9-]{36}$/.test(env.AGLIT_PIPELINE_RUN_ID||''))throw error;
   const files=require('../../../scripts/deploy/package-receipt-files.cjs');
   files.directory(path.dirname(file),true);
   const result=JSON.stringify({version:1,pending:true,message:error.message})+'\n';
   const previous=files.read(file);
   if(previous)files.replace(file,result,previous);else files.exclusive(file,result);
   console.log(error.message);
   return;
  }finally{await nativeAdmission?.close();}
  // deploy submits the exact upload for review in the same Pipeline stage.
  if(args[0]==='deploy'||args[0]==='desktop-mac-app-store-release'){
   const direct=args[0]==='desktop-mac-app-store-release';
   execFileSync(process.execPath,[__filename,direct?'desktop-mac-app-store-review':'mac-app-store-review'],
    {cwd:direct?path.join(root,'packages/desktop-app'):host,env:originalEnvironment,stdio:'inherit'});
  }
  return;
 }
 if(args[0]==='build'){
  const nativeAdmission=await prepareNativeBuild(source);
  let operation;
  if(nativeAdmission?.policy!=='unsigned-build-only')throw Error('Windows Store build needs the Host native input of this runner at ~/.aglit-ai/pipelines/native-inputs/host-app/windows.json (guest image, OpenVMM assets and Codex MSIX); the Staging runner lists it in its execution configuration');
  const policy='unsigned-build-only';
  const continuous=process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===source,version=packageVersion(root,'host-app',source,continuous);
  operation=await receiptCustody.begin({packageName:'host-app',platform,sourceRoot:root,source,version,stateFile:state});
  try{
   if(nativeAdmission)await nativeAdmission.verify();
   const directory=await require('../../../scripts/deploy/build-github-package.cjs').build('host-app',platform,policy,operation.reservation);
   const built={source,version,platform,directory,continuous,windowsSigningPolicy:policy,assets:await assets(directory,version)};
   await operation.publish(built);
   if(nativeAdmission){await nativeAdmission.verify();require('../../../scripts/deploy/package-cd-windows-native-input.cjs').sealBuild({sourceRoot:root,source,packageName:'host-app',buildReceiptPath:state,identity:nativeAdmission.identity});}
   await operation.finish(true);
   console.log('Built host-app '+version+': '+directory);
  }catch(error){try{await operation.finish(false);}catch{/* Preserve original capsule and failure. */}throw error;}
  if(platform==='win'&&nativeAdmission?.policy==='unsigned-build-only'){
   const store=spawnSync(process.execPath,[path.join(__dirname,'store-package-windows.cjs')],{cwd:root,env:process.env,stdio:'inherit',windowsHide:true});
   if(store.error)throw store.error;
   if(store.status!==0||store.signal)throw Error('Windows Store package did not finish; preserve the original Host build and Store output');
  }
  return;
 }
}
void main().catch(error=>{
 if(error.exitCode!==waitingForCapacityExitCode)console.error(error.message);
 process.exitCode=error.exitCode===waitingForCapacityExitCode?waitingForCapacityExitCode:1;
});
