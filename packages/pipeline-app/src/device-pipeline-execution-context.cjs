'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {sessionCommandEnvironment}=require('../../../scripts/deploy/pipeline-session-environment.cjs');
const {readOriginalWindowsTaskContext}=require('./original-windows-launch-context.cjs');
// Only the physical-Windows artifact compiler sets this flag. Runtime platform
// checks remain intact; ordinary source/API bundles retain the original reader.
const {readOriginalAgleLaunchContext}=typeof __AGLIT_PHYSICAL_WINDOWS_ARTIFACT__!=='undefined'&&__AGLIT_PHYSICAL_WINDOWS_ARTIFACT__
 ? {readOriginalAgleLaunchContext(){throw Error('Original Agle launch context is unavailable in the physical Windows artifact');}}
 : require('./original-agle-launch-context.cjs');
function resolveCommandContext(context,nativeEnvironment={}){
 if(context?.kind==='local-pipeline')return require('./device-pipeline-local-execution.cjs').resolveLocalPipelineContext(context,nativeEnvironment);
 if(context!==undefined&&context!==null){
  if(!context||typeof context!=='object'||Array.isArray(context)||Object.keys(context).sort().join(',')!=='kind,reference,reviewedNamesSha256'||!['original-agle','original-windows'].includes(context.kind))throw Error('Invalid trusted native launch context');
  const original=(context.kind==='original-agle'?readOriginalAgleLaunchContext:readOriginalWindowsTaskContext)(context.reference,{reviewedNamesSha256:context.reviewedNamesSha256});
  return {executable:original.executable,environment:original.environment,context,environmentSha256:original.environmentSha256};
 }
 // The trusted scheduler supplies the closed native-environment allowlist.
 // Ordinary local commands need no legacy launcher certificate; native input
 // bytes, signed artifacts and publication policy are checked by their owners.
 const environment=sessionCommandEnvironment({environment:process.env});
 let executable=process.execPath;
 if(process.versions.electron){
  const raw=execFileSync(process.platform==='win32'?'node.exe':'node',['-p','JSON.stringify({executable:process.execPath,node:process.versions.node,electron:Boolean(process.versions.electron)})'],{env:environment,stdio:['ignore','pipe','pipe'],timeout:10000,maxBuffer:4096});
  const actual=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));if(actual.electron||!path.isAbsolute(actual.executable||'')||!/^\d+\.\d+\.\d+$/.test(actual.node||'')||Number(actual.node.split('.')[0])<22)throw Error('A standalone supported Node toolchain is required');executable=actual.executable;
 }
 return {executable,environment,context:null};
}
module.exports={resolveCommandContext};
