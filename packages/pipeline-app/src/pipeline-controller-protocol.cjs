'use strict';
const {randomUUID}=require('node:crypto');
const VERSION=1,MAX_BYTES=72*1024*1024,MAX_PENDING_BYTES=96*1024*1024,MAX_PENDING=32;
const methods=Object.freeze(['getCommittedPhysicalHostOwner','commitPhysicalHostOwnerCertificate','exchangeHostPipeline','setNativeBinding','getNativeBinding','revokeNativeAuthorization','createNativeAuthorization','getNativeAuthorization','admitExternalNode','cancelExternalNode','getExternalNodeReceipt','getExternalNodeLog','receiveNativeReceiptReady','readCliAcceptanceProjection','readNativeCliAcceptanceProjection','inspectRepository','registerRepository','listRepositories','listPipelines','getPipeline','listRuns','getRun','getCommandLog','requestRun','promoteRun','cancelRun','cancelCommand','setGate','retryCommand','tick','getNativeSupervisorCustody','getLegacyCompanionAdoptionReceipt','getLegacyAdoptionReceipt','adoptRepository','setAdmissionHold','releaseAdmissionHold','seedHistory','beginControllerDrain','cancelControllerDrain','inspectControllerDrain','closeControllerForHandoff','resumeControllerAfterHandoff','getControllerStateRevision','getControllerActivation','prepareControllerActivation']);
const controls=Object.freeze(['initialize','activate','shutdown','abortUnactivated','activationStatus']);
const callbacks=Object.freeze(['admissionPolicy','externalAdmissionPolicy','legacyLogReader','commandContext','nodeEnvironment','physicalHostCertificateVerifier','agentAdapter','executionAdapter','controllerOwnershipTransfer','onError']);
// Only these fixed diagnostics may cross the controller boundary.
const runnerWaitReasons=Object.freeze([
 'Original installed pipeline employee unavailable',
 'Sign in to the Pipeline controller as the original account owner',
 'The Pipeline controller cannot read the enrolled device inventory',
 'The Pipeline controller cannot reach every enrolled device',
 'The selected Pipeline employee is absent from the enrolled device roster',
 'Multiple enrolled devices report the selected Pipeline employee',
 'Installed native authorization does not match the selected employee original laptop',
]);
function runnerWaitReason(error){
 return runnerWaitReasons.includes(error?.message)?error.message:undefined;
}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function parseMessage(input,channel){
 if(!input||typeof input!=='object'||Array.isArray(input)||input.version!==VERSION||input.channel!==channel||!uuid.test(input.id||'')||!['call','return'].includes(input.type))throw Error('Invalid controller IPC frame');
 const keys=Object.keys(input),allowed=input.type==='call'?['version','channel','id','type','method','args']:['version','channel','id','type','value','error','admissionNotStarted'];
 if(keys.some(k=>!allowed.includes(k))||Buffer.byteLength(JSON.stringify(input))>MAX_BYTES)throw Error('Controller IPC frame exceeds contract');
 if(input.type==='call'&&(typeof input.method!=='string'||input.method.length>128||!Array.isArray(input.args)))throw Error('Invalid controller IPC call');
 if(input.admissionNotStarted!==undefined&&(input.type!=='return'||input.admissionNotStarted!==true||typeof input.error!=='string'))throw Error('Invalid controller admission proof');
 if(input.type==='return'&&(Object.hasOwn(input,'value')===Object.hasOwn(input,'error')||input.error!==undefined&&(typeof input.error!=='string'||input.error.length>512)))throw Error('Invalid controller IPC response');
 return input;
}
module.exports={VERSION,MAX_BYTES,MAX_PENDING_BYTES,MAX_PENDING,methods,controls,callbacks,parseMessage,randomUUID,runnerWaitReason};
