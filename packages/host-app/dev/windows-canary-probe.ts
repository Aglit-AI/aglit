import os from 'node:os';
import {readCustomerWindowsGuestLocalOwner} from '../../desktop-app/api/src/services/user/customer-windows-guest-local-owner';
import {validateCustomerWindowsCodexCredential} from '../../host-setup-shared/src/contracts/customer-windows-codex-import';
import {replaceJsonFileDurably} from '../../runtime-api/src/node/approvals/native-mcp-durable-json';
import {writeSessionConfigFile} from '../../runtime-api/src/node/conversations/session-config-utils';
import {writeLocalSdkJson} from '../../desktop-app/api/src/services/sdk/local-sdk-json';
import {CustomerWindowsInferenceCustody} from '../../desktop-app/electron/customer-windows-inference-custody';
import {customerGuestServiceCustody} from '../../desktop-app/electron/customer-guest-service-custody';
import {readProviderInvocationRegistry} from '../../desktop-app/api/src/services/deploy/provider-invocation-registry';
import {observeCustomerRuntimeJob} from '../../desktop-app/api/src/services/deploy/customer-guest-runtime-job';
import fs from 'node:fs';
import path from 'node:path';
import {inspectNativeObserver} from './windows-observer-inspector';
// @ts-ignore Development-only virtual module extracted from the native supervisor.
import {readProcessList,listProcessTreePids,isPidAlive} from 'aglit-windows-process-diagnostic';

