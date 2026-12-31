'use strict';
const schema=require('./pipeline-cli-origin-acceptance.schema.json');
const lifecycle=require('../../../scripts/deploy/cli-device-acceptance-report.cjs');
const need=value=>{if(!value)throw Error('Current original CLI promotion acceptance denied');};
const same=(a,b)=>a&&b&&Object.keys(a).sort().join(',')===Object.keys(b).sort().join(',')&&Object.keys(a).every(key=>a[key]===b[key]);
function selector(value){lifecycle.validate(value,schema.$defs.request);return value;}
function isPublicationCommand(packagePath, command) {
 if (packagePath === 'packages/desktop-app' && command==='deploy') return true;
 return ['packages/desktop-app','packages/cli'].includes(packagePath) &&
   ['deploy:staging','deploy:staging-check','deploy:staging-verify'].includes(command);
}
// The local SDK publication read identifies its owner by run and commit.
function needsNativeCliAcceptance(row) {
 return row.kind === 'command' && (
   (row.packagePath === 'packages/cli' && ['deploy', 'deploy:verify-production'].includes(row.command)) ||
   isPublicationCommand(row.packagePath, row.command));
}
function isPairedDesktopRun(run) {
 if (run?.packagePath !== 'packages/cli') return false;
 if (Object.values(run.config?.sources || {}).includes('packages/desktop-app')) return true;
 // Current definitions record working directories on the compiled command graph.
 // Each platform is its own pipeline, so one platform's Desktop build pairs its CLI.
 // A Production redeploy run holds only the production build and its deploy; it is paired too.
 return Array.isArray(run.nodes) && ['mac', 'windows'].some(branch => run.nodes.some(node =>
   node.branch === branch && ['build', 'build:production'].includes(node.command) && node.packageSource === 'packages/desktop-app'));
}
function project({run,pipeline,repository,node,attempt,request,verified,binding,readResult}){
 selector(request);
 const packagePath=node?.packageSource??run?.packagePath;
 const pairedDesktop=isPairedDesktopRun(run);
 const publication=isPublicationCommand(packagePath,node?.command);
 const desktopPromotion=publication&&node.command==='deploy';
 const feature=!!(node?.agent&&node.acceptance&&node.acceptance.target!=='cli');
 need(run&&!run.imported&&run.status==='running'&&run.id===request.runId&&run.pipelineId===request.pipelineId&&run.sourceCommit===request.sourceCommit&&run.configRevision===request.configRevision&&(feature||publication||packagePath==='packages/cli'));
 need((Array.isArray(pipeline?.openRunIds)?pipeline.openRunIds:pipeline?.activeRunId?[pipeline.activeRunId]:[]).includes(run.id)&&!pipeline.configurationError&&pipeline.status!=='configuration-error'&&!repository?.admissionHold );
 const enabled=(pipeline.gates[node?.key]??node?.enabledByDefault)!==false;
 if(desktopPromotion){
  need(pairedDesktop && node.manualApproval===true && node.needs?.length>0);
  need(enabled||require('./pipeline-promotion.cjs').isRunPromoted(run,node.key));
 }else need(enabled);
 const currentCommand=run.commands.find(value=>value.key===node?.key);need(currentCommand?.status==='running'&&currentCommand.attempts.at(-1)?.id===attempt?.id);
 need(node?.key===request.nodeKey&&(feature||publication||['deploy','deploy:verify-production'].includes(node.command)||node.agent&&node.acceptance?.target==='cli')&&attempt?.id===request.sourceAttemptId&&attempt.kind==='remote'&&attempt.status==='running');
 need(binding&&(feature?(binding.nodeKey===undefined||binding.nodeKey===node.key):binding.nodeKey===node.key)&&binding.authorizationId===request.authorizationId&&binding.sourcePipelineId===run.pipelineId&&binding.sourceDeviceId===verified?.targetDeviceId&&binding.targetDeviceId===verified.sourceDeviceId&&binding.sourceKeyFingerprint===verified.localKeyFingerprint&&binding.actorEmail===verified.actorEmail);
 if(binding.scopeKind==='owner-account')need(verified.scopeKind==='owner-account'&&binding.ownerId===verified.ownerId&&binding.targetKeyFingerprint===verified.sourceKeyFingerprint&&!binding.workspaceId);
 else throw Error('Owner-account Pipeline setup required');
 // The original admission reply may still be in flight. This returns no evidence or authority.
 if(!attempt.execution)return {kind:'aglit-cli-origin-acceptance-v1',pending:true};
 const ref=attempt.execution;for(const key of schema.$defs.request.required)need((key==='receiptId'?ref.receiptId:ref[key])===request[key]);
 need(same(ref.binding,binding));
 if(publication){
  need(ref.kind==='command'&&ref.command===node.command&&repository?.branch==='master'&&require('./device-pipeline-repository.cjs').repositoryIdentity(repository.repositoryUrl)==='github.com/aglit-ai/monorepo');
  const seen=new Set(),prerequisites=[];
  function visit(key){need(!seen.has(key)&&seen.size<128);seen.add(key);const previous=run.commands.find(value=>value.key===key),item=run.nodes.find(value=>value.key===key),closed=previous?.attempts?.at(-1);need(item&&previous.status==='succeeded'&&closed?.status==='succeeded'&&closed.closureConfirmed===true&&previous.attempts.every(value=>value.closureConfirmed===true));prerequisites.push({nodeKey:key,attemptId:closed.id});for(const parent of item.needs)if(!seen.has(parent))visit(parent);}
  for(const key of node.needs)if(!seen.has(key))visit(key);prerequisites.sort((a,b)=>a.nodeKey.localeCompare(b.nodeKey));
  return {kind:'aglit-pipeline-origin-publication-v1',workflow:{...request},packagePath,...(pairedDesktop?{pairedDesktop:true}:{}),...(run.deployment?.origin==='hotfix'?{hotfix:true}:{}),branch:'master',graphBranch:node.branch||'',platform:ref.platform,command:node.command,scriptSha256:require('node:crypto').createHash('sha256').update(run.scriptDefinitions[node.packageSource?node.packageSource+'/'+node.command:node.command]).digest('hex'),prerequisites};
 }
 if(feature){need(ref.kind==='agent'&&pipeline.gates[(node.branch?node.branch+'/':'')+node.stageId]!==false);return {kind:'aglit-agent-origin-candidate-v1',workflow:{...request},candidate:require('./pipeline-agent-acceptance.cjs').candidateForWorkflow(run,node,readResult)};}
 if(node.agent){const target=require('./pipeline-cli-target.cjs');target.assertBinding(binding);need(ref.kind==='agent'&&node.acceptance?.target==='cli'&&['darwin','win32'].includes(ref.platform)&&ref.platform===(node.platform||'win32'));return {kind:'aglit-cli-origin-candidate-v1',workflow:{...request},candidate:lifecycle.candidateForNode(run,node,readResult)};}
 need(ref.kind==='command'&&['deploy','deploy:verify-production'].includes(ref.command)&&ref.command===node.command);
 const qaNodes=lifecycle.acceptanceNodes(run,node);need(qaNodes.length>=1&&qaNodes.length<=2);
 const reports=qaNodes.map(qa=>{const command=run.commands.find(value=>value.key===qa.key),qaAttempt=command?.attempts.at(-1);need(command?.status==='succeeded'&&qaAttempt?.status==='succeeded'&&qaAttempt.closureConfirmed===true);return lifecycle.resolve(run,qa,qaAttempt,{status:qaAttempt.status,closureConfirmed:qaAttempt.closureConfirmed,result:readResult(qaAttempt)},readResult).report;});
 const candidate=lifecycle.acceptedCandidate(reports);
 return candidate.tag==='staging'?{kind:'aglit-cli-origin-acceptance-v2',promotion:{...request},reports}:{kind:'aglit-cli-origin-acceptance-v1',promotion:{...request},report:reports[0]};
}
// Plain command steps (Build, Publish CLI) have no acceptance projection above.
// For them the runner reads only where the run came from: a hotfix runs first
// in the runner's queue and builds only the production identity (G1/G2, Allen
// 2026-12-17). The same bindings and attempt checks as above apply.
function servesRunOrigin(run,node){
 const packagePath=node?.packageSource??run?.packagePath;
 return Boolean(node)&&!node.agent&&!isPublicationCommand(packagePath,node.command)&&
  !(packagePath==='packages/cli'&&['deploy','deploy:verify-production'].includes(node.command));
}
function projectRunOrigin({run,pipeline,repository,node,attempt,request,verified,binding}){
 selector(request);
 need(run&&!run.imported&&run.status==='running'&&run.id===request.runId&&run.pipelineId===request.pipelineId&&run.sourceCommit===request.sourceCommit&&run.configRevision===request.configRevision&&servesRunOrigin(run,node));
 need((Array.isArray(pipeline?.openRunIds)?pipeline.openRunIds:pipeline?.activeRunId?[pipeline.activeRunId]:[]).includes(run.id)&&!pipeline.configurationError&&pipeline.status!=='configuration-error'&&!repository?.admissionHold);
 const currentCommand=run.commands.find(value=>value.key===node.key);need(currentCommand?.status==='running'&&currentCommand.attempts.at(-1)?.id===attempt?.id);
 need(node.key===request.nodeKey&&attempt?.id===request.sourceAttemptId&&attempt.kind==='remote'&&attempt.status==='running');
 need(binding&&(binding.nodeKey===undefined||binding.nodeKey===node.key)&&binding.authorizationId===request.authorizationId&&binding.sourcePipelineId===run.pipelineId&&binding.sourceDeviceId===verified?.targetDeviceId&&binding.targetDeviceId===verified.sourceDeviceId&&binding.sourceKeyFingerprint===verified.localKeyFingerprint&&binding.actorEmail===verified.actorEmail);
 need(binding.scopeKind==='owner-account'&&verified.scopeKind==='owner-account'&&binding.ownerId===verified.ownerId&&binding.targetKeyFingerprint===verified.sourceKeyFingerprint&&!binding.workspaceId);
 if(!attempt.execution)return {kind:'aglit-cli-origin-acceptance-v1',pending:true};
 const ref=attempt.execution;for(const key of schema.$defs.request.required)need((key==='receiptId'?ref.receiptId:ref[key])===request[key]);
 need(same(ref.binding,binding)&&ref.kind==='command');
 return {kind:'aglit-pipeline-run-origin-v1',workflow:{...request},hotfix:run.deployment?.origin==='hotfix'};
}
function validateRunOrigin(value,expected){
 need(value&&value.kind==='aglit-pipeline-run-origin-v1'&&Object.keys(value).sort().join(',')==='hotfix,kind,workflow'&&typeof value.hotfix==='boolean');
 selector(value.workflow);for(const key of schema.$defs.request.required)need(value.workflow[key]===expected[key]);
 return value;
}
function validatePublication(value,expected){
 lifecycle.validate(value,schema.$defs.publication);for(const key of schema.$defs.request.required)need(value.workflow[key]===expected[key]);return value;
}
function validateProjection(value,expected){
 need(value&&['aglit-cli-origin-acceptance-v1','aglit-cli-origin-acceptance-v2'].includes(value.kind));const staged=value.kind==='aglit-cli-origin-acceptance-v2';need(Object.keys(value).sort().join(',')===(staged?'kind,promotion,reports':'kind,promotion,report'));selector(value.promotion);
 for(const key of schema.$defs.request.required)need(value.promotion[key]===expected[key]);
 const reports=staged?value.reports:[value.report];for(const report of reports){lifecycle.validate(report,schema.$defs.report);need(report.runId===expected.runId&&report.candidate.sourceCommit===expected.sourceCommit);lifecycle.admitReport(report,{candidate:report.candidate,platform:report.platform,runId:report.runId,attemptId:report.attemptId,deviceId:report.deviceId,executionId:report.executionId});}const candidate=lifecycle.acceptedCandidate(reports);need(staged===(candidate.tag==='staging'));return value;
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
module.exports={selector,project,projectRunOrigin,servesRunOrigin,validateRunOrigin,isPublicationCommand,needsNativeCliAcceptance,isPairedDesktopRun,validatePublication,validateProjection,validateCandidate,validateFeatureCandidate};
