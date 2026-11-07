'use strict';
// Installed code reads only the owner's fixed private execution configuration.
// Repository registration never supplies host paths, credentials or executable
// overrides. No legacy process, queue, gate or history is part of admission.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const {repositoryIdentity}=require('./device-pipeline-repository.cjs');
const {sessionCommandEnvironment}=require('../../../scripts/deploy/pipeline-session-environment.cjs');
const configSchema=require('./device-pipeline-local-execution.schema.json');
const contextSchema=require('./device-pipeline-local-context.schema.json');
const configPath=()=>path.join(os.homedir(),'.aglit-ai/pipelines/execution.json');
const need=(value,message)=>{if(!value)throw Error(message);};
function exact(value,keys){return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys.slice().sort().join(',');}
function absolute(value){return typeof value==='string'&&value.length<=4096&&path.isAbsolute(value)&&path.resolve(value)===value&&!/[\0\r\n]/.test(value);}
function relative(value,empty=false){return typeof value==='string'&&value.length<=512&&(empty&&value===''||value==='.'||/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9._-]+)*$/.test(value))&&!value.split('/').some(part=>part==='..'||part==='.git'||part==='node_modules');}
function configuration(){
 const file=configPath(),saved=files.read(file);if(!saved)return null;
 const value=JSON.parse(saved.bytes);
 need(exact(value,[...configSchema.required,...(Object.hasOwn(value,'macNotaryProfile')?['macNotaryProfile']:[])])&&value.version===1&&typeof value.repositoryUrl==='string'&&value.repositoryUrl.length<=2048&&
  [value.nodeExecutable,value.operatorConfigRoot,value.stateDirectory].every(absolute)&&Array.isArray(value.nativeInputs)&&value.nativeInputs.length<=64,'Invalid private Pipeline execution configuration');
 need(value.macNotaryProfile===undefined||process.platform==='darwin'&&typeof value.macNotaryProfile==='string'&&!/[\r\n\0]/.test(value.macNotaryProfile)&&new RegExp(configSchema.properties.macNotaryProfile.pattern).test(value.macNotaryProfile),'Invalid local Mac notarization profile');
 repositoryIdentity(value.repositoryUrl);
 const seen=new Set();
 for(const input of value.nativeInputs){
  need(exact(input,configSchema.properties.nativeInputs.items.required)&&relative(input.packagePath)&&relative(input.branch,true)&&
   ['darwin','win32','linux'].includes(input.platform)&&absolute(input.file),'Invalid private Pipeline native input');
  const key=JSON.stringify([input.packagePath,input.branch,input.platform]);need(!seen.has(key),'Duplicate private Pipeline native input');seen.add(key);
 }
 files.directory(value.operatorConfigRoot);files.directory(value.stateDirectory);
 const node=fs.lstatSync(value.nodeExecutable);need(node.isFile()&&!node.isSymbolicLink()&&fs.realpathSync(value.nodeExecutable)===value.nodeExecutable&&
  (typeof process.getuid!=='function'||[0,process.getuid()].includes(node.uid)&&!(node.mode&0o022)),'Canonical standalone Pipeline Node required');
 files.unchanged(file,saved);return {value,saved,file};
}
function environment(config,context){
 const input=config.nativeInputs.find(value=>value.packagePath===context.packagePath&&value.branch===context.branch&&value.platform===process.platform);
 return {AGLIT_DEPLOY_CONFIG_ROOT:config.operatorConfigRoot,AGLIT_PIPELINE_RUNNER_CONFIG:configPath(),
  AGLIT_PACKAGE_CD_SOURCE_COMMIT:context.sourceCommit,AGLIT_PACKAGE_CD_STATE_DIRECTORY:config.stateDirectory,
  ...(input?{AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT:input.file}:{})};
}
function validateContext(value){
 need(exact(value,contextSchema.required)&&value.kind==='local-pipeline'&&exact(value.reference,['path','sha256'])&&
  value.reference.path===configPath()&&/^[a-f0-9]{64}$/.test(value.reference.sha256||'')&&
  typeof value.repositoryUrl==='string'&&value.repositoryUrl.length<=2048&&relative(value.packagePath)&&relative(value.branch,true)&&
  /^[a-f0-9]{40}$/.test(value.sourceCommit||''),'Invalid local Pipeline execution context');
 repositoryIdentity(value.repositoryUrl);return value;
}
function readLocalPipelineExecution(input){
 const config=configuration();if(!config||repositoryIdentity(config.value.repositoryUrl)!==repositoryIdentity(input.repositoryUrl))return null;
 const commandContext=validateContext({kind:'local-pipeline',reference:{path:config.file,sha256:config.saved.sha256},
  repositoryUrl:input.repositoryUrl,packagePath:input.packagePath,branch:input.branch,sourceCommit:input.sourceCommit});
 return {commandContext,nativeEnvironment:environment(config.value,commandContext)};
}
function resolveLocalPipelineContext(context,nativeEnvironment){
 validateContext(context);const config=configuration();
 need(config&&config.saved.sha256===context.reference.sha256&&repositoryIdentity(config.value.repositoryUrl)===repositoryIdentity(context.repositoryUrl),'Frozen private Pipeline execution configuration changed');
 const expected=environment(config.value,context);
 need(exact(nativeEnvironment,Object.keys(expected))&&Object.entries(expected).every(([key,value])=>nativeEnvironment[key]===value),'Pipeline native environment differs from frozen configuration');
 const session=sessionCommandEnvironment({environment:process.env});
 const actual=JSON.parse(execFileSync(config.value.nodeExecutable,['-p','JSON.stringify({executable:process.execPath,node:process.versions.node,electron:Boolean(process.versions.electron)})'],
  {env:session,stdio:['ignore','pipe','pipe'],timeout:10000,maxBuffer:4096,windowsHide:true}));
 need(!actual.electron&&fs.realpathSync(actual.executable)===config.value.nodeExecutable&&/^\d+\.\d+\.\d+$/.test(actual.node||'')&&Number(actual.node.split('.')[0])>=22,'Standalone supported Pipeline Node required');
 return {executable:config.value.nodeExecutable,environment:Object.freeze({...session,...(config.value.macNotaryProfile?{APPLE_NOTARY_PROFILE:config.value.macNotaryProfile}:{})}),context};
}
function assertLocalPipelineExecutionConfigured(){if(!configuration())throw Error('Set up device-local Pipeline execution before using native maintenance');}
module.exports={assertLocalPipelineExecutionConfigured,readLocalPipelineExecution,resolveLocalPipelineContext};
