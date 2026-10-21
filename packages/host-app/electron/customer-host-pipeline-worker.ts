import type {CustomerHostProductConnection} from './customer-host-product-connection';
import {
  parseCustomerHostPipelineOwner, sameCustomerHostPipelineOwner,
  parseCustomerHostPipelineExchangeInput, parseCustomerHostPipelineExchangeResult,
  assertCustomerHostPipelineCommandScope, parseCustomerHostPipelineObservation,
  type CustomerHostPipelineOwner, type CustomerHostPipelineCommand,
  type CustomerHostPipelineExchangeInput, type CustomerHostPipelineExchangeResult,
  type CustomerHostPipelineObservation,
} from '../../host-setup-shared/src/contracts/customer-host-pipeline-exchange';

/** A transport over the existing enrolled guest connection. No host listener,
 * shell, renderer capability, VM lifecycle action or default native grant. */
export function createCustomerHostPipelineTransport(){
  let closed=false;
  const pending=new Set<AbortController>();
  return {
    async exchange(connection:CustomerHostProductConnection,input:CustomerHostPipelineExchangeInput):Promise<CustomerHostPipelineExchangeResult>{
      const exchange=connection.requestNativePipelineExchange;
      if(closed||connection.isLive?.()===false||!exchange)throw Error('Original main-process guest pipeline relay required');
      const value=parseCustomerHostPipelineExchangeInput(input);
      if(Buffer.byteLength(JSON.stringify(value))>2*1024*1024)throw Error('Native pipeline exchange exceeds bound');
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
      pending.add(controller);
      try{
        const result=parseCustomerHostPipelineExchangeResult(await exchange(value,controller.signal));
        if(closed||controller.signal.aborted||connection.isLive?.()===false||connection.requestNativePipelineExchange!==exchange||
          result.action!==value.action||result.leaseId!==value.leaseId||
          value.action!=='poll'&&(result.action==='poll'||result.receiptId!==value.receiptId||result.admissionSha256!==value.admissionSha256))
          throw Error('Native pipeline exchange occurrence changed or outcome unconfirmed');
        return result;
      }finally{clearTimeout(timer);pending.delete(controller);}
    },
    dispose(){closed=true;for(const controller of pending)controller.abort();pending.clear();},
  };
}

/** Source-only composition boundary. advance must be a bounded start/poll over
 * the original durable physical executor, never a long command wait. It must
 * checkpoint after preparation and immediately before any native admission.
 * A host ledger must return the same occurrence after uncertain transport;
 * this worker deliberately never creates a replacement attempt or signals work.
 */
export function startCustomerHostPipelineWorker(deps:{
  connection():CustomerHostProductConnection|null;
  active():boolean;
  leaseId:string;
  owner():Promise<CustomerHostPipelineOwner>;
  advance(command:CustomerHostPipelineCommand,checkpoint:()=>Promise<void>):Promise<CustomerHostPipelineObservation|null>;
  onUnavailable?():void;
}){
  if(process.platform!=='win32'||process.arch!=='x64')throw Error('Original native Windows pipeline host required');
  const leaseId=deps.leaseId;
  if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(leaseId))throw Error('Durable native pipeline executor lease required');
  const transport=createCustomerHostPipelineTransport();
  let closed=false,timer:ReturnType<typeof setTimeout>|undefined,pending:Promise<void>|undefined;
  async function poll(){
    if(closed||!deps.active())return;
    const connection=deps.connection();if(!connection||connection.isLive?.()===false)return;
    const owner=parseCustomerHostPipelineOwner(await deps.owner());
    const assertCurrent=async()=>{
      if(closed||!deps.active()||deps.connection()!==connection||connection.isLive?.()===false||
        !sameCustomerHostPipelineOwner(owner,parseCustomerHostPipelineOwner(await deps.owner())))
        throw Error('Original native pipeline host or guest connection changed');
    };
    await assertCurrent();
    const result=await transport.exchange(connection,{version:1,action:'poll',owner,leaseId});
    await assertCurrent();
    if(result.action!=='poll'||result.command===null)return;
    const command=result.command;
    assertCustomerHostPipelineCommandScope(command,owner);
    const checkpoint=async()=>{
      await assertCurrent();
      const claim=await transport.exchange(connection,{version:1,action:'claim',owner,leaseId,
        receiptId:command.receiptId,admissionSha256:command.admissionSha256});
      await assertCurrent();
      if(claim.action!=='claim'||!claim.accepted)throw Error('Original native pipeline admission is not held');
    };
    // Existing physical work must remain observable after a grant is revoked.
    // Only the executor's NEW-admission branch invokes checkpoint; its durable
    // ledger must distinguish that branch from observing an accepted occurrence.
    const observation=await deps.advance(command,checkpoint);
    if(!observation)return;
    const checked=parseCustomerHostPipelineObservation(observation,command);
    await assertCurrent();
    const ack=await transport.exchange(connection,{version:1,action:'observe',owner,leaseId,
      receiptId:command.receiptId,admissionSha256:command.admissionSha256,...checked});
    await assertCurrent();
    if(ack.action!=='observe'||!ack.accepted)throw Error('Original native pipeline receipt acknowledgement unconfirmed');
  }
  function schedule(){
    if(closed)return;
    timer=setTimeout(()=>{
      pending=poll().catch(()=>deps.onUnavailable?.()).finally(()=>{pending=undefined;schedule();});
    },3000);timer.unref();
  }
  schedule();
  return {async dispose(){
    closed=true;clearTimeout(timer);transport.dispose();
    // advance owns a durable supervisor; disposal only joins its bounded API call.
    await pending;
  }};
}
