import { strictObject, idPattern } from './pipeline-contract';
import type { Acceptance, FeatureRecord, FeatureObservation } from './pipeline-feature-acceptance';
type Name='recent-chats'|'aide-hello'|'aide-work'|'proxy';
type Gate=Acceptance['gates'][Name];
const sha=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=(v:unknown):v is string=>typeof v==='string'&&idPattern.test(v);
const time=(v:unknown)=>typeof v==='string'?Date.parse(v):NaN;
const closed=(v:unknown,keys:string[]):Record<string,unknown>=>{strictObject(v,keys);if(Object.keys(v).length!==keys.length)throw Error('Closed original product proof required');return v;};
export function featureWorkGoal(deploymentId:string,deviceId:string,sourceCommit:string):string {
 return 'Create a UTF-8 text artifact containing exactly AGLIT_PIPELINE_WORK_'+deploymentId+'_'+deviceId+'_'+sourceCommit+'. Have a separate subsequent reviewer inspect the actual artifact bytes and independently verify this exact criterion before accepting the work. Use this existing Pipeline QA task; preserve approvals and stop if blocked.';
}
export function featureProductGate(name:Name,r:FeatureRecord|undefined,current:Acceptance,o:FeatureObservation,workGoalSha256:string|null):Gate {
 const base:Gate={state:'blocked',reason:'record-missing',checkedAt:o.checkedAt,executionIds:[current.steps[name==='proxy'?'proxy-response':name].executionId],output:'',exitCode:null};
 if(!r||r.state==='absent')return {...base,reason:name==='proxy'&&o.blockedSteps?.includes('proxy-response')?'configured-proxy-required':base.reason};
 if(r.approvalPending)return {...base,state:'pending',reason:'approval-required'};
 if(r.state==='pending')return {...base,state:'pending',reason:'execution-pending'};
 if(r.state!=='completed'||!r.resultSuccess)return {...base,state:'failed',reason:'evidence-mismatch'};
 let valid=false;
 try{
  let p=JSON.parse(r.output) as unknown;
  if(r.toolName==='aglit_chat_http'){
   if(name==='proxy')throw Error('Product chat proof cannot replace model proxy proof');
   const receipt=closed(p,['kind','generationPid','requestId','method','path','requestSha256','responseSha256','receivedAt','proof']);
   const listPath='/chats?'+new URLSearchParams({employeeId:o.employeeId!,deviceId:current.deviceId,limit:'20',includeHidden:'false'});
   const expectedPath=name==='recent-chats'?listPath:'/chats/'+encodeURIComponent(o.sessionId!)+'/pending-message';
   if(receipt.kind!=='aglit-feature-chat-http-proof-v1'||!Number.isSafeInteger(receipt.generationPid)||Number(receipt.generationPid)<1||receipt.requestId!==current.steps[name].executionId||receipt.method!==(name==='recent-chats'?'GET':'POST')||receipt.path!==expectedPath||!sha(receipt.requestSha256)||!sha(receipt.responseSha256)||!Number.isSafeInteger(receipt.receivedAt)||Number(receipt.receivedAt)<current.steps[name].attemptedAt||Number(receipt.receivedAt)>o.checkedAt+5000)throw Error('Original authenticated product request proof required');
   p=receipt.proof;
  }
  if(name==='recent-chats'){
   const v=closed(p,['kind','employeeId','sessionId','found','summaryCount']);
   valid=v.kind==='aglit-recent-chat-proof-v1'&&v.employeeId===o.employeeId&&v.sessionId===o.sessionId&&v.found===true&&Number.isSafeInteger(v.summaryCount)&&Number(v.summaryCount)>0&&Number(v.summaryCount)<=20;
  }else if(name==='aide-hello'){
   const v=closed(p,['kind','employeeId','sessionId','provider','finalMessageSource','replySha256','replyLength','finalized']);
   valid=v.kind==='aglit-hello-proof-v1'&&v.employeeId===o.employeeId&&v.sessionId===o.sessionId&&typeof v.provider==='string'&&v.provider.length>0&&v.provider.length<=100&&['respond_to_user','assistant_message'].includes(String(v.finalMessageSource))&&sha(v.replySha256)&&Number.isSafeInteger(v.replyLength)&&Number(v.replyLength)>0&&v.finalized===true;
  }else if(name==='proxy'){
   const v=closed(p,['kind','generationPid','model','signerPid','signerSourceSha256','targetBaseUrl','deviceId','requestSha256','responseSha256','responseId','replySha256','marker','preflightStatus','preflightReady','responseStatus','completedAt']);
   valid=v.kind==='aglit-feature-proxy-proof-v1'&&Number.isSafeInteger(v.generationPid)&&Number(v.generationPid)>0&&typeof v.model==='string'&&/^[-A-Za-z0-9._:/]{1,128}$/.test(v.model)&&Number.isSafeInteger(v.signerPid)&&Number(v.signerPid)>0&&sha(v.signerSourceSha256)&&v.targetBaseUrl==='https://console.aglit.ai'&&v.deviceId===current.deviceId&&sha(v.requestSha256)&&sha(v.responseSha256)&&typeof v.responseId==='string'&&v.responseId.length>0&&v.responseId.length<=256&&sha(v.replySha256)&&v.marker==='AGLIT_PIPELINE_PROXY_'+current.deploymentId+'_'+current.deviceId&&v.preflightStatus===204&&v.preflightReady===true&&v.responseStatus===200&&Number.isSafeInteger(v.completedAt)&&Number(v.completedAt)>=current.steps['proxy-response'].attemptedAt&&Number(v.completedAt)<=o.checkedAt+5000;
  }else{
   const p0=closed(p,['kind','generationPid','requestedGoalSha256','evidence']),e=closed(p0.evidence,['kind','state','reason','observedAt','root','goalSha256','definitionSha256','requests','acceptance','review']);
   const root=closed(e.root,['taskId','runId','sessionId','employeeId','deviceId']),a=closed(e.acceptance,['eventSequence','idempotencyKey','createdAt','ownerId']),review=closed(e.review,['recordId','producer','reviewer','criteria','proofs']);
   const attemptedAt=current.steps[name].attemptedAt,observedAt=time(e.observedAt);
   const occurrence=(raw:unknown)=>{const v=closed(raw,['taskId','runId','sessionId','startedAt','finishedAt']);if(!id(v.taskId)||!id(v.runId)||!id(v.sessionId)||!Number.isFinite(time(v.startedAt))||!Number.isFinite(time(v.finishedAt))||time(v.startedAt)<attemptedAt||time(v.finishedAt)<time(v.startedAt)||time(v.finishedAt)>o.checkedAt+5000)throw Error('Original terminal work occurrence required');return v;};
   const producer=occurrence(review.producer),reviewer=occurrence(review.reviewer);
   if(!Array.isArray(e.requests)||e.requests.length>100||!Array.isArray(review.criteria)||review.criteria.length<1||review.criteria.length>20||!Array.isArray(review.proofs)||review.proofs.length<1||review.proofs.length>20)throw Error('Bounded independently reviewed work required');
   const matching=e.requests.filter(raw=>{const v=closed(raw,['messageId','messageSha256','acceptedAt']);return v.messageId===current.steps[name].executionId&&v.messageSha256===workGoalSha256&&time(v.acceptedAt)>=attemptedAt&&time(v.acceptedAt)<=o.checkedAt+5000;});
   for(const raw of review.criteria){const v=closed(raw,['id','descriptionSha256','proofSha256']);if(!id(v.id)||!sha(v.descriptionSha256)||!sha(v.proofSha256))throw Error('Original criterion proof required');}
   for(const raw of review.proofs){const v=closed(raw,['producerExecutionId','reviewerExecutionId','artifactSha256']);if(!id(v.producerExecutionId)||!id(v.reviewerExecutionId)||v.producerExecutionId===v.reviewerExecutionId||!sha(v.artifactSha256))throw Error('Independent native artifact inspection required');}
   valid=p0.kind==='aglit-pipeline-aide-proof-v1'&&Number.isSafeInteger(p0.generationPid)&&Number(p0.generationPid)>0&&sha(workGoalSha256)&&p0.requestedGoalSha256===workGoalSha256&&e.kind==='aglit-aide-run-evidence-v1'&&e.state==='verified'&&e.reason==='none'&&Number.isFinite(observedAt)&&observedAt>=attemptedAt&&Math.abs(o.checkedAt-observedAt)<=120000&&root.taskId===o.taskId&&root.sessionId===o.sessionId&&root.employeeId===o.employeeId&&root.deviceId===current.deviceId&&id(root.runId)&&sha(e.goalSha256)&&sha(e.definitionSha256)&&Number.isSafeInteger(a.eventSequence)&&Number(a.eventSequence)>0&&a.idempotencyKey===root.runId+':aide-accepted'&&a.ownerId===current.generationId+':'+p0.generationPid&&Number.isSafeInteger(a.createdAt)&&Number(a.createdAt)>=attemptedAt&&Number(a.createdAt)<=o.checkedAt+5000&&matching.length===1&&id(review.recordId)&&producer.taskId!==reviewer.taskId&&producer.runId!==reviewer.runId&&producer.sessionId!==reviewer.sessionId&&time(reviewer.startedAt)>=time(producer.finishedAt);
  }
 }catch{valid=false;}
 return {...base,state:valid?'verified':'failed',reason:valid?'none':'evidence-mismatch',output:valid?(name==='aide-work'?'Exact generation accepted the original work after independent artifact review':name==='aide-hello'?'Actual finalized model reply recorded in the original QA chat':name==='proxy'?'Installed device signer completed authenticated public preflight and actual inference':'Original QA chat found in the bounded native recent-chat list'):''};
}
