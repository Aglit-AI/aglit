'use strict';
// Promotion reads original private Pipeline custody, never a caller-supplied report path.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const files=require('./package-receipt-files.cjs');
const schema=require('../../packages/pipeline-app/src/pipeline-cli-acceptance.schema.json');
const denied='Original-device CLI acceptance required';
const need=value=>{if(!value)throw Error(denied);};
function validate(value,rule){
 if(rule.oneOf){let matches=0;for(const branch of rule.oneOf){try{validate(value,branch);matches++;}catch{}}need(matches===1);return;}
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
 validate(report,schema);validateCandidate(report.candidate);need(context&&same(report.candidate,context.candidate));
 for(const key of ['runId','attemptId','deviceId','executionId'])need(report[key]===context[key]);
 const ids=new Set();for(const item of report.cases){need(!ids.has(item.id)&&item.status==='passed'&&item.evidence.length>0);ids.add(item.id);}
 if(report.candidate.tag==='staging'){
  need(ids.size===6&&report.platform===context.platform&&report.automaticUpdate.beforeVersion!==report.automaticUpdate.afterVersion&&report.automaticUpdate.afterVersion===report.candidate.version&&report.automaticUpdate.afterIntegrity===report.candidate.integrity);
  const journeys=new Set();for(const item of report.functionalJourneys){need(!journeys.has(item.id)&&item.status==='passed'&&item.evidence.length>0);journeys.add(item.id);}need(journeys.size===15);
 }else need(ids.size===5);return report;
}
function ancestors(run,node){
 const seen=new Set(),result=[];function visit(key){need(!seen.has(key)&&seen.size<4096);seen.add(key);const item=run.nodes.find(value=>value.key===key);need(item);result.push(item);for(const parent of item.needs)if(!seen.has(parent))visit(parent);}
 for(const key of node.needs)if(!seen.has(key))visit(key);return result;
}
function validateCandidate(candidate){
 validate(candidate,schema.properties.candidate);
 if(candidate.tag==='staging'){
  need(candidate.version.endsWith('-staging.'+candidate.sourceCommit.slice(0,12)));
  for(const platform of ['darwin-arm64','win32-x64'])need(candidate.runtimePins[platform].endsWith('.staging.'+candidate.sourceCommit.slice(0,12))&&candidate.runtimeEnvironmentPins.staging[platform].endsWith('.environment-staging.staging.'+candidate.sourceCommit.slice(0,12)));
 }
 return candidate;
}
function candidateForNode(run,node,readResult){
 const preceding=ancestors(run,node);let predecessors=preceding.filter(value=>value.command==='deploy:staging-verify');
 if(!predecessors.length)predecessors=preceding.filter(value=>value.command==='deploy:staging');
 if(!predecessors.length)predecessors=preceding.filter(value=>value.command==='deploy:candidate');need(predecessors.length===1);
 const selected=predecessors[0],command=run.commands.find(value=>value.key===selected.key),previous=command?.attempts.at(-1);need(command?.status==='succeeded'&&previous?.status==='succeeded'&&previous.closureConfirmed===true);
 need(previous.exitCode===0&&(previous.kind==='command'||previous.kind==='remote'&&previous.execution?.kind==='command'&&previous.execution.command===selected.command&&previous.execution.runId===run.id&&previous.execution.nodeKey===selected.key&&previous.execution.sourceCommit===run.sourceCommit&&previous.execution.sourceAttemptId===previous.id));
 const candidate=validateCandidate(message(readResult(previous)));need(candidate.sourceCommit===run.sourceCommit&&(selected.command==='deploy:candidate'?candidate.tag==='cli-candidate':candidate.tag==='staging'));return candidate;
}
function acceptanceNodes(run,node){return ancestors(run,node).filter(value=>value.acceptance?.target==='cli');}
function acceptedCandidate(reports){
 need(Array.isArray(reports)&&reports.length>=1&&reports.length<=2);const candidate=reports[0].candidate;need(reports.every(report=>same(report.candidate,candidate)));
 if(candidate.tag==='staging')need(reports.length===2&&new Set(reports.map(report=>report.platform)).size===2&&reports.every(report=>['darwin','win32'].includes(report.platform))&&new Set(reports.map(report=>report.deviceId)).size===2);else need(reports.length===1);return candidate;
}
function matches(candidate,options){
 need(candidate.sourceCommit===options.source);
 if(options.version!==undefined)need(candidate.version===options.version&&candidate.integrity===options.integrity&&same(candidate.runtimePins,options.runtimePins)&& (candidate.tag!=='staging'||same(candidate.runtimeEnvironmentPins,options.runtimeEnvironmentPins)));
}
function resolve(run,node,attempt,receipt,readResult){
 need(run&&!run.imported&&run.packagePath==='packages/cli'&&node?.acceptance?.target==='cli');
 need(attempt?.kind==='remote'&&receipt?.status==='succeeded'&&receipt.closureConfirmed===true);
 const ref=attempt.execution;need(ref&&ref.kind==='agent'&&/^[a-f0-9]{64}$/.test(run.configRevision||'')&&ref.authorizationId===ref.binding?.authorizationId&&ref.runId===run.id&&ref.pipelineId===run.pipelineId&&ref.nodeKey===node.key&&ref.sourceCommit===run.sourceCommit&&ref.configRevision===run.configRevision&&ref.sourceAttemptId===attempt.id&&ref.receiptId&&ref.binding?.targetDeviceId&&ref.binding.nodeKey===node.key&&['darwin','win32'].includes(ref.platform)&&ref.platform===(node.platform||'win32'));
 const target=require('../../packages/pipeline-app/src/pipeline-cli-target.cjs');target.assertBinding(ref.binding);
 const candidate=candidateForNode(run,node,readResult);need(candidate.tag==='staging'||ref.platform==='win32');
 const context={candidate,...(candidate.tag==='staging'?{platform:ref.platform}:{}),runId:run.id,attemptId:attempt.id,deviceId:ref.binding.targetDeviceId,executionId:ref.receiptId};
 return {context,report:admitReport(message(receipt.result),context)};
}
function admitLocal(options){
 need(options&&['source,sourceRoot','integrity,runtimePins,source,sourceRoot,version','integrity,runtimeEnvironmentPins,runtimePins,source,sourceRoot,version'].includes(Object.keys(options).sort().join(',')));
 const {sourceRoot,source,version,integrity,runtimePins}=options;
 need(path.isAbsolute(sourceRoot)&&fs.realpathSync(sourceRoot)===sourceRoot&&/^[a-f0-9]{40}$/.test(source));
 const runId=process.env.AGLIT_PIPELINE_RUN_ID;need(/^[a-f0-9-]{36}$/.test(runId||'')&&process.env.AGLIT_PIPELINE_SOURCE_COMMIT===source);
 const local=require('../../packages/pipeline-app/src/device-pipeline-local-execution.cjs');
 const configured=local.readLocalPipelineExecution({repositoryUrl:'https://github.com/Aglit-AI/monorepo.git',packagePath:'packages/cli',branch:'',sourceCommit:source});
 const registered=configured&&/^[a-f0-9]{64}$/.test(process.env.AGLIT_PIPELINE_CONFIG_REVISION||'')?local.resolvePipelineRunState({commandContext:configured.commandContext,runId,configRevision:process.env.AGLIT_PIPELINE_CONFIG_REVISION}):null;
 // Only the retained v1 path may fall back to its original fixed legacy queue.
 const root=registered?.stateRoot??path.join(os.homedir(),'.aglit-ai/pipelines/device'),runs=path.join(root,'runs');files.directory(root,true);files.directory(runs,true);
 const snapshots=[],fds=[];let closed=false;
 const read=file=>{const original=files.read(file);need(original);const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));fds.push(fd);files.unchanged(file,original);snapshots.push([file,original]);return JSON.parse(original.bytes);};
 try{
  const entries=fs.readdirSync(runs);need(entries.length<=512);const candidates=entries.filter(id=>/^[a-z0-9][a-z0-9-]{0,95}$/.test(id)&&fs.existsSync(path.join(runs,id,runId+'.json')));need(candidates.length===1);
  const pipelineId=candidates[0],runFile=path.join(runs,pipelineId,runId+'.json'),run=read(runFile);
  snapshots.pop(); // The live run advances; verify the exact closed acceptance projection below.
  need(run.id===runId&&run.pipelineId===pipelineId&&run.sourceCommit===source&&run.buildDirectory===sourceRoot);
  const promotions=run.commands.filter(command=>command.status==='running'&&run.nodes.some(node=>node.key===command.key&&['deploy','deploy:verify-production'].includes(node.command)));need(promotions.length===1);
  const promotion=promotions[0],promotionAttempt=promotion.attempts.at(-1);need(promotionAttempt?.kind==='command'&&promotionAttempt.status==='running'&&/^[a-f0-9-]{36}$/.test(promotionAttempt.id||'')&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(promotionAttempt.token||''));
  const promotionLaunch=read(path.join(root,'commands',pipelineId,runId,promotionAttempt.id,'launch.json'));
  need(promotionLaunch.token===promotionAttempt.token&&promotionLaunch.runId===runId&&promotionLaunch.sourceCommit===source&&promotionLaunch.configRevision===run.configRevision&&promotionLaunch.script===run.nodes.find(value=>value.key===promotion.key).command&&promotionLaunch.buildDirectory===sourceRoot&&promotionLaunch.cwd===path.join(sourceRoot,'packages/cli'));
  const promotionNode=run.nodes.find(value=>value.key===promotion.key),nodes=acceptanceNodes(run,promotionNode);need(nodes.length>=1&&nodes.length<=2);
  const result=a=>read(path.join(root,'commands',pipelineId,runId,a.id,'result.json'));
  const reports=nodes.map(node=>{const command=run.commands.find(value=>value.key===node.key),attempt=command?.attempts.at(-1);need(command?.status==='succeeded'&&attempt?.status==='succeeded'&&attempt.closureConfirmed===true);return resolve(run,node,attempt,{status:attempt.status,closureConfirmed:attempt.closureConfirmed,result:result(attempt)},result).report;});
  const accepted=acceptedCandidate(reports);matches(accepted,options);
  let nativeReceipt;
  if(accepted.tag==='staging')nativeReceipt=read(path.join(root,'commands',pipelineId,runId,promotionAttempt.id,'receipt.json'));
  const verifyProfile=()=>{
   if(accepted.tag!=='staging')return;
   need(run.status==='running'&&!run.imported&&!run.historicalOnly&&promotionAttempt.closureConfirmed!==true);
   const current=registered?local.resolvePipelineRunState({commandContext:configured.commandContext,runId,configRevision:process.env.AGLIT_PIPELINE_CONFIG_REVISION,pipelineId:run.pipelineId}):null;
   need(current&&current.stateRoot===root);local.assertPipelineRunLaunch(current,promotionLaunch);
   need(configured&&promotionLaunch.commandContext?.reference?.sha256===configured.commandContext.reference.sha256&&promotionLaunch.commandContext.packagePath==='packages/cli'&&promotionLaunch.commandContext.sourceCommit===source&&promotionLaunch.commandContext.branch===(promotionNode.branch||'')&&promotionLaunch.nativeEnvironment?.AGLIT_PACKAGE_CD_STATE_DIRECTORY===configured.nativeEnvironment.AGLIT_PACKAGE_CD_STATE_DIRECTORY);
   const resolved=local.resolveLocalPipelineContext(promotionLaunch.commandContext,promotionLaunch.nativeEnvironment);need(fs.realpathSync(process.execPath)===resolved.executable);
   need(typeof promotionLaunch.supervisorEntry==='string'&&path.isAbsolute(promotionLaunch.supervisorEntry)&&/^[a-f0-9]{64}$/.test(promotionLaunch.supervisorEntrySha256||''));files.canonical(promotionLaunch.supervisorEntry);
   need(require('node:crypto').createHash('sha256').update(fs.readFileSync(promotionLaunch.supervisorEntry)).digest('hex')===promotionLaunch.supervisorEntrySha256&&nativeReceipt.status==='running'&&nativeReceipt.closureConfirmed!==true&&nativeReceipt.token===promotionAttempt.token&&nativeReceipt.supervisorPid===promotionAttempt.supervisorPid&&nativeReceipt.supervisorIdentity?.pid===nativeReceipt.supervisorPid&&nativeReceipt.supervisorIdentity.birth);
   need(require('./package-publication-owner.cjs').assertPipelineSupervisorRole(nativeReceipt.supervisorPid,{executable:process.execPath,entry:promotionLaunch.supervisorEntry,launchPath:path.join(root,'commands',pipelineId,runId,promotionAttempt.id,'launch.json')}).birth===nativeReceipt.supervisorIdentity.birth);
  };
  const verify=()=>{need(!closed);verifyProfile();for(const [file,original]of snapshots)files.unchanged(file,original);
    const current=files.read(runFile);need(current);const value=JSON.parse(current.bytes);
    need(value.id===run.id&&value.pipelineId===run.pipelineId&&value.sourceCommit===source&&value.buildDirectory===sourceRoot&&(accepted.tag!=='staging'||value.status==='running'&&!value.imported&&!value.historicalOnly)&&same(value.nodes,run.nodes));
    const currentPromotion=value.commands.find(command=>command.key===promotion.key),currentAttempt=currentPromotion?.attempts.at(-1);
    need(currentPromotion?.status==='running'&&currentAttempt?.status==='running'&&currentAttempt.id===promotionAttempt.id&&currentAttempt.kind===promotionAttempt.kind&&currentAttempt.token===promotionAttempt.token&&same(currentAttempt.execution,promotionAttempt.execution));
    for(const key of ancestors(run,promotionNode).map(value=>value.key)){const before=run.commands.find(item=>item.key===key),after=value.commands.find(item=>item.key===key);need(before&&after&&same(before,after));}
    const target=require('../../packages/pipeline-app/src/pipeline-cli-target.cjs');for(const node of nodes)target.assertBinding(value.commands.find(item=>item.key===node.key).attempts.at(-1).execution.binding);
  };
  const close=()=>{if(!closed){closed=true;for(const fd of fds)fs.closeSync(fd);}};
  verify();return Object.freeze({verify,close,candidate:accepted,reports});
 }catch(error){for(const fd of fds)fs.closeSync(fd);throw error;}
}
async function admitRemote(options){
 need(options&&['source,sourceRoot','integrity,runtimePins,source,sourceRoot,version','integrity,runtimeEnvironmentPins,runtimePins,source,sourceRoot,version'].includes(Object.keys(options).sort().join(',')));
 const {sourceRoot,source,version,integrity,runtimePins}=options,runId=process.env.AGLIT_PIPELINE_RUN_ID,configPath=process.env.AGLIT_SDK_IPC_CONFIG_PATH;
 need(typeof sourceRoot==='string'&&path.isAbsolute(sourceRoot)&&fs.realpathSync(sourceRoot)===sourceRoot&&/^[a-f0-9]{40}$/.test(source)&&process.env.AGLIT_PIPELINE_SOURCE_COMMIT===source&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(runId||''));
 need(typeof configPath==='string'&&path.isAbsolute(configPath)&&path.basename(configPath)==='sdk-ipc.json'&&path.basename(path.dirname(configPath))==='ipc');
 files.directory(path.dirname(configPath),true);const original=files.read(configPath);need(original);let closed=false;
 const read=async()=>{
  need(!closed);files.unchanged(configPath,original);
  const value=await require('../../packages/cli/src/control.cjs').control(configPath,'pipelines-cli-acceptance',{run_id:runId,source});
  files.unchanged(configPath,original);need(value&&Object.keys(value).sort().join(',')==='projection,sourceRoot'&&value.sourceRoot===sourceRoot);
  const projection=value.projection;need(projection&&['aglit-cli-origin-acceptance-v1','aglit-cli-origin-acceptance-v2'].includes(projection.kind));
  const reports=projection.kind==='aglit-cli-origin-acceptance-v2'?projection.reports:[projection.report];
  need(Object.keys(projection).sort().join(',')===(projection.kind==='aglit-cli-origin-acceptance-v2'?'kind,promotion,reports':'kind,promotion,report'));
  require('../../packages/pipeline-app/src/pipeline-cli-origin-acceptance.cjs').selector(projection.promotion);
  need(projection.promotion.runId===runId&&projection.promotion.sourceCommit===source);
  for(const report of reports){validate(report,schema);need(report.runId===runId);admitReport(report,{candidate:report.candidate,platform:report.platform,runId:report.runId,attemptId:report.attemptId,deviceId:report.deviceId,executionId:report.executionId});}
  matches(acceptedCandidate(reports),options);return value;
 };
 const originalProjection=await read();
 const reports=originalProjection.projection.kind==='aglit-cli-origin-acceptance-v2'?originalProjection.projection.reports:[originalProjection.projection.report];
 return Object.freeze({candidate:acceptedCandidate(reports),reports,verify:async()=>{need(same(await read(),originalProjection));},close:()=>{closed=true;}});
}
function admit(options){
 try{return admitLocal(options);}catch(error){if(!process.env.AGLIT_SDK_IPC_CONFIG_PATH)throw error;return admitRemote(options);}
}
module.exports={admit,admitReport,resolve,validate,validateCandidate,candidateForNode,acceptanceNodes,acceptedCandidate};
