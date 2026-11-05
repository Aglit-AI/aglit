'use strict';
const schema=require('./pipeline-cli-origin-acceptance.schema.json');
const lifecycle=require('../../../scripts/deploy/cli-device-acceptance.cjs');
const need=value=>{if(!value)throw Error('Current original CLI promotion acceptance denied');};
const same=(a,b)=>a&&b&&Object.keys(a).sort().join(',')===Object.keys(b).sort().join(',')&&Object.keys(a).every(key=>a[key]===b[key]);
function selector(value){lifecycle.validate(value,schema.$defs.request);return value;}
function project({run,pipeline,repository,node,attempt,request,verified,binding,readResult}){
 selector(request);
 const feature=!!(node?.agent&&node.acceptance&&node.acceptance.target!=='iris');
 need(run&&!run.imported&&run.status==='running'&&run.id===request.runId&&run.pipelineId===request.pipelineId&&run.sourceCommit===request.sourceCommit&&run.configRevision===request.configRevision&&(feature||run.packagePath==='packages/cli'));
 need(pipeline?.activeRunId===run.id&&!pipeline.configurationError&&pipeline.status!=='configuration-error'&&!repository?.admissionHold&&(pipeline.gates[node?.key]??node?.enabledByDefault)!==false);
 const currentCommand=run.commands.find(value=>value.key===node?.key);need(currentCommand?.status==='running'&&currentCommand.attempts.at(-1)?.id===attempt?.id);
 need(node?.key===request.nodeKey&&(feature||node.command==='deploy'||node.agent&&node.acceptance?.target==='iris')&&attempt?.id===request.sourceAttemptId&&attempt.kind==='remote'&&attempt.status==='running');
 need(binding&&(feature?(binding.nodeKey===undefined||binding.nodeKey===node.key):binding.nodeKey===node.key)&&binding.authorizationId===request.authorizationId&&binding.sourcePipelineId===run.pipelineId&&binding.sourceDeviceId===verified?.targetDeviceId&&binding.targetDeviceId===verified.sourceDeviceId&&binding.sourceKeyFingerprint===verified.localKeyFingerprint&&binding.actorEmail===verified.actorEmail);
 if(binding.scopeKind==='owner-account')need(verified.scopeKind==='owner-account'&&binding.ownerId===verified.ownerId&&binding.targetKeyFingerprint===verified.sourceKeyFingerprint&&!binding.workspaceId);
 else need(binding.workspaceId&&binding.workspaceId===verified.workspaceId&&!binding.ownerId&&verified.scopeKind!=='owner-account');
 // The original admission reply may still be in flight. This returns no evidence or authority.
 if(!attempt.execution)return {kind:'aglit-cli-origin-acceptance-v1',pending:true};
 const ref=attempt.execution;for(const key of schema.$defs.request.required)need((key==='receiptId'?ref.receiptId:ref[key])===request[key]);
 need(same(ref.binding,binding));
 if(feature){need(ref.kind==='agent'&&pipeline.gates[(node.branch?node.branch+'/':'')+node.stageId]!==false);return {kind:'aglit-agent-origin-candidate-v1',workflow:{...request},candidate:require('./pipeline-agent-acceptance.cjs').candidateForWorkflow(run,node,readResult)};}
 if(node.agent){const target=require('./pipeline-cli-target.cjs');target.assertBinding(target.read(run.buildDirectory,run.sourceCommit),binding);need(ref.kind==='agent'&&node.acceptance?.target==='iris'&&ref.platform==='win32');return {kind:'aglit-cli-origin-candidate-v1',workflow:{...request},candidate:lifecycle.candidateForNode(run,node,readResult)};}
 need(ref.kind==='command'&&ref.command==='deploy');
 const qaNodes=run.nodes.filter(value=>value.acceptance?.target==='iris'&&node.needs.includes(value.key));need(qaNodes.length===1);
 const qa=qaNodes[0],command=run.commands.find(value=>value.key===qa.key),qaAttempt=command?.attempts.at(-1);need(command?.status==='succeeded'&&qaAttempt?.status==='succeeded'&&qaAttempt.closureConfirmed===true);
 const resolved=lifecycle.resolve(run,qa,qaAttempt,{status:qaAttempt.status,closureConfirmed:qaAttempt.closureConfirmed,result:readResult(qaAttempt)},readResult);
 return {kind:'aglit-cli-origin-acceptance-v1',promotion:{...request},report:resolved.report};
}
function validateProjection(value,expected){
 need(value&&Object.keys(value).sort().join(',')==='kind,promotion,report'&&value.kind==='aglit-cli-origin-acceptance-v1');selector(value.promotion);
 for(const key of schema.$defs.request.required)need(value.promotion[key]===expected[key]);
 lifecycle.validate(value.report,schema.$defs.report);need(value.report.runId===expected.runId&&value.report.candidate.sourceCommit===expected.sourceCommit);
 lifecycle.admitReport(value.report,{candidate:value.report.candidate,runId:value.report.runId,attemptId:value.report.attemptId,deviceId:value.report.deviceId,executionId:value.report.executionId});
 return value;
}
function validateCandidate(value,expected){
 lifecycle.validate(value,schema.$defs.candidate);for(const key of schema.$defs.request.required)need(value.workflow[key]===expected[key]);need(value.candidate.sourceCommit===expected.sourceCommit);return value;
}
function validateFeatureCandidate(value,expected){
 const rule=require('./pipeline-agent-origin-candidate.schema.json');
 need(value&&Object.keys(value).sort().join(',')===rule.required.slice().sort().join(',')&&value.kind===rule.properties.kind.const);
 selector(value.workflow);selector(expected);
 for(const key of schema.$defs.request.required)need(value.workflow[key]===expected[key]);
 require('./pipeline-agent-acceptance.cjs').validateCandidate(value.candidate);need(value.candidate.sourceCommit===expected.sourceCommit);
 return value;
}
module.exports={selector,project,validateProjection,validateCandidate,validateFeatureCandidate};
