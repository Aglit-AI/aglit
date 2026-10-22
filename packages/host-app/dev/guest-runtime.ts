// Source development uses the existing guest supervisor and SDK, with the same
// native VM owner and account custody as setup. Public packaging is independent.
import { CustomerMacVendorConsumer } from '../electron/customer-mac-vendor-consumer';
import type { CustomerGuestAuthority, CustomerGuestActivation } from '../electron/customer-mac-guest-provisioning';
import { shellQuote } from '../electron/customer-mac-guest-provisioning';
import { configureCustomerGuest, guestPrelude, guestEnd } from '../electron/customer-guest-configuration';
import { parseCustomerNativeValidation } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import type { CustomerLocalNativeValidation } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import type { createCustomerLocalOsOwner } from '../electron/customer-local-os-owner';
import type { customerLocalSetupStorage } from '../electron/customer-local-setup-storage';
import type { prepareDevelopmentGuestPrerequisites } from './guest-prerequisites';
import { startDevelopmentSourceRuntime } from './source-runtime';
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';

type Prerequisites=Awaited<ReturnType<typeof prepareDevelopmentGuestPrerequisites>>;
export function developmentGuestRuntime(deps:{profile:string;resources:string;consumer:CustomerMacVendorConsumer;
 owner:ReturnType<typeof createCustomerLocalOsOwner>;configuration:ReturnType<typeof customerLocalSetupStorage>;
 signal:AbortSignal;assertDevelopment():void}){
 let prepared:Prerequisites|undefined,closed=false;
 let selectedActivation:CustomerGuestActivation|undefined;
 let configuration:{state:'bootstrapping'|'installed'|'ready'|'error';agentId?:string}|undefined;
 let validation:CustomerLocalNativeValidation|undefined;
 let connection:{rpc(command:string,input?:Buffer):Promise<string>;node:string;installationId:string}|undefined;
 let rendererTunnel: ChildProcess | undefined, rendererPort: number | undefined;
 let rendererStarting: Promise<void> | undefined;
 const live=async()=>{deps.assertDevelopment();deps.signal.throwIfAborted();if(!prepared)throw Error('Prepare the original development VM first');
  const owner=await deps.owner();await deps.consumer.assertLive(prepared.record,owner);};
 const authority:CustomerGuestAuthority={async resolve(options){
  await live();const current=prepared!;
  if(JSON.stringify(options)!==JSON.stringify(deps.consumer.options(current.record)))throw Error('Original development VM required');
  const assertOriginal=async()=>{deps.assertDevelopment();if(selectedActivation!==activation||closed)throw Error('Original development activation required');await live();};
  const activation:CustomerGuestActivation={options,assertLive:assertOriginal,onRevoked:()=>()=>{},
   sourceDevelopment:{assertOriginal},
   ownedVm:{privateAddress:signal=>deps.consumer.privateAddress(current.record,signal),stopOriginal:()=>deps.consumer.stopOriginal(current.record)},
   async install(_ssh,_destination,signal){
    configuration={state:'bootstrapping'};closed=false;
    const rpc=(command:string,input?:Buffer)=>current.rpc(command,input,signal);
    try{
     const draft=await deps.configuration.readReady(),owner=await deps.owner();
     if(!draft.primaryProvider||draft.primaryProvider!==current.provider||!draft.model)throw Error('Connect the selected development account before finishing setup');
     await startDevelopmentSourceRuntime({rpc,node:current.node,owner:{installationId:owner.installationId,hostBinding:owner.hostBinding},
      vmId:current.record.vmId,revision:current.revision,provider:current.provider,accountId:current.accountId,browserAccountId:current.browserAccountId,model:draft.model});
     const selected=await configureCustomerGuest({rpc:(source,data)=>rpc(current.node+' -e '+shellQuote(source),Buffer.from(JSON.stringify(data))),
      signal,isClosed:()=>closed,assertLive:live,assertOwner:deps.owner,ownerId:owner.installationId,localInstallationId:owner.installationId,
      employeeName:draft.employeeName,systemPrompt:draft.systemPrompt,provider:current.provider,model:draft.model});
     configuration={state:'installed',agentId:selected.agentId};connection={rpc,node:current.node,installationId:owner.installationId};
    }catch(error){configuration={state:'error'};throw error;}
   },async close(){closed=true;connection=undefined;},
  };
  selectedActivation=activation;closed=false;return activation;
 }};
 async function check(action:'start'|'status'){
  await live();if(!connection)throw Error('Finish connecting the development runtime first');
  const source=guestPrelude+`const file=path.join(root,'ipc/sdk-ipc.json');const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let cfg;
try{const st=fs.fstatSync(fd);if(!st.isFile()||st.uid!==process.getuid()||(st.mode&63)||st.size>16384)throw Error();cfg=JSON.parse(fs.readFileSync(fd,'utf8'))}finally{fs.closeSync(fd)}
if(typeof cfg.token!=='string'||!cfg.token)throw Error();const response=await fetch('http://127.0.0.1:49117/customer-guest/session-authority',
{method:'POST',headers:{'content-type':'application/json','x-aglit-sdk-authorization':cfg.token},body:JSON.stringify(data)});
if(!response.ok)throw Error();const output=await response.text();if(Buffer.byteLength(output)>8192)throw Error();process.stdout.write(output);`+guestEnd;
  validation=parseCustomerNativeValidation(JSON.parse(await connection.rpc(connection.node+' -e '+shellQuote(source),Buffer.from(JSON.stringify({action})))),connection.installationId);
  if(validation.state==='validated'&&configuration)configuration={...configuration,state:'ready'};
 }
 const renderer = async () => {
  await live();
  if (rendererPort && rendererTunnel?.exitCode === null && !rendererTunnel.killed) return rendererPort;
  await (rendererStarting ??= (async () => {
   const reserve = net.createServer();
   await new Promise<void>((resolve, reject) => { reserve.once('error', reject); reserve.listen(0, '127.0.0.1', resolve); });
   const address = reserve.address(); if (!address || typeof address === 'string') throw Error('Development renderer port unavailable');
   const port = address.port;
   await new Promise<void>(resolve => reserve.close(() => resolve()));
   await live();
   const child = spawn('/usr/bin/ssh', [...prepared!.ssh, '-N', '-o', 'ExitOnForwardFailure=yes',
    '-L', `127.0.0.1:${port}:127.0.0.1:5174`, prepared!.destination], { stdio: 'ignore', signal: deps.signal });
   rendererTunnel = child; let failed = false; child.once('error', () => { failed = true; });
   const deadline = Date.now() + 15000;
   try {
    for (;;) {
     await live();
     if (failed || child.exitCode !== null || child.killed || Date.now() >= deadline) throw Error('Original development renderer unavailable');
     try { const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000), redirect: 'error' });
      await response.body?.cancel(); if (response.ok) { rendererPort = port; return; }
     } catch {}
     await new Promise(resolve => setTimeout(resolve, 100));
    }
   } catch (error) { child.kill(); throw error; }
  })().finally(() => { rendererStarting = undefined; }));
  return rendererPort!;
 };
 return{authority,setPrerequisites(value:Prerequisites){deps.assertDevelopment();prepared=value;},hasPrerequisites(){return Boolean(prepared);},
  async fetchRenderer(request: Request) {
   if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
   const port = await renderer(), target = new URL(request.url);
   target.protocol = 'http:'; target.host = `127.0.0.1:${port}`;
   await live();
   const response = await fetch(target, { method: request.method, redirect: 'error', signal: deps.signal });
   await live();
   return response;
  },
  async state(){if(validation?.state==='validating')await check('status');return{configuration,nativeValidation:validation};},
  async validate(){await check('start');},async dispose(){closed=true;connection=undefined;rendererTunnel?.kill();rendererPort=undefined;}};
}
