'use strict';
// Installed code reads only the owner's fixed private execution configuration.
// Repository registration never supplies host paths, credentials or executable
// overrides. No legacy process, queue, gate or history is part of admission.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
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
 const read=process.platform==='win32'?files.readProtectedWindowsConfiguration:files.read;
 const file=configPath(),saved=read(file);if(!saved)return null;
 const value=JSON.parse(saved.bytes);
 need(exact(value,[...configSchema.required,...['macNotaryProfile','windowsRuntimePublisherConfiguration'].filter(key=>Object.hasOwn(value,key))])&&value.version===1&&typeof value.repositoryUrl==='string'&&value.repositoryUrl.length<=2048&&
  [value.nodeExecutable,value.operatorConfigRoot,value.stateDirectory].every(absolute)&&Array.isArray(value.nativeInputs)&&value.nativeInputs.length<=64,'Invalid private Pipeline execution configuration');
 need(value.macNotaryProfile===undefined||process.platform==='darwin'&&typeof value.macNotaryProfile==='string'&&!/[\r\n\0]/.test(value.macNotaryProfile)&&new RegExp(configSchema.properties.macNotaryProfile.pattern).test(value.macNotaryProfile),'Invalid local Mac notarization profile');
 need(value.windowsRuntimePublisherConfiguration===undefined||process.platform==='win32'&&absolute(value.windowsRuntimePublisherConfiguration),'Invalid original Windows runtime publisher configuration path');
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
 const current=read(file);
 need(current&&current.stamp===saved.stamp&&current.bytes.equals(saved.bytes),'Private Pipeline execution configuration changed');
 return {value,saved,file};
}
function environment(config,context){
 const findInput=(packagePath,branch)=>config.nativeInputs.find(value=>value.packagePath===packagePath&&value.branch===branch&&value.platform===process.platform);
 let input=findInput(context.packagePath,context.branch);
 if(!input&&context.packagePath==='packages/desktop-app'&&repositoryIdentity(context.repositoryUrl)==='github.com/aglit-ai/monorepo'){
  const legacyBranch=process.platform==='darwin'&&context.branch==='mac-store'?'mac-store':
    process.platform==='win32'&&context.branch==='windows-store'?'windows':undefined;
  if(legacyBranch)input=findInput('packages/host-app',legacyBranch);
 }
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
// Scoped native parents own <profile>/pipelines directly. The original
// unscoped Computer Use queue remains <configured>/device. Both are fixed
// private candidates; never search arbitrary profiles or create an alias.
function pipelineStateRecord(file){
 files.canonical(file);let before;try{before=fs.lstatSync(file,{bigint:true});}catch(error){if(error.code==='ENOENT')return null;throw error;}
 need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1n&&before.size>0n&&before.size<=16777216n&&(typeof process.getuid!=='function'||before.uid===BigInt(process.getuid()))&&(process.platform==='win32'||!(before.mode&0o077n)),'Private original Pipeline state required');
 const stamp=s=>[s.dev,s.ino,s.size,s.mode,s.uid,s.nlink,s.mtimeNs,s.ctimeNs].map(String).join(':'),fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{need(stamp(before)===stamp(fs.fstatSync(fd,{bigint:true})),'Original Pipeline state changed');const body=process.platform==='win32'?require('../../../scripts/deploy/pipeline-windows-private.cjs').heldPrivateBytes(file,16777216):fs.readFileSync(fd);need(stamp(before)===stamp(fs.fstatSync(fd,{bigint:true}))&&stamp(before)===stamp(fs.lstatSync(file,{bigint:true})),'Original Pipeline state changed');return JSON.parse(body);}finally{fs.closeSync(fd);}
}
function resolvePipelineRunState(input){
 need(exact(input,['commandContext','runId','configRevision',...(Object.hasOwn(input||{},'pipelineId')?['pipelineId']:[])])&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(input.runId||'')&&/^[a-f0-9]{64}$/.test(input.configRevision||''),'Exact original Pipeline run selector required');
 const context=validateContext(input.commandContext),config=configuration();need(config&&config.saved.sha256===context.reference.sha256&&repositoryIdentity(config.value.repositoryUrl)===repositoryIdentity(context.repositoryUrl),'Frozen private Pipeline execution configuration changed');
 const matches=[];
 for(const stateRoot of [config.value.stateDirectory,path.join(config.value.stateDirectory,'device')]){
  files.canonical(stateRoot);if(!fs.existsSync(stateRoot))continue;
  files.directory(stateRoot);const state=pipelineStateRecord(path.join(stateRoot,'state.json'));if(!state||!state.pipelines||!state.repositories)continue;
  files.directory(stateRoot,true);need(state.version===1&&typeof state.pipelines==='object'&&!Array.isArray(state.pipelines)&&typeof state.repositories==='object'&&!Array.isArray(state.repositories),'Original Pipeline state layout required');
  const entries=Object.entries(state.pipelines);need(entries.length<=4096,'Bounded original Pipeline state required');
  for(const [pipelineId,pipeline]of entries.filter(([,value])=>(Array.isArray(value.openRunIds)?value.openRunIds:value.activeRunId?[value.activeRunId]:[]).includes(input.runId))){
   need(/^pipeline-[a-f0-9]{32}$/.test(pipelineId)&&pipeline.id===pipelineId&&(input.pipelineId===undefined||input.pipelineId===pipelineId),'Original Pipeline package binding differs');
   const repository=state.repositories[pipeline.repositoryId];need(repository&&repository.branch==='master'&&repositoryIdentity(repository.repositoryUrl)===repositoryIdentity(context.repositoryUrl),'Original master Pipeline repository required');
   const runFile=path.join(stateRoot,'runs',pipelineId,input.runId+'.json'),run=pipelineStateRecord(runFile);
   need(run&&run.id===input.runId&&run.pipelineId===pipelineId&&run.repositoryId===pipeline.repositoryId&&run.sourceCommit===context.sourceCommit&&run.configRevision===input.configRevision&&run.packagePath===pipeline.packagePath&&run.status==='running'&&!run.imported&&!run.historicalOnly&&Array.isArray(run.commands)&&run.commands.length<=4096&&Array.isArray(run.nodes)&&run.nodes.length<=4096,'Original active Pipeline run differs');
   need(run.packagePath===context.packagePath || run.nodes.some(node=>node.packageSource===context.packagePath&&node.command&&
     (!context.branch||node.branch===context.branch)),'Original Pipeline command package source differs');
   matches.push({stateRoot,stateDirectory:config.value.stateDirectory,pipelineId,state,pipeline,run,runFile,commandContext:context});
  }
 }
 need(matches.length<=1,'Original Pipeline run has ambiguous registered state roots');files.unchanged(config.file,config.saved);return matches[0]||null;
}
function assertPipelineRunLaunch(resolved,launch){
 need(resolved&&launch&&launch.stateDirectory===resolved.stateRoot&&launch.nativeEnvironment?.AGLIT_PACKAGE_CD_STATE_DIRECTORY===resolved.stateDirectory&&launch.runId===resolved.run.id&&launch.sourceCommit===resolved.run.sourceCommit&&launch.configRevision===resolved.run.configRevision&&launch.commandContext?.reference?.path===resolved.commandContext.reference.path&&launch.commandContext.reference.sha256===resolved.commandContext.reference.sha256&&launch.commandContext.packagePath===resolved.commandContext.packagePath&&launch.commandContext.sourceCommit===resolved.run.sourceCommit,'Original native Pipeline state/profile binding differs');
 if(resolved.run.packagePath!==launch.commandContext.packagePath){
  const run=resolved.run;
  const command=run.commands.find(value=>value.status==='running'&&value.attempts?.at(-1)?.token===launch.token);
  const node=run.nodes.find(value=>value.key===command?.id);
  need(node?.packageSource===launch.commandContext.packagePath&&node.command===launch.script&&node.branch===launch.commandContext.branch&&
    launch.cwd===path.join(launch.buildDirectory,node.packageSource),'Original native command package source differs');
 }
 files.canonical(launch.stateDirectory);
}
// A runner derives its own execution configuration when it has none. The
// controller supplies only the repository URL; every host path comes from this
// device's fixed layout, never from repository registration:
//   ~/.aglit-ai/pipelines/operator                                operator files (.env.*, keys)
//   ~/.aglit-ai/pipelines/native-inputs/<package>/<branch>.json   native build inputs
// An existing execution.json is owner-authored and stays authoritative.
const pipelinesRoot=()=>path.join(os.homedir(),'.aglit-ai/pipelines');
const nativeInputsRoot=()=>path.join(pipelinesRoot(),'native-inputs');
// Inputs a runner can state for itself: Staging Windows Desktop builds are always unsigned.
const builtInNativeInputs=Object.freeze({win32:{'desktop-app':{windows:{kind:'aglit-package-cd-windows-native-input-v1',package:'desktop-app',windowsSigningPolicy:'unsigned-build-only',inputs:{}}}}});
const SUPPORTED_NODE_MAJOR=22;
function probeNode(executable,env){
 try{
  const actual=JSON.parse(execFileSync(executable,['-p','JSON.stringify({executable:process.execPath,node:process.versions.node,electron:Boolean(process.versions.electron)})'],
   {env,stdio:['ignore','pipe','pipe'],timeout:10000,maxBuffer:4096,windowsHide:true}));
  if(actual.electron||!/^\d+\.\d+\.\d+$/.test(actual.node||'')||Number(actual.node.split('.')[0])<SUPPORTED_NODE_MAJOR)return null;
  return {executable:fs.realpathSync(actual.executable),version:actual.node.split('.').map(Number)};
 }catch{return null;}
}
function standaloneNode(){
 const env=sessionCommandEnvironment({environment:process.env}),runtimes=path.join(os.homedir(),'.local/runtime');
 const installed=fs.existsSync(runtimes)?fs.readdirSync(runtimes).filter(name=>name.startsWith('node-v'))
  .map(name=>path.join(runtimes,name,process.platform==='win32'?'node.exe':'bin/node')).filter(file=>fs.existsSync(file)):[];
 const found=[...installed,process.platform==='win32'?'node.exe':'node'].map(file=>probeNode(file,env)).filter(Boolean)
  .sort((a,b)=>b.version[0]-a.version[0]||b.version[1]-a.version[1]||b.version[2]-a.version[2]);
 need(found.length,'This runner has no standalone Node '+SUPPORTED_NODE_MAJOR+'+ on PATH or in ~/.local/runtime; install one so it can run Pipeline commands');
 return found[0].executable;
}
async function discoveredNativeInputs(){
 const root=nativeInputsRoot();await files.privateDirectory(root,true);
 for(const [packageName,branches] of Object.entries(builtInNativeInputs[process.platform]||{})){
  await files.privateDirectory(path.join(root,packageName));
  for(const [branch,value] of Object.entries(branches)){const file=path.join(root,packageName,branch+'.json');if(!fs.existsSync(file))files.exclusive(file,JSON.stringify(value)+'\n');}
 }
 const inputs=[];
 for(const packageName of fs.readdirSync(root).sort()){
  const directory=path.join(root,packageName);if(!relative(packageName)||!fs.lstatSync(directory).isDirectory())continue;
  for(const name of fs.readdirSync(directory).sort()){
   if(!name.endsWith('.json'))continue;const branch=name.slice(0,-'.json'.length);if(!relative(branch))continue;
   inputs.push({packagePath:'packages/'+packageName,branch,platform:process.platform,file:path.join(directory,name)});
  }
 }
 return inputs;
}
// The runner's folders and files are private to its user. A missing pipelines
// folder is created private (with any missing parents). On macOS and Linux an
// existing folder is tightened to the owner. On Windows an existing folder that
// inherits wider access is reported, not rewritten: removing inheritance
// re-permissions every build file below it, which takes hours on a busy runner.
async function privatePipelinesRoot(){
 const root=pipelinesRoot();
 if(!fs.existsSync(root)){await files.privateDirectory(root,true);return;}
 if(process.platform==='win32'){
  try{await require('../../../scripts/deploy/pipeline-windows-private.cjs').admitPrivateDirectoryAsync(root);}
  catch{console.warn('[Pipelines] '+root+' inherits access from its parent folder. Controllers older than this release need it private to read execution.json; make it private once with icacls /inheritance:r.');}
  return;
 }
 const stat=fs.lstatSync(root);
 need(stat.isDirectory()&&!stat.isSymbolicLink()&&(typeof process.getuid!=='function'||stat.uid===process.getuid()),'The pipelines folder must be a directory owned by this runner user');
 if(stat.mode&0o077)fs.chmodSync(root,0o700);
}
/** Write this runner's execution configuration if it has none. Returns true when it wrote one. */
async function ensureLocalPipelineExecution({repositoryUrl,stateDirectory}){
 if(fs.existsSync(configPath()))return false;
 repositoryIdentity(repositoryUrl);need(absolute(stateDirectory),'Absolute Pipeline state directory required');
 await privatePipelinesRoot();
 const operatorConfigRoot=path.join(pipelinesRoot(),'operator');await files.privateDirectory(operatorConfigRoot,true);
 const value={version:1,repositoryUrl,nodeExecutable:standaloneNode(),operatorConfigRoot,stateDirectory,nativeInputs:await discoveredNativeInputs()};
 // The pipelines folder need not be private (Windows profiles inherit
 // Administrators), but the file must be: write it privately beside the operator
 // files, then link it into place. Linking also refuses to replace a config that appeared meanwhile.
 const temporary=path.join(operatorConfigRoot,'.execution-'+process.pid+'-'+randomUUID()+'.json');
 files.exclusive(temporary,JSON.stringify(value,null,1)+'\n');
 try{fs.linkSync(temporary,configPath());}
 catch(error){if(error.code==='EEXIST')return false;throw error;}
 finally{fs.unlinkSync(temporary);}
 need(configuration(),'Derived Pipeline execution configuration was not readable');
 console.log('[Pipelines] Wrote this runner execution configuration at '+configPath()+' with '+value.nativeInputs.length+' native input(s)');
 return true;
}
function assertLocalPipelineExecutionConfigured(){if(!configuration())throw Error('Set up device-local Pipeline execution before using native maintenance');}
module.exports={ensureLocalPipelineExecution,assertLocalPipelineExecutionConfigured,readLocalPipelineExecution,resolveLocalPipelineContext,resolvePipelineRunState,assertPipelineRunLaunch};
