'use strict';
// Promotion reads original private Pipeline custody, never a caller-supplied report path.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const files=require('./package-receipt-files.cjs');
const schema=require('../../packages/pipeline-app/src/pipeline-cli-acceptance.schema.json');
const denied='Original-device CLI acceptance required';
const need=value=>{if(!value)throw Error(denied);};
function validate(value,rule){
 if(rule.const!==undefined)need(value===rule.const);
 if(rule.enum)need(rule.enum.includes(value));
 if(rule.type==='object'){need(value&&typeof value==='object'&&!Array.isArray(value));need(Object.keys(value).sort().join(',')===rule.required.slice().sort().join(','));for(const key of rule.required)validate(value[key],rule.properties[key]);}
 if(rule.type==='string')need(typeof value==='string'&&value.trim()&& !/[\x00-\x1f\x7f]/.test(value)&&(!rule.pattern||new RegExp(rule.pattern).test(value))&&(!rule.maxLength||value.length<=rule.maxLength));
 if(rule.type==='array'){need(Array.isArray(value)&&value.length>=(rule.minItems||0)&&value.length<=rule.maxItems);for(const item of value)validate(item,rule.items);}
}
const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
function canonical(value){return Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;}
function message(result){need(result&&!result.truncated&&typeof result.message==='string'&&result.message.length<=32768);return JSON.parse(result.message);}
function admitReport(report,context){
 validate(report,schema);need(context&&same(report.candidate,context.candidate));
 for(const key of ['runId','attemptId','deviceId','executionId'])need(report[key]===context[key]);
 const ids=new Set();for(const item of report.cases){need(!ids.has(item.id)&&item.status==='passed'&&item.evidence.length>0);ids.add(item.id);}
 need(ids.size===5);return report;
}
function candidateForNode(run,node,readResult){
 const predecessors=run.nodes.filter(value=>value.command==='deploy:candidate'&&node.needs.includes(value.key));need(predecessors.length===1);
 const command=run.commands.find(value=>value.key===predecessors[0].key),previous=command?.attempts.at(-1);need(command?.status==='succeeded'&&previous?.status==='succeeded'&&previous.closureConfirmed===true);
 need(previous.exitCode===0&&(previous.kind==='command'||previous.kind==='remote'&&previous.execution?.kind==='command'&&previous.execution.command==='deploy:candidate'&&previous.execution.runId===run.id&&previous.execution.nodeKey===predecessors[0].key&&previous.execution.sourceCommit===run.sourceCommit&&previous.execution.sourceAttemptId===previous.id));
 const candidate=message(readResult(previous));validate(candidate,schema.properties.candidate);need(candidate.sourceCommit===run.sourceCommit);
 return candidate;
}
function resolve(run,node,attempt,receipt,readResult){
 need(run&&!run.imported&&run.packagePath==='packages/cli'&&node?.acceptance?.target==='iris');
 need(attempt?.kind==='remote'&&receipt?.status==='succeeded'&&receipt.closureConfirmed===true);
 const ref=attempt.execution;need(ref&&ref.kind==='agent'&&/^[a-f0-9]{64}$/.test(run.configRevision||'')&&ref.authorizationId===ref.binding?.authorizationId&&ref.runId===run.id&&ref.pipelineId===run.pipelineId&&ref.nodeKey===node.key&&ref.sourceCommit===run.sourceCommit&&ref.configRevision===run.configRevision&&ref.sourceAttemptId===attempt.id&&ref.receiptId&&ref.binding?.targetDeviceId&&ref.binding.nodeKey===node.key&&ref.platform==='win32');
 const target=require('../../packages/pipeline-app/src/pipeline-cli-target.cjs');target.assertBinding(target.read(run.buildDirectory,run.sourceCommit),ref.binding);
 const candidate=candidateForNode(run,node,readResult);
 const context={candidate,runId:run.id,attemptId:attempt.id,deviceId:ref.binding.targetDeviceId,executionId:ref.receiptId};
 return {context,report:admitReport(message(receipt.result),context)};
}
function admitLocal(options){
 need(options&&Object.keys(options).sort().join(',')==='integrity,runtimePins,source,sourceRoot,version');
 const {sourceRoot,source,version,integrity,runtimePins}=options;
 need(path.isAbsolute(sourceRoot)&&fs.realpathSync(sourceRoot)===sourceRoot&&/^[a-f0-9]{40}$/.test(source));
 const runId=process.env.AGLIT_PIPELINE_RUN_ID;need(/^[a-f0-9-]{36}$/.test(runId||'')&&process.env.AGLIT_PIPELINE_SOURCE_COMMIT===source);
 const root=path.join(os.homedir(),'.aglit-ai/pipelines/device'),runs=path.join(root,'runs');files.directory(root,true);files.directory(runs,true);
 const snapshots=[],fds=[];let closed=false;
 const read=file=>{const original=files.read(file);need(original);const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));fds.push(fd);files.unchanged(file,original);snapshots.push([file,original]);return JSON.parse(original.bytes);};
 try{
  const entries=fs.readdirSync(runs);need(entries.length<=512);const candidates=entries.filter(id=>/^[a-z0-9][a-z0-9-]{0,95}$/.test(id)&&fs.existsSync(path.join(runs,id,runId+'.json')));need(candidates.length===1);
  const pipelineId=candidates[0],runFile=path.join(runs,pipelineId,runId+'.json'),run=read(runFile);
  snapshots.pop(); // The live run advances; verify the exact closed acceptance projection below.
  need(run.id===runId&&run.pipelineId===pipelineId&&run.sourceCommit===source&&run.buildDirectory===sourceRoot);
  const promotions=run.commands.filter(command=>command.status==='running'&&run.nodes.some(node=>node.key===command.key&&node.command==='deploy'));need(promotions.length===1);
  const promotion=promotions[0],promotionAttempt=promotion.attempts.at(-1);need(promotionAttempt?.kind==='command'&&promotionAttempt.status==='running'&&/^[a-f0-9-]{36}$/.test(promotionAttempt.id||'')&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(promotionAttempt.token||''));
  const promotionLaunch=read(path.join(root,'commands',pipelineId,runId,promotionAttempt.id,'launch.json'));
  need(promotionLaunch.token===promotionAttempt.token&&promotionLaunch.runId===runId&&promotionLaunch.sourceCommit===source&&promotionLaunch.configRevision===run.configRevision&&promotionLaunch.script==='deploy'&&promotionLaunch.buildDirectory===sourceRoot&&promotionLaunch.cwd===path.join(sourceRoot,'packages/cli'));
  const nodes=run.nodes.filter(node=>node.acceptance?.target==='iris');need(nodes.length===1);const node=nodes[0],command=run.commands.find(value=>value.key===node.key),attempt=command?.attempts.at(-1);need(command?.status==='succeeded'&&attempt?.status==='succeeded'&&attempt.closureConfirmed===true);
  const result=a=>read(path.join(root,'commands',pipelineId,runId,a.id,'result.json'));
  const resolved=resolve(run,node,attempt,{status:attempt.status,closureConfirmed:attempt.closureConfirmed,result:result(attempt)},result);
  need(resolved.context.candidate.version===version&&resolved.context.candidate.integrity===integrity&&same(resolved.context.candidate.runtimePins,runtimePins));
  const verify=()=>{need(!closed);for(const [file,original]of snapshots)files.unchanged(file,original);
    const current=files.read(runFile);need(current);const value=JSON.parse(current.bytes);
    need(value.id===run.id&&value.pipelineId===run.pipelineId&&value.sourceCommit===source&&value.buildDirectory===sourceRoot&&same(value.nodes,run.nodes));
    const currentPromotion=value.commands.find(command=>command.key===promotion.key),currentAttempt=currentPromotion?.attempts.at(-1);
    need(currentPromotion?.status==='running'&&currentAttempt?.status==='running'&&currentAttempt.id===promotionAttempt.id&&currentAttempt.kind===promotionAttempt.kind&&currentAttempt.token===promotionAttempt.token&&same(currentAttempt.execution,promotionAttempt.execution));
    for(const key of [node.key,...node.needs]){const before=run.commands.find(item=>item.key===key),after=value.commands.find(item=>item.key===key);need(before&&after&&same(before,after));}
    const target=require('../../packages/pipeline-app/src/pipeline-cli-target.cjs');target.assertBinding(target.read(sourceRoot,source),value.commands.find(item=>item.key===node.key).attempts.at(-1).execution.binding);
  };
  const close=()=>{if(!closed){closed=true;for(const fd of fds)fs.closeSync(fd);}};
  verify();return Object.freeze({verify,close});
 }catch(error){for(const fd of fds)fs.closeSync(fd);throw error;}
}
async function admitRemote(options){
 need(options&&Object.keys(options).sort().join(',')==='integrity,runtimePins,source,sourceRoot,version');
 const {sourceRoot,source,version,integrity,runtimePins}=options,runId=process.env.AGLIT_PIPELINE_RUN_ID,configPath=process.env.AGLIT_SDK_IPC_CONFIG_PATH;
 need(typeof sourceRoot==='string'&&path.isAbsolute(sourceRoot)&&fs.realpathSync(sourceRoot)===sourceRoot&&/^[a-f0-9]{40}$/.test(source)&&process.env.AGLIT_PIPELINE_SOURCE_COMMIT===source&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(runId||''));
 need(typeof configPath==='string'&&path.isAbsolute(configPath)&&path.basename(configPath)==='sdk-ipc.json'&&path.basename(path.dirname(configPath))==='ipc');
 files.directory(path.dirname(configPath),true);const original=files.read(configPath);need(original);let closed=false;
 const read=async()=>{
  need(!closed);files.unchanged(configPath,original);
  const value=await require('../../packages/cli/src/control.cjs').control(configPath,'pipelines-cli-acceptance',{run_id:runId,source});
  files.unchanged(configPath,original);need(value&&Object.keys(value).sort().join(',')==='projection,sourceRoot'&&value.sourceRoot===sourceRoot);
  const projection=value.projection;need(projection?.kind==='aglit-cli-origin-acceptance-v1'&&Object.keys(projection).sort().join(',')==='kind,promotion,report');
  require('../../packages/pipeline-app/src/pipeline-cli-origin-acceptance.cjs').selector(projection.promotion);
  need(projection.promotion.runId===runId&&projection.promotion.sourceCommit===source);validate(projection.report,schema);
  const report=projection.report;need(report.runId===runId&&report.candidate.sourceCommit===source&&report.candidate.version===version&&report.candidate.integrity===integrity&&same(report.candidate.runtimePins,runtimePins));
  admitReport(report,{candidate:report.candidate,runId:report.runId,attemptId:report.attemptId,deviceId:report.deviceId,executionId:report.executionId});return value;
 };
 const originalProjection=await read();
 return Object.freeze({verify:async()=>{need(same(await read(),originalProjection));},close:()=>{closed=true;}});
}
function admit(options){
 try{return admitLocal(options);}catch(error){if(!process.env.AGLIT_SDK_IPC_CONFIG_PATH)throw error;return admitRemote(options);}
}
module.exports={admit,admitReport,resolve,validate,candidateForNode};
