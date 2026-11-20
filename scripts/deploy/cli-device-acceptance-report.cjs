'use strict';
// Pure report/candidate validation shared by installed device controllers and release tooling.
const schema=require('../../packages/pipeline-app/src/pipeline-cli-acceptance.schema.json');
const denied='Original-device CLI acceptance required';
const need=value=>{if(!value)throw Error(denied);};
function validate(value,rule){
 if(rule.oneOf){let matches=0;for(const branch of rule.oneOf){try{validate(value,branch);matches++;}catch{}}need(matches===1);return;}
 if(rule.const!==undefined)need(value===rule.const);
 if(rule.enum)need(rule.enum.includes(value));
 if(rule.type==='object'){
  need(value && typeof value==='object' && !Array.isArray(value));
  need(rule.required.every(key=>Object.hasOwn(value,key)));
  for(const key of Object.keys(value)){
   need(Object.hasOwn(rule.properties,key));
   validate(value[key],rule.properties[key]);
  }
 }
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
  const pins = [...Object.values(candidate.runtimePins), ...Object.values(candidate.runtimeEnvironmentPins.staging)];
  const suffix = '.staging.' + candidate.sourceCommit.slice(0, 12);
  if (pins.some(pin => /\.staging\.[a-f0-9]{12}$/.test(pin))) {
   need(pins.every(pin => pin.endsWith(suffix)));
  } else {
   need(new Set(pins.map(pin => pin.split('-runtime.')[0])).size === 1);
  }
 }
 return candidate;
}
function candidateForNode(run,node,readResult){
 const preceding=ancestors(run,node).filter(value=>(value.packageSource||run.packagePath)==='packages/cli');let predecessors=preceding.filter(value=>value.command==='deploy:staging-verify');
 if(!predecessors.length)predecessors=preceding.filter(value=>value.command==='deploy:staging');
 if(!predecessors.length)predecessors=preceding.filter(value=>value.command==='deploy:candidate');
 // A joined CLI QA workflow uses the paired verification in its own scope.
 const sameBranch=predecessors.filter(value=>value.branch===node.branch);
 if(sameBranch.length)predecessors=sameBranch;
 need(predecessors.length===1);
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
 need(run&&!run.imported&&(node?.packageSource||run.packagePath)==='packages/cli'&&node?.acceptance?.target==='cli');
 need(attempt?.kind==='remote'&&receipt?.status==='succeeded'&&receipt.closureConfirmed===true);
 const ref=attempt.execution;need(ref&&ref.kind==='agent'&&/^[a-f0-9]{64}$/.test(run.configRevision||'')&&ref.authorizationId===ref.binding?.authorizationId&&ref.runId===run.id&&ref.pipelineId===run.pipelineId&&ref.nodeKey===node.key&&ref.sourceCommit===run.sourceCommit&&ref.configRevision===run.configRevision&&ref.sourceAttemptId===attempt.id&&ref.receiptId&&ref.binding?.targetDeviceId&&ref.binding.nodeKey===node.key&&['darwin','win32'].includes(ref.platform)&&ref.platform===(node.platform||'win32'));
 const target=require('../../packages/pipeline-app/src/pipeline-cli-target.cjs');target.assertBinding(ref.binding);
 const candidate=candidateForNode(run,node,readResult);need(candidate.tag==='staging'||ref.platform==='win32');
 const context={candidate,...(candidate.tag==='staging'?{platform:ref.platform}:{}),runId:run.id,attemptId:attempt.id,deviceId:ref.binding.targetDeviceId,executionId:ref.receiptId};
 return {context,report:admitReport(message(receipt.result),context)};
}
module.exports={schema,denied,need,same,validate,canonical,message,admitReport,ancestors,validateCandidate,candidateForNode,acceptanceNodes,acceptedCandidate,matches,resolve};
