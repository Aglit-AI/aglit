import {randomUUID} from 'node:crypto';
import type {CustomerHostChatReadScope,CustomerHostChatReadReceipt} from '../../host-setup-shared/src/contracts/customer-host-sdk';
import type {CustomerHostBridgeIdentity} from '../../host-setup-shared/src/contracts/customer-host-bridge-audit';
import type {CustomerHostProductConnection} from './customer-host-product-connection';

/** Main owns continuity. A connection must come from the original native enrollment,
 * not a renderer claim, URL, port, token string, or diagnostic timestamp. */
export function createCustomerHostChatReadOwner(deps:{
 current(connection:CustomerHostProductConnection):boolean;
 identity(connection:CustomerHostProductConnection):Promise<CustomerHostBridgeIdentity>;
 invalidated():void;
}) {
 const namespace=randomUUID();let epoch=0;
 let held:{connection:CustomerHostProductConnection;identity:string;expires:number}|undefined;
 let watched:{connection:CustomerHostProductConnection;unsubscribe:()=>void}|undefined;
 const invalidate=(notify=true)=>{held=undefined;epoch++;if(notify){watched?.unsubscribe();watched=undefined;try{deps.invalidated();}catch{/* Native revocation cannot depend on renderer delivery. */}}};
 const snapshot=():CustomerHostChatReadScope|null=>{
  if(!held)return null;
  if(Date.now()>=held.expires){invalidate(false);return null;}
  if(!deps.current(held.connection)||!held.connection.isLive?.()){invalidate();return null;}
  return{kind:'customer-host',namespace,epoch};
 };
 const qualified=async(connection:CustomerHostProductConnection)=>{
  if(!deps.current(connection)||!connection.isLive?.()||!connection.onInvalidated)throw Error('Original live native guest lease required');
  const identity=await deps.identity(connection);
  if(!deps.current(connection)||!connection.isLive())throw Error('Original native guest lease changed');
  if(!identity.deviceId||!identity.vmId||!identity.hostBinding||![identity.deviceFingerprint,identity.enrollmentSha256].every(v=>/^[a-f0-9]{64}$/.test(v)))throw Error('Original enrolled guest identity required');
  return identity;
 };
 return{snapshot,invalidate:()=>invalidate(),
  async begin(connection:CustomerHostProductConnection){
   const identity=await qualified(connection),serialized=JSON.stringify(identity);
   const current=snapshot();
   if(!current||held?.connection!==connection||held.identity!==serialized){
    invalidate(Boolean(held));held={connection,identity:serialized,expires:Date.now()+5000};
    if(watched?.connection!==connection){watched?.unsubscribe();watched={connection,unsubscribe:connection.onInvalidated!(()=>invalidate())};}
   }
   const scope=snapshot();if(!scope)throw Error('Original native continuity unavailable');
   return{scope,identity,connection};
  },
  async complete(ticket:{scope:CustomerHostChatReadScope;identity:CustomerHostBridgeIdentity;connection:CustomerHostProductConnection},request:{sessionId:string;agentId?:string;deviceId?:string},status:number,bytes:Buffer):Promise<{bytes:Buffer;receipt:CustomerHostChatReadReceipt}|null>{
   const identity=await qualified(ticket.connection);
   if(held?.connection===ticket.connection&&epoch===ticket.scope.epoch)held.expires=Date.now()+5000;
   const scope=snapshot();
   if(!scope||scope.namespace!==ticket.scope.namespace||scope.epoch!==ticket.scope.epoch||JSON.stringify(identity)!==JSON.stringify(ticket.identity))throw Error('Original native continuity changed during chat read');
   if(status<200||status>=300)return null;
   const data=JSON.parse(bytes.toString('utf8')),chat=data?.conversation;
   if(data?.success===false||!chat||chat.id!==request.sessionId||typeof chat.agentId!=='string'||!chat.agentId||
      request.agentId&&chat.agentId!==request.agentId||request.deviceId&&request.deviceId!==identity.deviceId||
      chat.sessionContext?.deviceId&&chat.sessionContext.deviceId!==identity.deviceId||chat.sessionContext?.__aglitPlaceholderSnapshot)throw Error('Original protected chat response required');
   const workspace=chat.sessionContext?.workspaceId??null;
   if(workspace!==null&&typeof workspace!=='string')throw Error('Original chat workspace required');
   const receipt={...scope,deviceId:identity.deviceId,agentId:chat.agentId,sessionId:chat.id,workspaceId:workspace};
   return{receipt,bytes:Buffer.from(JSON.stringify({...data,conversation:{...chat,sessionContext:{...chat.sessionContext,deviceId:identity.deviceId}}}))};
  },
 };
}
