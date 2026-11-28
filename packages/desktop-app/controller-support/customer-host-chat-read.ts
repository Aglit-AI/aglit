import {randomUUID} from 'node:crypto';
import type {CustomerHostChatReadObservation} from './customer-host-chat-read-observer';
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
 const qualified=async(connection:CustomerHostProductConnection,observation?:CustomerHostChatReadObservation)=>{
  observation?.mark('qualify');
  if(!deps.current(connection)||!connection.isLive?.()||!connection.onInvalidated){observation?.mark('qualify','unqualified-connection');throw Error('Original live native guest lease required');}
  let identity:CustomerHostBridgeIdentity;
  try{identity=await deps.identity(connection);}catch(error){observation?.mark('qualify','identity-unavailable');throw error;}
  if(!deps.current(connection)||!connection.isLive()){observation?.mark('qualify','connection-changed');throw Error('Original native guest lease changed');}
  if(!identity.deviceId||!identity.vmId||!identity.hostBinding||![identity.deviceFingerprint,identity.enrollmentSha256].every(v=>/^[a-f0-9]{64}$/.test(v))){observation?.mark('qualify','invalid-identity');throw Error('Original enrolled guest identity required');}
  observation?.mark('qualified','none',{sameConnection:true});
  return identity;
 };
 return{snapshot,invalidate:()=>invalidate(),
  async begin(connection:CustomerHostProductConnection,observation?:CustomerHostChatReadObservation){
   const identity=await qualified(connection,observation),serialized=JSON.stringify(identity);
   const current=snapshot();
   if(!current||held?.connection!==connection||held.identity!==serialized){
    invalidate(Boolean(held));held={connection,identity:serialized,expires:Date.now()+5000};
    if(watched?.connection!==connection){watched?.unsubscribe();watched={connection,unsubscribe:connection.onInvalidated!(()=>invalidate())};}
   }
   const scope=snapshot();if(!scope)throw Error('Original native continuity unavailable');
   return{scope,identity,connection};
  },
  async complete(ticket:{scope:CustomerHostChatReadScope;identity:CustomerHostBridgeIdentity;connection:CustomerHostProductConnection},request:{sessionId:string;employeeId?:string;deviceId?:string},status:number,bytes:Buffer,observation?:CustomerHostChatReadObservation):Promise<{bytes:Buffer;receipt:CustomerHostChatReadReceipt}|null>{
   const identity=await qualified(ticket.connection,observation);
   if(held?.connection===ticket.connection&&epoch===ticket.scope.epoch)held.expires=Date.now()+5000;
   const scope=snapshot();
   if(!scope||scope.namespace!==ticket.scope.namespace||scope.epoch!==ticket.scope.epoch||JSON.stringify(identity)!==JSON.stringify(ticket.identity)){
    observation?.mark('continuity','continuity-changed',{sameEpoch:scope?.epoch===ticket.scope.epoch,sameNamespace:scope?.namespace===ticket.scope.namespace,sameHeldConnection:held?.connection===ticket.connection,sameIdentity:scope&&scope.namespace===ticket.scope.namespace&&scope.epoch===ticket.scope.epoch?false:undefined});
    throw Error('Original native continuity changed during chat read');
   }
   observation?.mark('continuity','none',{sameEpoch:true,sameNamespace:true,sameConnection:true,sameIdentity:true});
   if(status<200||status>=300)return null;
   let data:any;
   try{data=JSON.parse(bytes.toString('utf8'));}catch(error){observation?.mark('body-scope','invalid-json');throw error;}
   const chat=data?.conversation;
   if(data?.success===false||!chat||chat.id!==request.sessionId||typeof chat.employeeId!=='string'||!chat.employeeId||
      request.employeeId&&chat.employeeId!==request.employeeId||request.deviceId&&request.deviceId!==identity.deviceId||
      chat.sessionContext?.deviceId&&chat.sessionContext.deviceId!==identity.deviceId||chat.sessionContext?.__aglitPlaceholderSnapshot){observation?.mark('body-scope','invalid-body-scope');throw Error('Original protected chat response required');}
   const workspace=chat.sessionContext?.workspaceId??null;
   if(workspace!==null&&typeof workspace!=='string'){observation?.mark('body-scope','invalid-body-scope');throw Error('Original chat workspace required');}
   observation?.mark('body-scope');
   const receipt={...scope,deviceId:identity.deviceId,employeeId:chat.employeeId,sessionId:chat.id,workspaceId:workspace};
   return{receipt,bytes:Buffer.from(JSON.stringify({...data,conversation:{...chat,sessionContext:{...chat.sessionContext,deviceId:identity.deviceId}}}))};
  },
 };
}
