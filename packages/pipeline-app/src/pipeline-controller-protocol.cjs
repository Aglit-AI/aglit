'use strict';
const {randomUUID}=require('node:crypto');
const VERSION=1,MAX_BYTES=72*1024*1024,MAX_PENDING_BYTES=96*1024*1024,MAX_PENDING=32;
const methods=Object.freeze(['getCommittedPhysicalHostOwner','commitPhysicalHostOwnerCertificate','exchangeHostPipeline','setNativeBinding','getNativeBinding','revokeNativeAuthorization','createNativeAuthorization','getNativeAuthorization','admitExternalNode','cancelExternalNode','getExternalNodeReceipt','getExternalNodeLog','receiveNativeReceiptReady','readCliAcceptanceProjection','readNativeCliAcceptanceProjection','inspectRepository','registerRepository','listRepositories','listPipelines','getPipeline','listRuns','getRun','getCommandLog','requestRun','promoteRun','deployCandidate','cancelRun','cancelCommand','setGate','retryCommand','tick','getNativeSupervisorCustody','getLegacyCompanionAdoptionReceipt','getLegacyAdoptionReceipt','adoptRepository','setAdmissionHold','releaseAdmissionHold','seedHistory','beginControllerDrain','cancelControllerDrain','inspectControllerDrain','closeControllerForHandoff','resumeControllerAfterHandoff','getControllerStateRevision','getControllerActivation','prepareControllerActivation']);
const controls=Object.freeze(['initialize','activate','shutdown','abortUnactivated','activationStatus']);
const callbacks=Object.freeze(['admissionPolicy','externalAdmissionPolicy','legacyLogReader','commandContext','nodeEnvironment','physicalHostCertificateVerifier','agentAdapter','executionAdapter','controllerOwnershipTransfer','onError']);
// Only these fixed diagnostics may cross the controller boundary.
const runnerWaitReasons=Object.freeze([
 'Original installed pipeline employee unavailable',
 'Sign in to the Pipeline controller as the original account owner',
 'The Pipeline controller cannot read the enrolled device inventory',
 'Waiting for the enrolled Pipeline owner inventory',
 'The Pipeline controller cannot reach every enrolled device',
 'The selected Pipeline employee is absent from the enrolled device roster',
 'Multiple enrolled devices report the selected Pipeline employee',
 'Installed native authorization does not match the selected employee original laptop',
 'The runner Pipeline controller is starting',
 // Lets a publication step wait out an update drain instead of failing on a generic refusal.
 'Original controller is draining',
]);
// A runner whose controller keeps failing to activate names itself and a fixed
// reason. The shape is closed: computer name, then plain words and step keys.
const controllerCannotStart=/^Pipeline controller cannot start on [A-Za-z0-9][A-Za-z0-9 ._-]{0,62}: [A-Za-z0-9][A-Za-z0-9 .,;()\/-]{0,239}$/;
function controllerCannotStartMessage(computer,reason){
 const name=String(computer||'').replace(/\.(?:local|lan|localdomain)$/i,'').replace(/[^A-Za-z0-9 ._-]/g,'').slice(0,63)||'this runner';
 const message='Pipeline controller cannot start on '+name+': '+String(reason||'');
 return controllerCannotStart.test(message)?message:undefined;
}
function runnerWaitReason(error){
 const message=typeof error?.message==='string'?error.message:'';
 // Runner replies arrive wrapped by the managed-device transport with their HTTP status.
 const relayed=/^Managed-device Realtime request failed \(503\): (.+)$/.exec(message)?.[1];
 const allowed=value=>typeof value==='string'&&(runnerWaitReasons.includes(value)||controllerCannotStart.test(value));
 return allowed(message)?message:allowed(relayed)?relayed:undefined;
}
// Promotion conflicts contain only fixed policy text and validated plan keys.
// Keep arbitrary controller exceptions and private native output off IPC.
function promotionConflictMessage(message){
 if(typeof message!=='string'||message.length>512)return undefined;
 if([
  'Promotion stage not found; use its exact stage ID or branch/stage path',
  'Promotion request identifier already has a different binding',
  'Pipeline candidate changed; refresh before promoting',
  'Pipeline progression changed; refresh before promoting',
  'This candidate already has a one-time promotion',
  // Cancel, retry, deploy and run requests: fixed text, so callers see why.
  'The selected run is no longer active. Refresh before cancelling.',
  'The selected step changed. Refresh before cancelling.',
  'An approved Production step can be cancelled only by the person who approved it or the chat that requested it',
  'Cancelled steps are preserved; start a new build instead',
  'Historical and cancelled runs are preserved; start a new build instead',
  'Original attempt must have confirmed closure before retrying',
  'Original retained work must have confirmed closure before retrying',
  'Pipeline attempt changed; refresh before retrying',
  'Pipeline run changed; refresh before retrying',
  'Pipeline run changed; refresh before requesting a run',
  'Pipeline source changed; refresh before requesting a run',
  'Pipeline request identifier already has a different binding',
  'Pipeline progression changed; refresh before deploying',
  'Pipeline progression changed; refresh before changing it',
  'Pipeline control revision is unavailable',
  'Pipeline controller is updating; retry after it finishes',
  'Approve the current candidate with its current progression revision',
  'Deploy request identifier already has a different binding',
  'Deploy target must be a stage',
  'Desktop publication needs its prerequisites in the same run; approve it in its open run or deploy with --rebuild',
  'Fix the pipeline configuration before deploying',
  'Fix the pipeline configuration before requesting a run',
  "Another run's local step holds the build source; retry when it finishes",
  'A hotfix targets a manual-approval stage (Production)',
 ].includes(message))return message;
 if(/^Commit is not on ([A-Za-z0-9._/-]{1,200}) yet \(or this computer has not fetched it\)\. Merge it to \1 first, or retry after the next poll\.$/.test(message))return message;
 const stage=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}(?:\/[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}){0,7}$/;
 const prefix=/^(?:Promotion prerequisites have not completed successfully: |Promotion requires an unstarted pending stage: )/;
 if(prefix.test(message)&&/^[a-z0-9][a-z0-9-]{0,63}(?:\/[a-z0-9][a-z0-9-]{0,63}){0,7}$/.test(message.replace(prefix,'')))return message;
 for(const [head,tail] of [['Resume ',' before deploying to it'],['Stage ',' is not defined at that commit'],
   ['This candidate is already queued for ',''],['A hotfix needs a build step before ',''],['This commit is not a candidate for ','. Bypass the workflow explicitly, with a reason, to deploy it.']])
  if(message.startsWith(head)&&message.endsWith(tail)&&stage.test(message.slice(head.length,message.length-tail.length)))return message;
 return undefined;
}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function parseMessage(input,channel){
 if(!input||typeof input!=='object'||Array.isArray(input)||input.version!==VERSION||input.channel!==channel||!uuid.test(input.id||'')||!['call','return'].includes(input.type))throw Error('Invalid controller IPC frame');
 const keys=Object.keys(input),allowed=input.type==='call'?['version','channel','id','type','method','args']:['version','channel','id','type','value','error','admissionNotStarted','originReadDeferred'];
 if(keys.some(k=>!allowed.includes(k))||Buffer.byteLength(JSON.stringify(input))>MAX_BYTES)throw Error('Controller IPC frame exceeds contract');
 if(input.type==='call'&&(typeof input.method!=='string'||input.method.length>128||!Array.isArray(input.args)))throw Error('Invalid controller IPC call');
 if(input.admissionNotStarted!==undefined&&(input.type!=='return'||input.admissionNotStarted!==true||typeof input.error!=='string'))throw Error('Invalid controller admission proof');
 if(input.originReadDeferred!==undefined&&(input.type!=='return'||input.originReadDeferred!==true||typeof input.error!=='string'))throw Error('Invalid controller origin-read status');
 if(input.type==='return'&&(Object.hasOwn(input,'value')===Object.hasOwn(input,'error')||input.error!==undefined&&(typeof input.error!=='string'||input.error.length>512)))throw Error('Invalid controller IPC response');
 return input;
}
module.exports={VERSION,MAX_BYTES,MAX_PENDING_BYTES,MAX_PENDING,methods,controls,callbacks,parseMessage,randomUUID,runnerWaitReason,controllerCannotStartMessage,promotionConflictMessage};
