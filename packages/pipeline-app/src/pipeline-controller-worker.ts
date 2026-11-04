import {parse as decodeYaml} from 'yaml';
import {createDevicePipelineService, type DevicePipelineServiceOptions,type PipelineControllerHandoff,type ControllerActivationBinding} from './device-pipeline-service.cjs';
import {parseCustomerHostPipelineExchangeInput,parseCustomerHostPipelineOwner,parseCustomerHostPipelineObservation} from '../../host-setup-shared/src/contracts/customer-host-pipeline-exchange';
import {createControllerPeer} from './pipeline-controller-peer.cjs';
const {nativeProcessIdentity}=require('../scripts/package-cd-dispatcher.cjs') as {nativeProcessIdentity(pid?:number):{pid:number;birth:string}};
import {methods} from './pipeline-controller-protocol.cjs';

/** Bundled standalone entry. It never loads API auth, employee storage or tasks:
 * those remain capability calls over the inherited parent IPC channel. */
const channel=process.env.AGLIT_PIPELINE_CONTROLLER_CHANNEL;
if(!process.send||!channel||!/^[a-f0-9-]{36}$/.test(channel))throw Error('Inherited controller IPC required');
let service:ReturnType<typeof createDevicePipelineService>|undefined;
let initialized=false,activated=false,closed=false;
let activationInFlight:{key:string;operation:Promise<unknown>}|undefined;
const peer=createControllerPeer({endpoint:process,channel,dispatch:async(method:string,args:unknown[])=>{
 if(method==='initialize'){
  if(initialized||args.length!==1)throw Error('Controller already initialized');
  const options=args[0] as DevicePipelineServiceOptions;
  if(!options||typeof options.stateRoot!=='string')throw Error('Exact pipeline state root required');
  service=createDevicePipelineService({...options,decodeYaml,
   onError:()=>{try{void Promise.resolve(options.onError?.('Pipeline controller operation could not be confirmed.')).catch(()=>{});}catch{}},
   hostProtocol:{
   parseInput:parseCustomerHostPipelineExchangeInput,
   parseOwner:parseCustomerHostPipelineOwner,
   parseObservation:parseCustomerHostPipelineObservation,
  }});
  initialized=true;
  return {...await service.getControllerStateRevision(),occurrence:nativeProcessIdentity()};
 }
 if(method==='abortUnactivated'){
  if(activated||activationInFlight)throw Error('Activated or unresolved controller cannot use unstarted abort');
  await service?.close();closed=true;
  return {neverActivated:true,leaseClosed:true};
 }
 if(method==='activationStatus'){
  if(!service||!initialized||closed||args.length!==1)throw Error('Controller activation status unavailable');
  return {...await service.getControllerActivation(args[0] as ControllerActivationBinding),activated,occurrence:nativeProcessIdentity()};
 }
 if(method==='activate'){
  if(!service||!initialized||closed||args.length!==1)throw Error('Controller activation refused');
  const input=args[0] as {binding:ControllerActivationBinding;receipt:PipelineControllerHandoff|null};
  if(!input||Object.keys(input).sort().join(',')!=='binding,receipt')throw Error('Exact controller activation intent required');
  const key=JSON.stringify(input);
  if(activationInFlight){if(activationInFlight.key!==key)throw Error('Another activation intent is unresolved');return await activationInFlight.operation;}
  const current=service;
  const operation=(async()=>{
  if(activated){
   const status=await current.getControllerActivation(input.binding);
   if(!status.binding)throw Error('Actual activated occurrence differs');
   return {...status,previousStateSha256:input.binding.previousStateSha256,occurrence:nativeProcessIdentity()};
  }
  if(input.receipt)await current.resumeControllerAfterHandoff(input.receipt,input.binding);
  else await current.prepareControllerActivation(input.binding);
  const status=await current.getControllerActivation(input.binding);
  if(!status.binding)throw Error('Durable activation receipt unavailable');
  activated=true;current.start();
  return {...status,previousStateSha256:input.binding.previousStateSha256,occurrence:nativeProcessIdentity()};
  })();
  activationInFlight={key,operation};
  try{return await operation;}finally{if(activationInFlight?.operation===operation)activationInFlight=undefined;}
 }

 if(method==='shutdown'){
  if(!closed)throw Error('Unclosed controller cannot exit');
  // The close receipt response must leave IPC before disconnecting. No signal
  // or forced process termination can stand in for owner closure.
  const finish=()=>{if(peer.inspect().active===0&&peer.inspect().pending===0){process.disconnect();process.exitCode=0;}else setTimeout(finish,25);};
  setImmediate(finish);
  return {closed:true};
 }
 if(!service||!initialized)throw Error('Controller not initialized');
 if(!methods.includes(method)||closed)throw Error('Controller method unavailable');
 const result=await (service[method as keyof typeof service] as (...values:unknown[])=>unknown)(...args);
 if(method==='closeControllerForHandoff'){
  // Synchronous custody-close callbacks in the engine are asynchronous IPC in
  // this composition. They must settle before the worker can certify exit.
  while(peer.inspect().pending)await new Promise(resolve=>setTimeout(resolve,10));
  closed=true;
 }
 return result;
}});
process.on('disconnect',()=>{if(!closed){void service?.close();}});
// Loss of the parent never authorizes a replacement child. Service custody and
// execution receipts remain the authority for a future guarded reconciliation.
