import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {RuntimeApiEndpoint,RUNTIME_API_ROUTE_DEFS} from '@aglit-ai/types/generated/runtime-api-types';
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
  const pending=new Set<http.ClientRequest>();
  return {
    async exchange(connection:CustomerHostProductConnection,input:CustomerHostPipelineExchangeInput):Promise<CustomerHostPipelineExchangeResult>{
      if(closed||connection.isLive?.()===false||!connection.token)throw Error('Original live guest pipeline connection required');
      const value=parseCustomerHostPipelineExchangeInput(input);
      const operation=RUNTIME_API_ROUTE_DEFS[RuntimeApiEndpoint.EXCHANGE_CUSTOMER_HOST_PIPELINES];
      const endpoint=new URL(connection.url),target=new URL(operation.openApiPath,endpoint);
      if(endpoint.protocol!=='http:'||endpoint.hostname!=='127.0.0.1'||endpoint.username||endpoint.password||
        target.origin!==endpoint.origin||target.search||target.hash)throw Error('Original loopback guest pipeline transport required');
      const body=Buffer.from(JSON.stringify(value));
      if(body.length>2*1024*1024){body.fill(0);throw Error('Native pipeline exchange exceeds bound');}
      try{
        return await new Promise<CustomerHostPipelineExchangeResult>((resolve,reject)=>{
          const chunks:Buffer[]=[];let length=0;
          const request=http.request(target,{method:operation.method,signal:AbortSignal.timeout(8000),headers:{
            'content-type':'application/json','content-length':body.length,'x-aglit-local-guest-token':connection.token,
          }},response=>{
            response.on('data',(chunk:Buffer)=>{length+=chunk.length;if(length>2*1024*1024)request.destroy(Error('Native pipeline response exceeds bound'));else chunks.push(chunk);});
            response.once('aborted',()=>reject(Error('Native pipeline exchange outcome unconfirmed')));
            response.once('error',()=>reject(Error('Native pipeline exchange outcome unconfirmed')));
            response.once('end',()=>{
              try{
                if(closed||connection.isLive?.()===false||response.statusCode!==200)throw Error('Native pipeline exchange unavailable');
                const result=parseCustomerHostPipelineExchangeResult(JSON.parse(Buffer.concat(chunks).toString('utf8')));
                if(result.action!==value.action||result.leaseId!==value.leaseId||
                  value.action!=='poll'&&(result.action==='poll'||result.receiptId!==value.receiptId||result.admissionSha256!==value.admissionSha256))
                  throw Error('Native pipeline exchange occurrence changed');
                resolve(result);
              }catch{reject(Error('Native pipeline exchange binding could not be confirmed'));}
            });
          });
          pending.add(request);
          request.once('close',()=>pending.delete(request));
          request.once('error',()=>reject(Error('Native pipeline exchange outcome unconfirmed')));
          request.setTimeout(8000,()=>request.destroy(Error('Native pipeline exchange deadline')));
          request.end(body);
        });
      }finally{body.fill(0);}
    },
    dispose(){closed=true;for(const request of pending)request.destroy();pending.clear();},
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
  owner():Promise<CustomerHostPipelineOwner>;
  advance(command:CustomerHostPipelineCommand,checkpoint:()=>Promise<void>):Promise<CustomerHostPipelineObservation|null>;
  onUnavailable?():void;
}){
  if(process.platform!=='win32'||process.arch!=='x64')throw Error('Original native Windows pipeline host required');
  const transport=createCustomerHostPipelineTransport(),leaseId=randomUUID();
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
