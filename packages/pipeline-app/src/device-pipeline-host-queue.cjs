'use strict';
// Protected internal host delegation. The exchange never creates a host binding;
// a reviewed physical handoff certificate must already exist in this private store.
const {pipelineHostCommandDigest}=require('@aglit-ai/host-setup-shared/pipeline-command');
const copy=value=>JSON.parse(JSON.stringify(value));
const fields=['deviceId','hostBinding','vmId','runtimeSid','publicKeyFingerprint','enrollmentSha256'];
const same=(a,b)=>!!a&&!!b&&fields.every(key=>a[key]===b[key]);
function createHostPipelineQueue(deps,options){
 const protocol=()=>{const p=options.hostProtocol;if(!p||['parseInput','parseOwner','parseObservation'].some(key=>typeof p[key]!=='function'))throw Error('Canonical host exchange parser unavailable');return p;};
 function certificate(){const value=deps.getCertificate();if(!value)return null;protocol().parseOwner(value.owner);if(!/^[a-f0-9]{64}$/.test(value.certificateSha256||''))throw Error('Physical host certificate is invalid');return value;}
 function getCommittedPhysicalHostOwner(){const value=certificate();return value?copy(value.owner):null;}
 async function commitPhysicalHostOwnerCertificate(input){
  if(!options.physicalHostCertificateVerifier)throw Error('Protected original physical-host handoff verifier unavailable');
  const owner=protocol().parseOwner(input?.owner),proof=await options.physicalHostCertificateVerifier(copy(input));
  if(!proof||proof.verified!==true||!same(proof.owner,owner)||!/^[a-f0-9]{64}$/.test(proof.certificateSha256||''))throw Error('Physical host handoff was not positively verified');
  const existing=certificate();if(existing){if(!same(existing.owner,owner)||existing.certificateSha256!==proof.certificateSha256)throw Error('Physical host certificate already committed to another handoff');return copy(existing);}
  const result={version:1,owner:copy(owner),certificateSha256:proof.certificateSha256,committedAt:new Date().toISOString()};deps.setCertificate(result);return copy(result);
 }
 function command(row){const grant=deps.authorization(row.authorizationId,true),value={receiptId:row.id,authorization:copy(grant),admission:copy(row.request)};delete value.authorization.revokedAt;return {...value,admissionSha256:pipelineHostCommandDigest(value)};}
 function enqueue(row,owner){const cert=certificate();if(!cert||!same(cert.owner,owner)||row.kind!=='command'||row.targetDeviceId!==owner.deviceId)throw Error('Committed original physical command owner required');
  const value=command(row);row.hostExecution={owner:copy(owner),certificateSha256:cert.certificateSha256,admissionSha256:value.admissionSha256};row.status='waiting';row.executionStarted=false;row.closureConfirmed=false;row.reason='Waiting for original physical host command custody';deps.saveRow(row);return value;}
 function bound(input,verified){const cert=certificate();if(!cert||!same(cert.owner,verified)||!same(cert.owner,input.owner))throw Error('Physical host owner certificate differs');return cert;}
 async function exchangeHostPipeline(raw,verified,revalidate){
  const input=protocol().parseInput(raw);bound(input,verified);if(typeof revalidate!=='function'||await revalidate()!==true)throw Error('Current protected host connection unavailable');bound(input,verified);
  const base={version:1,action:input.action,leaseId:input.leaseId};
  if(input.action==='poll'){
   for(const id of deps.active()){
    const row=deps.readRow(id),h=row.hostExecution;
    if(!h||!same(h.owner,verified)||row.closureConfirmed===true||h.leaseId&&h.leaseId!==input.leaseId)continue;
    const grant=deps.authorization(row.authorizationId,true);
    // Accepted native work must remain observable after revocation. A new
    // occurrence can only be claimed while its original grant is current.
    if(!h.leaseId&&grant.revokedAt)continue;
    return {...base,command:command(row)};
   }
   return {...base,command:null};
  }
  const row=deps.readRow(input.receiptId),h=row.hostExecution;
  if(!h||!same(h.owner,verified)||h.certificateSha256!==certificate().certificateSha256||h.admissionSha256!==input.admissionSha256)throw Error('Immutable physical command binding differs');
  const result={...base,receiptId:row.id,admissionSha256:h.admissionSha256};
  if(input.action==='claim'){
   if(deps.isDraining())return {...result,accepted:false};
   if(row.closureConfirmed===true||h.leaseId&&h.leaseId!==input.leaseId)return {...result,accepted:false};
   deps.authorization(row.authorizationId); // fresh durable revocation check after async peer validation
   bound(input,verified);h.leaseId=input.leaseId;h.claimedAt||=new Date().toISOString();row.reason='Original physical host retained immutable command custody';deps.saveRow(row);
   return {...result,accepted:true};
  }
  if(h.leaseId!==input.leaseId)return {...result,accepted:false};
  const observation=protocol().parseObservation({receipt:input.receipt,log:input.log},command(row)),receipt=observation.receipt;
  if(row.closureConfirmed===true){if(JSON.stringify(row.hostFinalReceipt)!==JSON.stringify(receipt))throw Error('Closed physical receipt cannot be rewritten');row.hostLog=copy(observation.log);deps.saveRow(row);return {...result,accepted:true};}
  if(row.executionStarted===true&&receipt.executionStarted===false)throw Error('Physical execution evidence cannot move backwards');
  for(const key of ['status','startedAt','completedAt','exitCode','closureConfirmed','executionStarted','reason'])if(receipt[key]!==undefined)row[key]=receipt[key];
  deps.observeExecutionNotification?.(row,receipt);
  deps.retainResult(row,receipt);row.hostLog=copy(observation.log);row.hostObservedAt=new Date().toISOString();
  if(receipt.closureConfirmed===true&&(['succeeded','failed'].includes(receipt.status)||receipt.status==='waiting'&&receipt.exitCode===0&&receipt.executionStarted===true&&receipt.result)){row.hostFinalReceipt=copy(receipt);deps.finish(row.id);}
  deps.saveRow(row);return {...result,accepted:true};
 }
 return {getCommittedPhysicalHostOwner,commitPhysicalHostOwnerCertificate,exchangeHostPipeline,enqueue};
}
module.exports={createHostPipelineQueue};
