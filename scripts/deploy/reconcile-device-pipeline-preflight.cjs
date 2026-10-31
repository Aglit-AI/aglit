'use strict';
// Repair only a positively proven rejection before the old supervisor could
// start a package command. Missing processes alone never establish closure.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const hashes={
  'packages/pipeline-app/src/device-pipeline-command.cjs':'24836a8c5bb5f3e68e2918e210dfa9407e5b9f50aa232bd730354558c593207c',
  'packages/pipeline-app/src/device-pipeline-execution-context.cjs':'58fcbe2a775e5650973e98a9ecd602c175e29bfd456030a3f0774ccc0796cd01',
  'packages/pipeline-app/src/device-pipeline-local-execution.cjs':'a7dcb93475a06986ab7145aa2d219f7859e485de12b3d3c19e7f11b391db415b',
};
const need=value=>{if(!value)throw Error('Rejected preflight closure proof unavailable');};
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function held(file,before){
  const s=fs.lstatSync(file);
  need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.uid===process.getuid()&&s.size<=1024*1024&&fs.realpathSync(file)===file);
  if(before!==undefined)need(s.ctimeMs<=before&&s.mtimeMs<=before);
  const bytes=fs.readFileSync(file),after=fs.lstatSync(file);
  need(s.ino===after.ino&&s.dev===after.dev&&s.ctimeMs===after.ctimeMs&&s.size===after.size);
  return {bytes,sha256:sha(bytes)};
}
function inspect(file){
  need(process.platform==='darwin'&&typeof process.getuid==='function'&&process.getuid()!==0);
  const state=path.join(os.homedir(),'.aglit-ai/pipelines/device');
  need(path.isAbsolute(file)&&file===path.resolve(file)&&file.startsWith(state+'/commands/'));
  const parts=path.relative(state,file).split(path.sep);
  need(parts.length===5&&parts[0]==='commands'&&/^pipeline-[a-f0-9]{32}$/.test(parts[1])&&parts.slice(2,4).every(x=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x))&&parts[4]==='launch.json');
  const directory=path.dirname(file),receiptPath=path.join(directory,'receipt.json'),saved=held(receiptPath),receipt=JSON.parse(saved.bytes);
  need(Object.keys(receipt).sort().join(',')==='startedAt,status,supervisorIdentity,supervisorPid,token'&&receipt.status==='running');
  const started=Date.parse(receipt.startedAt);need(Number.isFinite(started)&&started<Date.now());
  const launch=held(file,started),plan=JSON.parse(launch.bytes);
  need(plan.token===receipt.token&&plan.receiptPath===receiptPath&&plan.logPath===path.join(directory,'log.json')&&plan.runId===parts[2]);
  for(const name of ['log.json','command-result.json','result.json'])need(!fs.existsSync(path.join(directory,name)));
  const context=plan.commandContext;need(context?.kind==='local-pipeline'&&context.sourceCommit===plan.sourceCommit);
  const config=held(context.reference.path,started);need(config.sha256===context.reference.sha256);
  const configuration=JSON.parse(config.bytes),root=configuration.operatorConfigRoot;
  need(path.isAbsolute(root)&&configuration.stateDirectory===path.dirname(state));
  const modules={};
  for(const [name,expected]of Object.entries(hashes)){const item=held(path.join(root,name),started);need(item.sha256===expected);modules[name]=item.sha256;}
  const local=require(path.join(root,'packages/pipeline-app/src/device-pipeline-local-execution.cjs'));
  const expected=local.readLocalPipelineExecution(context);
  need(expected&&same(expected.commandContext,context));
  const previous={...expected.nativeEnvironment,AGLIT_PIPELINE_RUNNER_CONFIG:path.join(os.homedir(),'.aglit-ai/pipeline/config.json')};
  need(same(plan.nativeEnvironment,previous)&&!same(previous,expected.nativeEnvironment));
  // In these exact unchanged module bytes this mismatch throws before the
  // Node probe, cache setup, logger, package manager or any command admission.
  let rejected=false;
  try{local.resolveLocalPipelineContext(context,plan.nativeEnvironment);}catch(error){rejected=error.message==='Pipeline native environment differs from frozen configuration';}
  need(rejected&&receipt.supervisorIdentity?.pid===receipt.supervisorPid&&typeof receipt.supervisorIdentity.birth==='string');
  const {nativeProcessIdentity}=require(path.join(root,'packages/pipeline-app/scripts/package-cd-dispatcher.cjs'));
  need(nativeProcessIdentity(receipt.supervisorPid).birth!==receipt.supervisorIdentity.birth);
  const binding={kind:'aglit-device-pipeline-rejected-preflight-v1',pipelineId:parts[1],runId:parts[2],attemptId:parts[3],sourceCommit:plan.sourceCommit,
    launchSha256:launch.sha256,originalReceiptSha256:saved.sha256,configurationSha256:config.sha256,modules,executionStarted:false,publicationSucceeded:false};
  return {binding,bindingSha256:sha(JSON.stringify(binding)),saved,receipt,receiptPath,directory};
}
function durable(file,bytes){const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function syncDirectory(directory){const fd=fs.openSync(directory,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function apply(file,expected){
  need(/^[a-f0-9]{64}$/.test(expected));const proof=inspect(file);need(proof.bindingSha256===expected);
  const directory=path.join(proof.directory,'rejected-preflight');fs.mkdirSync(directory,{mode:0o700});
  durable(path.join(directory,'original-receipt.json'),proof.saved.bytes);
  durable(path.join(directory,'inspection.json'),JSON.stringify({...proof.binding,bindingSha256:proof.bindingSha256,inspectedAt:new Date().toISOString()})+'\n');
  syncDirectory(directory);syncDirectory(proof.directory);
  need(held(proof.receiptPath).sha256===proof.saved.sha256);
  const temporary=proof.receiptPath+'.'+crypto.randomUUID()+'.tmp';
  durable(temporary,JSON.stringify({...proof.receipt,status:'failed',closureConfirmed:true,executionStarted:false,exitCode:1,completedAt:new Date().toISOString(),
    error:'Frozen environment rejected before package command admission',preflightInspectionSha256:proof.bindingSha256}));
  fs.renameSync(temporary,proof.receiptPath);syncDirectory(proof.directory);return {bindingSha256:proof.bindingSha256,closureConfirmed:true,executionStarted:false,publicationSucceeded:false};
}
module.exports={inspect,apply};
if(require.main===module){try{const [mode,file,expected,...extra]=process.argv.slice(2);need(!extra.length&&['--inspect','--apply'].includes(mode)&&(mode==='--apply'||expected===undefined));const result=mode==='--apply'?apply(file,expected):inspect(file);console.log(JSON.stringify(mode==='--inspect'?{...result.binding,bindingSha256:result.bindingSha256}:result));}catch{console.error('Rejected preflight closure proof unavailable; original attempt preserved');process.exitCode=1;}}
