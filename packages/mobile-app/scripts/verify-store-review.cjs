#!/usr/bin/env node
'use strict';
// Store workflows are package commands: exact candidate + provider read + exit.
const path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const custody=require('./package-receipt-custody.cjs');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const {assertRecordedVersion}=require('../../../scripts/deploy/mobile-release-version.cjs');
const {observeCandidate}=require('../../../scripts/deploy/pipeline-mobile-stores.cjs');
const {savedPackagePlatform}=require('./package-platform.cjs');
const root=path.resolve(__dirname,'../../..');
const need=(value,message)=>{if(!value)throw Error(message);};
const same=(file,held)=>{const current=custody.read(file);need(current&&current.stamp===held.stamp&&current.bytes.equals(held.bytes),'Saved store candidate changed during verification');};
function operatorConfig(){
 const explicit=process.env.AGLIT_PIPELINE_RUNNER_CONFIG,file=explicit||path.join(os.homedir(),'.aglit-ai/pipeline/config.json');
 need(path.isAbsolute(file),'Absolute existing store operator configuration required');
 const held=files.read(file);if(!held){need(!explicit,'Existing store operator configuration unavailable');return {repo:root};}
 let value;try{value=JSON.parse(held.bytes);}catch{throw Error('Existing store operator configuration invalid');}
 need(value&&typeof value==='object'&&!Array.isArray(value),'Existing store operator configuration invalid');
 const operator=value.operatorConfigRoot??value.repo??root;
 need(typeof operator==='string'&&path.isAbsolute(operator)&&path.normalize(operator)===operator,'Original store operator root required');
 files.directory(operator);files.unchanged(file,held);return {operatorConfigRoot:operator};
}
async function savedCandidate(platform){
 const file=path.join(root,'.deploy-state/mobile-app-'+platform+'-package.json'),receipt=custody.read(file);
 need(receipt,'Build and deploy the selected mobile artifact before verifying store review');
 const built=JSON.parse(receipt.bytes);custody.validateBuild(built);
 const git=args=>execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false',...args],{cwd:root,encoding:'utf8',timeout:5000,maxBuffer:65536,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_OPTIONAL_LOCKS:'0'}}).trim();
 const source=()=>{
  need(built.platform===platform&&git(['rev-parse','--show-toplevel'])===root&&git(['rev-parse','HEAD'])===built.source&&!git(['status','--porcelain','--untracked-files=no']),'Exact saved mobile source required');
  need(process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===undefined||process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===built.source,'Admitted mobile source differs');
  assertRecordedVersion(root,built.source,built.version,{platform,continuous:process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===undefined?undefined:true});
 };
 source();
 const output=path.join(os.homedir(),'.aglit-ai/pipelines/release-artifacts',platform);
 const relative=path.relative(output,built.directory);
 need(relative==='current'||/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(relative),'Original mobile output directory required');
 files.directory(output);files.directory(built.directory);
 const checkpointFile=path.join(built.directory,platform==='ios'?'.aglit-ios-package-upload.json':'.aglit-android-package-production.json'),checkpoint=custody.read(checkpointFile);
 need(checkpoint,'Exact uploaded or submitted mobile checkpoint required');
 const saved=JSON.parse(checkpoint.bytes),b=saved.binding;let build;
 if(platform==='ios'){
  need(Object.keys(saved).sort().join(',')==='binding,state,version'&&saved.version===1&&saved.state==='uploaded'&&
   b&&Object.keys(b).sort().join(',')==='build,bundleId,sha256,source,version'&&b.source===built.source&&b.sha256===built.sha256&&b.bundleId==='ai.aglit.mobile'&&b.version===built.version,'Exact uploaded iOS candidate required');
  build=b.build;
 }else{
  need(Object.keys(saved).sort().join(',')==='binding,createdAt,editId,productionVersionCode,reason,state,updatedAt,version,versionCode'&&saved.version===1&&saved.state==='submitted'&&saved.reason===null&&
   b&&Object.keys(b).sort().join(',')==='packageName,receiptSha256,sha256,source,version'&&b.packageName==='ai.aglit.mobile'&&b.source===built.source&&b.version===built.version&&b.sha256===built.sha256&&b.receiptSha256===receipt.sha256,'Exact submitted Android candidate required');
  build=saved.versionCode;need(typeof build==='string'&&/^[1-9][0-9]{0,9}$/.test(build)&&Number(build)<=2100000000,'Exact Google Play version code required');
  need(typeof saved.editId==='string'&&/^[A-Za-z0-9_-]{1,200}$/.test(saved.editId)&&Number.isSafeInteger(saved.createdAt)&&saved.createdAt>0&&Number.isSafeInteger(saved.updatedAt)&&saved.updatedAt>=saved.createdAt&&saved.updatedAt<=Date.now()&&
   (saved.productionVersionCode===null||typeof saved.productionVersionCode==='string'&&/^[1-9][0-9]{0,9}$/.test(saved.productionVersionCode)&&Number(saved.productionVersionCode)<Number(build)),'Exact submitted Android checkpoint required');
 }
 need(typeof build==='string'&&/^[1-9][0-9]{0,31}$/.test(build),'Exact native build identity required');
 const unchanged=async()=>{source();same(file,receipt);same(checkpointFile,checkpoint);need(await custody.digestArtifact(built.artifact)===built.sha256,'Saved mobile artifact bytes changed');same(file,receipt);same(checkpointFile,checkpoint);source();};
 await unchanged();
 return {store:platform==='ios'?'app-store':'google-play',sourceCommit:built.source,version:built.version,build,unchanged};
}
async function main(args=process.argv.slice(2)){
 need(args.length===0||args.length===1&&['--ios','--android'].includes(args[0]),'Use an optional --ios or --android store workflow selector');
 const candidate=await savedCandidate(args.length?args[0].slice(2):await savedPackagePlatform(root));
 const observed=await observeCandidate(operatorConfig(),{store:candidate.store,version:candidate.version,build:candidate.build});
 await candidate.unchanged();
 need(observed.build===candidate.build&&(candidate.store==='google-play'||observed.version===candidate.version),'Store response does not match the exact saved candidate');
 console.log(JSON.stringify({...observed,sourceCommit:candidate.sourceCommit,candidateVersion:candidate.version}));
 if(observed.state!=='published'){
  const detail=observed.state==='rejected'?(observed.reason||'The store API does not provide the reviewer message.'):observed.state==='unknown'?'Store status is unavailable.':'Store approval or publication is still pending.';
  throw Error('Store workflow '+observed.state+': '+detail+' '+observed.consoleUrl);
 }
 return observed;
}
if(require.main===module)main().catch(error=>{console.error(error.message||'Store verification failed');process.exitCode=1;});
module.exports={main};
