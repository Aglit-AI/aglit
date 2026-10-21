'use strict';
// Bounded compatibility boundary for the one original Package CD installation.
// It never signals a process, changes gates, edits native state or retires a service.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const {repositoryIdentity}=require('./device-pipeline-service.cjs');
const deviceId='6274c588cc041450';
const physicalHost='allens-macbook-pro.tailnet.ts.net';
const packages=new Set(['public-api','web-app','model-proxy-service','mobile-app','desktop-app','host-app']);
const isOriginalRepository=url=>{try{return repositoryIdentity(url)==='github.com/aglit-ai/monorepo';}catch{return false;}};
function privateFile(file,maximum=1048576,content=true){
 const before=fs.lstatSync(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>maximum||
   fs.realpathSync(file)!==file||before.uid!==process.getuid()||before.mode&0o022)throw Error('Original native pipeline file custody unavailable');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const held=fs.fstatSync(fd),bytes=content?fs.readFileSync(fd):undefined,after=fs.lstatSync(file);
  if(['dev','ino','size','mtimeMs','ctimeMs'].some(key=>before[key]!==held[key]||held[key]!==after[key]))throw Error('Original native pipeline file changed');
  return bytes;
 }finally{fs.closeSync(fd);}
}
function configuration(configPath){
 const value=JSON.parse(privateFile(configPath));
 if(value.branch!=='master'||value.report?.key!=='package-cd:agle'||!path.isAbsolute(value.stateDirectory)||
   path.resolve(value.stateDirectory)!==value.stateDirectory||!Array.isArray(value.targets)||!value.targets.length||value.targets.length>32||
   value.targets.some(target=>!packages.has(target.package?.replace(/^packages\//,''))||!/^packages\/[a-z0-9-]+$/.test(target.package)||!path.isAbsolute(target.directory)||!/^[-a-z0-9]{1,64}$/.test(target.id)))throw Error('Original Agle pipeline configuration unavailable');
 return value;
}
function createLegacyPipelineCustody(identity){
 const configPath=identity.configPath||path.join(os.homedir(),'.aglit-ai/package-cd/config.json');
 let leases=[],binding;
 function close(){for(const database of leases.reverse()){try{database.close();}catch{}}leases=[];}
 function acquire(){
  if(leases.length)return;
  const config=configuration(configPath);
  // Native launchd registration must be deliberately retired first. An idle
  // launcher can still admit new work and therefore never establishes handoff.
  try{execFileSync('/bin/launchctl',['print','gui/'+process.getuid()+'/ai.aglit.package-cd'],{stdio:'pipe',timeout:5000,maxBuffer:16384});throw Error('Original native launcher remains registered');}
  catch(error){if(error.status!==113)throw error;}
  if(fs.existsSync(path.join(config.stateDirectory,'controllers/active.json')))throw Error('Original native controller custody remains unresolved');
  const owners=[...new Set(config.targets.map(target=>target.package.slice('packages/'.length)))];
  const paths=[path.join(config.stateDirectory,'controllers/launcher.sqlite'),path.join(config.stateDirectory,'runner-lock.sqlite'),
   ...owners.map(owner=>path.join(config.stateDirectory,'package-dispatch',owner+'-lease.sqlite'))];
  try{
   for(const file of paths){privateFile(file,512*1024*1024,false);const database=new DatabaseSync(file);try{database.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');}catch(error){database.close();throw error;}leases.push(database);}
   const file=path.join(config.stateDirectory,'package-dispatch/journal.sqlite');privateFile(file,512*1024*1024,false);
   const journal=new DatabaseSync(file);
   try{journal.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');if(journal.prepare('SELECT owner FROM owners WHERE active_id IS NOT NULL LIMIT 1').get())throw Error('Original native package owner remains active');}
   catch(error){journal.close();throw error;}
   leases.push(journal);binding=config;
  }catch(error){close();throw error;}
 }
 function policy(pipeline){
  if(!isOriginalRepository(pipeline.repositoryUrl))return {allowed:true};
  if(identity.deviceId!==deviceId)return {allowed:false,reason:'This repository remains assigned to Agle on its original physical host'};
  if(process.platform!=='darwin')return {allowed:false,reason:'Original Agle native custody is unavailable'};
  // Retirement alone does not transfer gates, queued source or historical
  // evidence. Only the controlled in-process migration may certify adoption.
  if(identity.migrationReady?.(pipeline)!==true)return {allowed:false,reason:'Waiting for verified adoption of original queues, gates and history'};
  try{acquire();return {allowed:true};}
  catch{return {allowed:false,reason:'Waiting for the original Agle launcher and admitted package work to retire safely'};}
 }
 function nativeEnvironment(input){
  if(!isOriginalRepository(input.repositoryUrl))return {};
  const decision=policy(input);
  if(!decision.allowed)throw Error(decision.reason);
  const target=binding.targets.find(target=>target.package===input.packagePath&&
   (!target.platform||target.platform===(input.node.platform||process.platform))&&
   (input.packagePath!=='packages/mobile-app'||!input.node.branch||target.buildScript==='build:'+input.node.branch.split('/')[0]));
  if(!target)throw Error('Original package native input binding unavailable');
  return {AGLIT_PACKAGE_CD_SOURCE_COMMIT:input.sourceCommit,AGLIT_PACKAGE_CD_STATE_DIRECTORY:binding.stateDirectory,
   ...(target.nativeBuildInput?{AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT:target.nativeBuildInput}:{})};
 }
 return {policy,nativeEnvironment,close,inspect:()=>({deviceId,physicalHost,config:configuration(configPath),handoffHeld:leases.length>0})};
}
module.exports={createLegacyPipelineCustody,isOriginalRepository};
