'use strict';
// A private native inspection receipt never replaces the current package lane
// or its closed predecessor. Only the exact inspected occurrences qualify.
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const {parsePackageCdReport}=require('../src/package-cd-report.cjs');
const schema=require('../../../scripts/deploy/agle-native-command-closure.schema.json');
const cases=Object.freeze({
  'desktop-mac':['desktop-app','2beb7f25-19f6-4c98-985f-e1ffa5ae02ce',51104,'da1f8eaf703b73776c30c8d3ae6683fe8976c8d938157c66eafb5510879e1334'],
  'mobile-ios':['mobile-app','cccc6e67-359a-49ad-80e0-c77354dde9b2',51099,'d6429dceddf8fa3133005eebd8773d897d8ce61be49339df6e0c539a7c381d97'],
  'web-app':['web-app','e66f3d45-040b-4a51-afae-69cbfec14adc',51089,'b832f437b5376f0cc71bcc197fd97a3cc426be2ef60f56434f7eadd82220283b'],
});
const capacityStop=Object.freeze({
 'desktop-mac':['desktop-app','d494af4a-89e9-4f00-ad35-ef3e3f73d11b',31289,'dd15dfefdd08819311effe43e5ab5f1faf952f0e07ecb2517801a6884208a7aa'],
});
function parse(bytes){
 const value=JSON.parse(bytes);
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==[...schema.required].sort().join(','))throw Error('Exact native closure receipt required');
 for(const [key,rule] of Object.entries(schema.properties)){
  const input=value[key];
  if(Object.hasOwn(rule,'const')&&input!==rule.const||rule.enum&&!rule.enum.includes(input)||rule.type==='string'&&typeof input!=='string'||rule.type==='integer'&&(!Number.isSafeInteger(input)||input<rule.minimum)||rule.pattern&&!new RegExp(rule.pattern).test(input)||rule.format==='date-time'&&(!Number.isFinite(Date.parse(input))||new Date(input).toISOString()!==input))throw Error('Invalid native closure receipt');
 }
 return value;
}
function readNativeCommandClosure(config,target,state,original){
 const inspected=require('./package-cd-inspected-command-closure.cjs').readInspectedCommandClosure(config,target,state,original);
 if(inspected)return inspected;
 const desktopReboot=require('./package-cd-desktop-reboot-closure.cjs').readDesktopRebootClosure(config,target,state,original);
 if(desktopReboot)return desktopReboot;
 const reboot=require('./package-cd-android-reboot-closure.cjs').readAndroidRebootClosure(config,target,state,original);
 if(reboot)return reboot;
 const capacity=state.sha==='a1d01d4b4ed9bdb3d8ae71ccb4e8b9fdca77d1f1';
 const binding=capacity?capacityStop[target.id]:state.sha==='77ae6bafebb82efbbe793e6bf634273d673b0f43'?cases[target.id]:undefined;
 if(process.platform!=='darwin'||!binding||state.failureCommandClosed!==false)return undefined;
 if(!original||!Buffer.isBuffer(original.bytes)||files.hash(original.bytes)!==original.sha256||!isDeepStrictEqual(JSON.parse(original.bytes),state))throw Error('Current native command state binding changed');
 require('./package-cd-native-identity.cjs').assertOriginalAglePipelineIdentity();
 const root=path.join(config.stateDirectory,'package-dispatch','reconciliations');
 const file=path.join(root,binding[1]+'-native-command-closure-v1.json'),held=files.read(file);
 if(!held)return undefined;
 files.directory(root,true);
 const receipt=parse(held.bytes),archiveFile=path.join(root,binding[1]+'-native-command-original-v1.json'),archive=files.read(archiveFile);
 if(receipt.sourceCommit!==state.sha||receipt.workerBirth!==(capacity?'Thu Oct 22 03:49:06 2026':'Wed Oct 21 22:11:52 2026')||receipt.guestBootSeconds!==(capacity?1792668933:1792654511)||receipt.targetId!==target.id||receipt.owner!==binding[0]||target.package!=='packages/'+binding[0]||receipt.dispatchAttemptId!==binding[1]||receipt.workerPid!==binding[2]||receipt.stateSha256!==binding[3]||receipt.failedAt!==state.failedAt||!archive||archive.sha256!==receipt.originalArchiveSha256||Date.parse(receipt.inspectedAt)<Date.parse(state.failedAt)||Date.parse(receipt.inspectedAt)>Date.now())throw Error('Original native closure binding changed');
 const recorded=JSON.parse(archive.bytes),encoded=recorded.stateBase64;
 if(typeof encoded!=='string'||encoded.length>2*1024*1024)throw Error('Original archived command state unavailable');
 const bytes=Buffer.from(encoded,'base64');
 if(bytes.toString('base64')!==encoded||files.hash(bytes)!==binding[3]||recorded.stateSha256!==binding[3])throw Error('Original archived command state differs');
 // Polling legitimately refreshes gate observations after the inspected failure.
 // All command, execution, source and failure fields must still match the exact
 // archived bytes; current gate decisions are checked by normal admission.
 const withoutGates=value=>Object.fromEntries(Object.entries(value).filter(([key])=>key!=='gateObservations'));
 if(!isDeepStrictEqual(withoutGates(JSON.parse(bytes)),withoutGates(state)))throw Error('Original inspected command failure changed');
 parsePackageCdReport(JSON.stringify({reportedAt:new Date().toISOString(),intervalSeconds:15,targets:[{
  id:target.id,packageName:'@aglit-ai/'+binding[0],phase:state.phase,completedStages:state.completedStages,
  stages:target.stages,gateObservations:state.gateObservations,
 }]}));
 return previous=>{
  files.unchanged(file,held);files.unchanged(archiveFile,archive);
  if(previous.id!==receipt.dispatchAttemptId||previous.owner!==receipt.owner||previous.worker_pid!==receipt.workerPid||previous.worker_birth!==receipt.workerBirth||previous.exit_code!==receipt.workerExitCode||previous.exit_signal!==receipt.workerExitSignal||previous.status!=='closed'||previous.native_command_closure_sha256!==held.sha256)throw Error('Native receipt requires its original committed dispatcher reconciliation');
 };
}
module.exports={readNativeCommandClosure};
