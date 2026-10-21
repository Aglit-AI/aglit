import {parse as decodeYaml} from 'yaml';
import {createDevicePipelineService, type DevicePipelineServiceOptions,type PipelineControllerHandoff} from './device-pipeline-service.cjs';
import {parseCustomerHostPipelineExchangeInput,parseCustomerHostPipelineOwner,parseCustomerHostPipelineObservation} from '../../host-setup-shared/src/contracts/customer-host-pipeline-exchange';
import {createControllerPeer} from './pipeline-controller-peer.cjs';
import {methods} from './pipeline-controller-protocol.cjs';

/** Bundled standalone entry. It never loads API auth, employee storage or tasks:
 * those remain capability calls over the inherited parent IPC channel. */
const channel=process.env.AGLIT_PIPELINE_CONTROLLER_CHANNEL;
if(!process.send||!channel||!/^[a-f0-9-]{36}$/.test(channel))throw Error('Inherited controller IPC required');
let service:ReturnType<typeof createDevicePipelineService>|undefined;
let initialized=false,activated=false,closed=false;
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
  return await service.getControllerStateRevision();
 }
 if(method==='abortUnactivated'){
  if(activated)throw Error('Activated controller cannot use unstarted abort');
  await service?.close();closed=true;
  return {neverActivated:true,leaseClosed:true};
 }
 if(method==='activate'){
  if(!service||!initialized||activated||closed||args.length!==1)throw Error('Controller activation refused');
  const receipt=args[0];
  let previousStateSha256:string;
  if(receipt){
   const value=receipt as PipelineControllerHandoff;
   if(value.version!==1||typeof value.drainId!=='string'||!/^[a-f0-9]{64}$/.test(value.stateSha256)||!Number.isFinite(Date.parse(value.closedAt)))throw Error('Exact controller handoff receipt required');
   const resumed=await service.resumeControllerAfterHandoff(value);
   previousStateSha256=resumed.previousStateSha256;
  }else previousStateSha256=(await service.getControllerStateRevision()).stateSha256;
  const revision=await service.getControllerStateRevision();activated=true;service.start();
  return {...revision,previousStateSha256};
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