// Runs only inside the already-proved original guest, under its native account.
// Instrumentation adds phase labels; every product custody check remains intact.
void (async()=>{
 const started=Date.now();let canary=false,phase='canary';
  let modelAccount:{passed:boolean;phase:string;error?:string}={passed:false,phase:'owner'};
  try{
   modelAccount.phase="native-owner";const modelOwner=readCustomerWindowsGuestLocalOwner();if(!modelOwner)throw Error();
   const modelProfile=path.join(os.homedir(),'AppData','Local','Aglit Customer Guest','profile');
   modelAccount.phase="custody";const workerCustody=new CustomerWindowsInferenceCustody(modelProfile,modelOwner);
   modelAccount.phase='home';const home=workerCustody.nativeUserHome();
   modelAccount.phase='receipt';const audit=workerCustody.read(path.join(modelProfile,'provider-account-copies','codex.json'),4096);audit.fill(0);
   modelAccount.phase='credential';const auth=workerCustody.read(path.join(home,'.codex','auth.json'),65536);
   try{modelAccount.phase='shape';validateCustomerWindowsCodexCredential(auth);}finally{auth.fill(0);}
   modelAccount={passed:true,phase:'ready'};
  }catch(error){const message=(error as Error)?.message;modelAccount.error=["Private native Windows guest ownership unavailable","Invalid native Windows guest facts","Private native Windows model ownership unavailable","Canonical Windows guest model path required"].includes(message)?message:"native-account-denied";}
 try{
  const custody=customerGuestServiceCustody(new AbortController().signal);
  const employeeId=await custody.resolveCanaryAgent();canary=true;phase='process-list';
  const processes=await readProcessList();phase='runtime-state';
  const sdk=JSON.parse(fs.readFileSync(path.join(custody.profile,'ipc','sdk-ipc.json'),'utf8'));
  const headers={'x-aglit-sdk-authorization':sdk.token};
  const response=await fetch('http://127.0.0.1:49117/__aglit/deploy/status',{headers,signal:AbortSignal.timeout(3000)});
  if(!response.ok)throw Error();const text=await response.text();if(text.length>65536)throw Error();const status=JSON.parse(text);
  const generations=await Promise.all(Object.values(status.supervisor.generations).filter((g:any)=>g.pid&&isPidAlive(g.pid)).map(async(g:any)=>({generationId:g.id,ownerPids:new Set<number>(await listProcessTreePids(g.pid,processes))})));
  if(process.env.AGLIT_DIAGNOSTIC_INSPECTOR==='1'){
   phase='live-inspector';
   const result=await inspectNativeObserver(custody.profile,processes,Object.values(status.supervisor.generations));console.log(JSON.stringify({canary,inspector:result}));return;
  }
  if(process.env.AGLIT_DIAGNOSTIC_SDK_PUBLICATION==='1'){phase='sdk-publication';const file=path.join(custody.profile,'ipc','sdk-ipc.json');writeLocalSdkJson(file,JSON.parse(fs.readFileSync(file,'utf8')));}
  let sdkCustody:{passed:boolean,error?:string};
  try{if(custody.owner.kind!=='customer-windows-local-guest-owner-v1')throw Error('Windows owner required');const workerCustody=new CustomerWindowsInferenceCustody(custody.profile,custody.owner);const bytes=workerCustody.read(path.join(custody.profile,'ipc','sdk-ipc.json'),16384);bytes.fill(0);sdkCustody={passed:true};}catch(error){sdkCustody={passed:false,error:error instanceof Error?error.message:undefined};}
  const durableJsonProbes=[];const probeRoot=fs.mkdtempSync(path.join(custody.profile,'runtime','json-probe-'));
  const basename='2026-10-23T15-34-25Z_00000000-0000-4000-8000-000000000000.json';
  const padding=Math.max(1,219-probeRoot.length-basename.length-'\\tool-use\\'.length-1);
  const parent=path.join(probeRoot,'x'.repeat(padding),'tool-use');fs.mkdirSync(parent,{recursive:true});
  const target=path.join(parent,basename);
  for(const kind of ['native','fenced'] as const){
   try{if(kind==='native')await replaceJsonFileDurably(target,JSON.stringify({probe:true}));else await writeSessionConfigFile(target,{probe:true});durableJsonProbes.push({kind,passed:fs.existsSync(target),length:target.length});}
   catch(error){durableJsonProbes.push({kind,passed:false,length:target.length,reason:error instanceof Error?error.message.slice(-1400):'native-write-unavailable'});}
  }
  if(durableJsonProbes.every(item=>item.passed)&&fs.realpathSync(probeRoot)===probeRoot&&probeRoot.startsWith(path.join(custody.profile,'runtime')+path.sep))fs.rmSync(probeRoot,{recursive:true});
  phase='registered-jobs';const records=await readProviderInvocationRegistry(path.join(custody.profile,'runtime','active-provider-invocations'));
  const own=records.filter(({record})=>record.employeeId===employeeId&&typeof record.sessionId==='string');
  const observations=[];
  for(const {record} of own.slice(0,4)){
   const observed=observeCustomerRuntimeJob(records,employeeId,record.sessionId as string,generations,isPidAlive);
   const scopeResponse=await fetch('http://127.0.0.1:49117/customer-guest/session-job-state',{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify({sessionId:record.sessionId}),signal:AbortSignal.timeout(3000)});
   const scope=scopeResponse.ok?await scopeResponse.json():null;
   observations.push({state:observed.state,scopeStatus:scopeResponse.status,scopeState:(scope as any)?.state});
  }
  console.log(JSON.stringify({canary,processes:processes.length,generations:generations.length,matchingInvocations:own.length,observations,sdkCustody,modelAccount,durableJsonProbes,sdkPublication:process.env.AGLIT_DIAGNOSTIC_SDK_PUBLICATION==='1',elapsedMs:Date.now()-started}));
 }catch(error){
  const nativePhase=(globalThis as any)[Symbol.for('aglit.native-canary-diagnostic-stage')];
  const failure=(globalThis as any)[Symbol.for('aglit.native-process-diagnostic-failure')];
  const nativeError=error as NodeJS.ErrnoException;
  const reason=['live-inspector','sdk-publication'].includes(phase)&&typeof nativeError?.message==='string'?nativeError.message.replace(/(?:https?|wss?):\/\/\S+/g,'[endpoint]').slice(0,180):undefined;
  console.log(JSON.stringify({canary,modelAccount,phase:canary?phase:typeof nativePhase==='string'&&/^[a-z-]{1,40}$/.test(nativePhase)?nativePhase:'owner',failure,errorClass:nativeError?.name,errorCode:typeof nativeError?.code==='string'&&/^[A-Z0-9_]{1,60}$/.test(nativeError.code)?nativeError.code:undefined,reason,elapsedMs:Date.now()-started}));
 }finally{process.exit(0);}
})();
