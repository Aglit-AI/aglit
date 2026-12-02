#!/usr/bin/env node
'use strict';
// Mac App Store builds retain the original native inputs and artifact custody.
const path=require('node:path');
const {execFileSync,spawn}=require('node:child_process');
const {desktopPath,toolchainPath}=require('../../../scripts/deploy/store-controller-toolchain.cjs');
const root=path.resolve(__dirname,'../../..'),host=path.join(root,'packages/host-app');
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
const waitingForCapacityExitCode=75;
async function prepareNativeBuild(source){
 const selector=process.env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT;
 if(selector===undefined){
  if(process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==undefined)throw Error('Mac Host CD requires its configured native input descriptor');
  return;
 }
 const stateDirectory=process.env.AGLIT_PACKAGE_CD_STATE_DIRECTORY;
 if(process.platform!=='darwin'||process.arch!=='arm64'||typeof stateDirectory!=='string'||!path.isAbsolute(stateDirectory)||path.resolve(stateDirectory)!==stateDirectory)throw Error('Canonical native Host CD input and state paths are required');
 require('./cd-native-source.cjs').materializeNativeSource(root,source,true);
 // Reject stale frozen policy before dependency provisioning or Store runtime outputs.
 require('./compile-store-controller.cjs').managedViewerPolicyInputs(source);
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
  console.log('Mac App Store packaging: build, mac-app-store-build, deploy (upload and review), mac-app-store (upload only), mac-app-store-review (submit exact upload).');
  return;
 }
 if(args.length!==1||!['build','deploy','mac-app-store-build','mac-app-store','mac-app-store-review','desktop-mac-app-store-release','desktop-mac-app-store-review'].includes(args[0]))throw Error('Host GitHub publication retired; use the app store build and upload commands.');
 if(process.platform!=='darwin'||process.arch!=='arm64')throw Error('Original Apple silicon Mac App Store runner required');
 delete process.env.AGLIT_STORE_CONTROLLER_TOOLCHAIN;
 if([path.join(root,'packages/desktop-app'),path.join(root,desktopPath)].includes(process.cwd()))process.env.AGLIT_STORE_CONTROLLER_TOOLCHAIN='desktop';
 const source=git('rev-parse','HEAD');
 const desktopReview=args[0]==='desktop-mac-app-store-review';
 if(desktopReview||args[0]==='mac-app-store-review'){
  await require('./store-mac-review.cjs').main({source,packageName:desktopReview?'desktop-app':'host-app'});return;
 }
 // Native input preparation rewrites this process environment; review runs with the original one.
 const originalEnvironment={...process.env};
 const nativeAdmission=await prepareNativeBuild(source);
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
}
void main().catch(error=>{
 if(error.exitCode!==waitingForCapacityExitCode)console.error(error.message);
 process.exitCode=error.exitCode===waitingForCapacityExitCode?waitingForCapacityExitCode:1;
});
