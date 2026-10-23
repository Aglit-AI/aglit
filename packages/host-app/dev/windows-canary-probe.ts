import {customerGuestServiceCustody} from '../../desktop-app/electron/customer-guest-service-custody';
import {readProviderInvocationRegistry} from '../../desktop-app/api/src/services/deploy/provider-invocation-registry';
import {observeCustomerRuntimeJob} from '../../desktop-app/api/src/services/deploy/customer-guest-runtime-job';
import fs from 'node:fs';
import path from 'node:path';
// @ts-ignore Development-only virtual module extracted from the native supervisor.
import {readProcessList,listProcessTreePids,isPidAlive} from 'aglit-windows-process-diagnostic';

// Runs only inside the already-proved original guest, under its native account.
// Instrumentation adds phase labels; every product custody check remains intact.
void (async()=>{
 const started=Date.now();let canary=false,phase='canary';
 try{
  const custody=customerGuestServiceCustody(new AbortController().signal);
  const agentId=await custody.resolveCanaryAgent();canary=true;phase='process-list';
  const processes=await readProcessList();phase='runtime-state';
  const sdk=JSON.parse(fs.readFileSync(path.join(custody.profile,'ipc','sdk-ipc.json'),'utf8'));
  const headers={'x-aglit-sdk-authorization':sdk.token};
  const response=await fetch('http://127.0.0.1:49117/__aglit/deploy/status',{headers,signal:AbortSignal.timeout(3000)});
  if(!response.ok)throw Error();const text=await response.text();if(text.length>65536)throw Error();const status=JSON.parse(text);
  const generations=await Promise.all(Object.values(status.supervisor.generations).filter((g:any)=>g.pid&&isPidAlive(g.pid)).map(async(g:any)=>({generationId:g.id,ownerPids:new Set<number>(await listProcessTreePids(g.pid,processes))})));
  phase='registered-jobs';const records=await readProviderInvocationRegistry(path.join(custody.profile,'runtime','active-provider-invocations'));
  const own=records.filter(({record})=>record.agentId===agentId&&typeof record.sessionId==='string');
  const observations=[];
  for(const {record} of own.slice(0,4)){
   const observed=observeCustomerRuntimeJob(records,agentId,record.sessionId as string,generations,isPidAlive);
   const scopeResponse=await fetch('http://127.0.0.1:49117/customer-guest/session-job-state',{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify({sessionId:record.sessionId}),signal:AbortSignal.timeout(3000)});
   const scope=scopeResponse.ok?await scopeResponse.json():null;
   observations.push({state:observed.state,scopeStatus:scopeResponse.status,scopeState:(scope as any)?.state});
  }
  console.log(JSON.stringify({canary,processes:processes.length,generations:generations.length,matchingInvocations:own.length,observations,elapsedMs:Date.now()-started}));
 }catch{
  const nativePhase=(globalThis as any)[Symbol.for('aglit.native-canary-diagnostic-stage')];
  const failure=(globalThis as any)[Symbol.for('aglit.native-process-diagnostic-failure')];
  console.log(JSON.stringify({canary,phase:canary?phase:typeof nativePhase==='string'&&/^[a-z-]{1,40}$/.test(nativePhase)?nativePhase:'owner',failure,elapsedMs:Date.now()-started}));
 }finally{process.exit(0);}
})();
