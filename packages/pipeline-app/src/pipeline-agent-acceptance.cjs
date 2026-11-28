'use strict';
const schema=require('./pipeline-agent-acceptance.schema.json');
const closed=(value,rule)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===rule.required.slice().sort().join(',');
const text=(value,max)=>typeof value==='string'&&value.trim().length>0&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value);
const candidateSchema=require('./pipeline-agent-candidate.schema.json');
const same=(left,right)=>JSON.stringify(Object.entries(left).sort())===JSON.stringify(Object.entries(right).sort());
function validateCandidate(value){
 if(!closed(value,candidateSchema))throw Error('Closed native candidate result required');
 for(const [key,rule]of Object.entries(candidateSchema.properties)){
  const item=value[key];
  if(rule.const!==undefined&&item!==rule.const||rule.enum&&!rule.enum.includes(item)||rule.type==='string'&&(!text(item,rule.maxLength||128)||rule.pattern&&!new RegExp(rule.pattern).test(item)))throw Error('Invalid native candidate result');
 }
 return value;
}
function candidateForWorkflow(run,node,readResult){
 if(!run||run.imported||!node?.acceptance||node.acceptance.target==='cli')throw Error('Original candidate run required');
 const manifests=require('./pipeline-qa-workflow.schema.json').properties.id.enum;
 if(manifests.includes(node.acceptance.feature))require('./pipeline-qa-workflow.cjs').readQaWorkflow(run.buildDirectory,node.acceptance.feature,{mac:'mac',windows:'windows',ios:'ios',android:'android'}[node.acceptance.target]);
 const key=(node.branch?node.branch+'/':'')+node.acceptance.candidate;
 const previousNode=run.nodes.find(value=>value.key===key);
 const ancestors=new Set(),visit=current=>{for(const dependency of current.needs||[]){if(ancestors.has(dependency))continue;ancestors.add(dependency);const parent=run.nodes.find(value=>value.key===dependency);if(parent)visit(parent);}};visit(node);
 if(!previousNode?.command||previousNode.branch!==node.branch||!ancestors.has(key))throw Error('Native candidate predecessor required');
 const command=run.commands.find(value=>value.key===key),attempt=command?.attempts.at(-1);
 if(command?.status!=='succeeded'||attempt?.status!=='succeeded'||attempt.closureConfirmed!==true||attempt.exitCode!==0||!['command','remote'].includes(attempt.kind))throw Error('Closed successful native candidate required');
 if(attempt.kind==='remote'){
  const ref=attempt.execution;
  if(!ref||ref.kind!=='command'||ref.command!==previousNode.command||ref.runId!==run.id||ref.pipelineId!==run.pipelineId||ref.nodeKey!==key||ref.sourceCommit!==run.sourceCommit||ref.configRevision!==run.configRevision||ref.sourceAttemptId!==attempt.id)throw Error('Original native candidate admission required');
 }
 const result=readResult(attempt);
 if(!result||result.truncated||typeof result.message!=='string'||result.message.length>32768)throw Error('Native candidate result unavailable');
 const value=JSON.parse(result.message);
 const candidate=validateCandidate(value.kind==='aglit-windows-store-submission-preparation-v1'?value.candidate:value);
 if(value.kind==='aglit-windows-store-submission-preparation-v1'&&(value.prepared!==true||value.source!==candidate.sourceCommit||value.version!==candidate.version||value.uploadSha256!==candidate.artifactSha256))throw Error('Original Windows preparation differs');
 const target=node.acceptance.target,platform={mac:'mac',windows:'win',ios:'ios',android:'android'}[target];
 const movedStore=run.packagePath==='packages/cli'&&previousNode.packageSource==='packages/desktop-app'&&(
  platform==='mac'&&node.branch==='mac-store'&&previousNode.command==='store:mac:upload'||
  platform==='win'&&node.branch==='windows-store'&&previousNode.command==='store:windows:prepare');
 const candidatePackage=movedStore?'packages/host-app':run.packagePath;
 if(candidate.sourceCommit!==run.sourceCommit||candidate.packagePath!==candidatePackage||candidate.platform!==platform)throw Error('Candidate source/package/platform differs');
 const channel=candidatePackage==='packages/desktop-app'?'canary':candidatePackage==='packages/host-app'?(platform==='mac'?'mac-app-store':'windows-store'):(platform==='ios'?'testflight':'internal');
 if(candidate.channel!==channel)throw Error('Candidate release channel differs');
 return candidate;
}
// Task success proves execution closure. This separately admits the canary outcome.
function admitAgentAcceptance(policy,receipt,sourceCommit,context){
 if(receipt?.closureConfirmed!==true)return receipt;
 const original=receipt;let reported=false;
 try {
  if(receipt?.result && !receipt.result.truncated) {
   let value;try{value=JSON.parse(receipt.result.message);}catch{return admitReportedAcceptance(policy,receipt,sourceCommit,context);}
   if(value?.kind==='aglit-workflow-result-v1') {
    if(value.sourceCommit!==sourceCommit||!['succeeded','failed','blocked'].includes(value.status)||
       typeof value.response!=='string'||!Array.isArray(value.proof))throw Error();
    if(value.status!=='succeeded')return {...receipt,status:'failed',error:'Agent workflow '+value.status};
    reported=true;receipt={...receipt,result:{message:value.response,truncated:false}};
   }
  }
 } catch {return {...receipt,status:'failed',error:'Invalid workflow result or original source binding'};}
 const admitted=admitReportedAcceptance(policy,receipt,sourceCommit,context);
 return reported?
  {...admitted,result:original.result}:admitted;
}
function admitReportedAcceptance(policy,receipt,sourceCommit,context){
 if(policy?.target==='cli'){
  if(receipt?.status!=='succeeded'||receipt.closureConfirmed!==true)return receipt;
  try{if(receipt.result?.truncated||typeof receipt.result?.message!=='string'||receipt.result.message.length>32768)throw Error();require('../../../scripts/deploy/cli-device-acceptance-report.cjs').admitReport(JSON.parse(receipt.result.message),context);return receipt;}catch{const {exitCode,executionStarted,...blocked}=receipt;return {...blocked,status:'failed',error:'Selected-device CLI lifecycle proof is missing or differs from this candidate'};}
 }
 if(!policy||receipt?.status!=='succeeded'||receipt.closureConfirmed!==true)return receipt;
 let reason='Canary acceptance report is missing, invalid, or differs from this frozen run';
 try{
  if(!receipt.result||receipt.result.truncated||typeof receipt.result.message!=='string'||receipt.result.message.length>32768)throw Error();
  const report=JSON.parse(receipt.result.message),properties=schema.properties,rule=properties.cases.items;
  validateCandidate(context?.candidate);validateCandidate(report.candidate);
  if(!closed(report,schema)||report.kind!==properties.kind.const||report.sourceCommit!==sourceCommit||report.target!==policy.target||!properties.target.enum.includes(report.target)||!same(report.candidate,context.candidate)||
    report.expectedVersion!==context.candidate.version||!text(report.installedVersion,128)||!text(report.installedBuild,128)||!Array.isArray(report.cases)||report.cases.length!==properties.cases.minItems)throw Error();
  const seen=new Set();
  for(const item of report.cases){
   if(!closed(item,rule)||item.id!==policy.feature||!rule.properties.id.enum.includes(item.id)||seen.has(item.id)||!rule.properties.status.enum.includes(item.status)||!Array.isArray(item.evidence)||item.evidence.length>8||item.evidence.some(value=>!text(value,2048)))throw Error();
   seen.add(item.id);
  }
  if(report.installedVersion!==context.candidate.version||report.installedBuild!==context.candidate.build)reason='Canary installed version/build differs from the native predecessor candidate';
  else{
   const failures=report.cases.filter(item=>item.status!=='passed'||item.evidence.length===0);
   if(!failures.length)return receipt;
   reason='Canary acceptance did not pass: '+failures.map(item=>item.id+' ('+(item.status==='passed'?'missing evidence':item.status)+')').join(', ');
  }
 }catch{/* Invalid or partial output cannot promote a candidate. */}
 return {...receipt,status:'failed',error:reason,log:(receipt.log?String(receipt.log)+'\n':'')+reason};
}
module.exports={admitAgentAcceptance,candidateForWorkflow,validateCandidate};
