import type {
  CustomerHostPipelineOwner, CustomerHostPipelineCommand,
  CustomerHostPipelineExchangeInput, CustomerHostPipelineExchangeResult,
  PipelineNativeReceipt, PipelineNativeLog,
} from '../../../types/src/generated/runtime-api-types';
import {parsePipelineNativeAdmission,parsePipelineNativeAuthorizationRequest} from '../../../types/src/pipeline-native-execution';
import {pipelineHostCommandDigest} from './customer-host-pipeline-command.cjs';
export type {CustomerHostPipelineOwner,CustomerHostPipelineCommand,CustomerHostPipelineExchangeInput,CustomerHostPipelineExchangeResult};
export type CustomerHostPipelineObservation = {receipt:PipelineNativeReceipt;log:PipelineNativeLog};

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/,digest=/^[a-f0-9]{64}$/;
const fail=():never=>{throw Error('Closed original host pipeline exchange required');};
function object(value:unknown,required:string[],optional:string[]=[]):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value)||required.some(key=>!Object.hasOwn(value,key))||
    Object.keys(value).some(key=>![...required,...optional].includes(key)))return fail();
  return value as Record<string,unknown>;
}
function text(value:unknown,maximum:number):value is string{
  return typeof value==='string'&&value.length>0&&value.length<=maximum&&!/[\x00-\x1f\x7f]/.test(value);
}
function instant(value:unknown):boolean{return text(value,40)&&Number.isFinite(Date.parse(value));}
export function parseCustomerHostPipelineOwner(input:unknown):CustomerHostPipelineOwner{
  const value=object(input,['deviceId','hostBinding','vmId','runtimeSid','publicKeyFingerprint','enrollmentSha256']);
  if(!/^[a-f0-9]{16}$/.test(String(value.deviceId))||!/^customer-windows:[a-f0-9]{64}$/.test(String(value.hostBinding))||
    !uuid.test(String(value.vmId))||!/^S-1-5-21-(?:[0-9]+-){3}[0-9]+$/.test(String(value.runtimeSid))||
    !digest.test(String(value.publicKeyFingerprint))||!digest.test(String(value.enrollmentSha256)))return fail();
  return Object.freeze(value) as unknown as CustomerHostPipelineOwner;
}
export function sameCustomerHostPipelineOwner(left:CustomerHostPipelineOwner,right:CustomerHostPipelineOwner):boolean{
  return (['deviceId','hostBinding','vmId','runtimeSid','publicKeyFingerprint','enrollmentSha256'] as const).every(key=>left[key]===right[key]);
}
export function parseCustomerHostPipelineCommand(input:unknown):CustomerHostPipelineCommand{
  const value=object(input,['receiptId','admissionSha256','authorization','admission']);
  if(!uuid.test(String(value.receiptId))||!digest.test(String(value.admissionSha256)))return fail();
  const grant=object(value.authorization,['id','sourceDeviceId','sourcePipelineId','repositoryUrl','branch','configPath','workspaceId','actorEmail','sourceKeyFingerprint','targetDeviceId','createdAt'],['revokedAt']);
  parsePipelineNativeAuthorizationRequest(Object.fromEntries(['sourceDeviceId','sourcePipelineId','repositoryUrl','branch','configPath'].map(key=>[key,grant[key]])));
  if(!uuid.test(String(grant.id))||!/^[A-Za-z0-9_-]{1,256}$/.test(String(grant.workspaceId))||
    !text(grant.actorEmail,254)||grant.actorEmail!==grant.actorEmail.trim().toLowerCase()||!grant.actorEmail.includes('@')||
    !digest.test(String(grant.sourceKeyFingerprint))||!/^[a-f0-9]{16}$/.test(String(grant.targetDeviceId))||
    !instant(grant.createdAt)||grant.revokedAt!==undefined)return fail();
  const admission=parsePipelineNativeAdmission(value.admission);
  if(admission.kind!=='command'||admission.authorizationId!==grant.id||admission.pipelineId!==grant.sourcePipelineId)return fail();
  const command=value as unknown as CustomerHostPipelineCommand;
  if(pipelineHostCommandDigest(command)!==command.admissionSha256)return fail();
  return command;
}
export function assertCustomerHostPipelineCommandScope(command:CustomerHostPipelineCommand,owner:CustomerHostPipelineOwner):void{
  if(command.authorization.targetDeviceId!==owner.deviceId||command.authorization.sourceDeviceId===owner.deviceId)return fail();
}
export function parseCustomerHostPipelineObservation(input:unknown,command:CustomerHostPipelineCommand):CustomerHostPipelineObservation{
  const value=object(input,['receipt','log']);
  const receipt=object(value.receipt,['id','authorizationId','sourceDeviceId','targetDeviceId','pipelineId','runId','sourceAttemptId','nodeKey','sourceCommit','configRevision','kind','command','scriptSha256','status','createdAt'],
    ['startedAt','completedAt','exitCode','closureConfirmed','executionStarted','reason','result']);
  for(const key of ['authorizationId','pipelineId','runId','sourceAttemptId','nodeKey','sourceCommit','configRevision','kind','command','scriptSha256'] as const)
    if(receipt[key]!==command.admission[key])return fail();
  if(receipt.id!==command.receiptId||receipt.sourceDeviceId!==command.authorization.sourceDeviceId||
    receipt.targetDeviceId!==command.authorization.targetDeviceId||!['preparing','waiting','running','succeeded','failed','interrupted'].includes(String(receipt.status))||
    !instant(receipt.createdAt)||receipt.startedAt!==undefined&&!instant(receipt.startedAt)||
    receipt.completedAt!==undefined&&!instant(receipt.completedAt)||receipt.exitCode!==undefined&&!Number.isSafeInteger(receipt.exitCode)||
    receipt.closureConfirmed!==undefined&&typeof receipt.closureConfirmed!=='boolean'||
    receipt.executionStarted!==undefined&&typeof receipt.executionStarted!=='boolean'||
    receipt.reason!==undefined&&!text(receipt.reason,2000))return fail();
  if(receipt.status==='succeeded'&&(receipt.closureConfirmed!==true||receipt.exitCode!==0||!instant(receipt.completedAt)))return fail();
  if(receipt.status==='failed'&&receipt.closureConfirmed===true&&
    (!instant(receipt.completedAt)||(receipt.executionStarted!==false&&!Number.isSafeInteger(receipt.exitCode))||receipt.exitCode===0))return fail();
  if(receipt.result!==undefined){
    const result=object(receipt.result,['message','truncated']);
    if(typeof result.message!=='string'||result.message.length>49152||typeof result.truncated!=='boolean'||
      receipt.closureConfirmed!==true||!['succeeded','failed','interrupted'].includes(String(receipt.status)))return fail();
  }
  const log=object(value.log,['available','chunks','complete','truncated']);
  if(typeof log.available!=='boolean'||typeof log.complete!=='boolean'||typeof log.truncated!=='boolean'||!Array.isArray(log.chunks)||log.chunks.length>256)return fail();
  let sequence=0;
  for(const chunk of log.chunks){
    const row=object(chunk,['sequence','stream','text']);
    if(!Number.isSafeInteger(row.sequence)||Number(row.sequence)<=sequence||!log.truncated&&Number(row.sequence)!==sequence+1||!['stdout','stderr'].includes(String(row.stream))||
      typeof row.text!=='string'||row.text.length>4096)return fail();
    sequence=Number(row.sequence);
  }
  if(log.available===false&&(log.chunks.length!==0||log.complete===true))return fail();
  return value as unknown as CustomerHostPipelineObservation;
}
export function parseCustomerHostPipelineExchangeInput(input:unknown):CustomerHostPipelineExchangeInput{
  const action=(input as {action?:unknown}|null)?.action;
  if(!['poll','claim','observe'].includes(String(action)))return fail();
  const value=object(input,['version','action','owner','leaseId',...(action==='poll'?[]:['receiptId','admissionSha256']),...(action==='observe'?['receipt','log']:[])]);
  if(value.version!==1||!uuid.test(String(value.leaseId))||action!=='poll'&&(!uuid.test(String(value.receiptId))||!digest.test(String(value.admissionSha256))))return fail();
  parseCustomerHostPipelineOwner(value.owner);
  // Observation binding is validated against the stored immutable command by the queue.
  if(action==='observe'&&(!value.receipt||typeof value.receipt!=='object'||!value.log||typeof value.log!=='object'))return fail();
  return value as unknown as CustomerHostPipelineExchangeInput;
}
export function parseCustomerHostPipelineExchangeResult(input:unknown):CustomerHostPipelineExchangeResult{
  const action=(input as {action?:unknown}|null)?.action;
  if(!['poll','claim','observe'].includes(String(action)))return fail();
  const value=object(input,['version','action','leaseId',...(action==='poll'?['command']:['receiptId','admissionSha256','accepted'])]);
  if(value.version!==1||!uuid.test(String(value.leaseId)))return fail();
  if(action==='poll'){if(value.command!==null)parseCustomerHostPipelineCommand(value.command);}
  else if(!uuid.test(String(value.receiptId))||!digest.test(String(value.admissionSha256))||typeof value.accepted!=='boolean')return fail();
  return value as unknown as CustomerHostPipelineExchangeResult;
}
