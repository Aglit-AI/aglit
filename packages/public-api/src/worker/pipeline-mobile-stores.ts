import type {components} from '@aglit-ai/types/generated/public-api-types';
import {strictObject} from './pipeline-contract';
type Status=components['schemas']['PipelineMobileStoreStatus'];
export type StoreReviewNote=components['schemas']['PipelineStoreReviewNoteRequest'] & {recordedAt:number;actor:string};
const urls={'app-store':'https://appstoreconnect.apple.com/apps/6754395814/distribution/reviewsubmissions','google-play':'https://play.google.com/console'} as const;
function identity(value:unknown,max:number){return value===null||typeof value==='string'&&value.length>0&&value.length<=max&&!/[\u0000-\u001f]/.test(value);}
function reviewerMessage(value:unknown){return value===null||typeof value==='string'&&value.trim().length>0&&value.length<=4000&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);}
export function parseMobileStores(value:unknown):Status[]{
 if(!Array.isArray(value)||value.length>2)throw Error('Invalid mobile store observations');
 const seen=new Set<string>();
 return value.map(item=>{
  strictObject(item,['store','checkedAt','state','version','build','rawState','reason','reasonSource','consoleUrl']);
  if(Object.keys(item).length!==9||!['app-store','google-play'].includes(String(item.store))||seen.has(String(item.store))||
   !Number.isSafeInteger(item.checkedAt)||Math.abs(Date.now()-Number(item.checkedAt))>120000||
   !['unknown','draft','waiting-for-review','in-review','rejected','approved','published'].includes(String(item.state))||
   !identity(item.version,64)||!identity(item.build,32)||!identity(item.rawState,96)||!reviewerMessage(item.reason)||
   !['store-api','unavailable'].includes(String(item.reasonSource))||
   (item.reason===null)!==(item.reasonSource==='unavailable')||
   item.state!=='unknown'&&item.rawState===null||
   item.consoleUrl!==urls[item.store as keyof typeof urls])throw Error('Invalid mobile store observation');
  seen.add(String(item.store));return item as Status;
 });
}
export function parseStoreReviewNote(value:unknown):components['schemas']['PipelineStoreReviewNoteRequest']{
 strictObject(value,['store','version','build','reason','expectedCheckedAt']);
 if(Object.keys(value).length!==5||!['app-store','google-play'].includes(String(value.store))||!identity(value.version,64)||!identity(value.build,32)||
  value.version===null&&value.build===null||typeof value.reason!=='string'||!reviewerMessage(value.reason)||!Number.isSafeInteger(value.expectedCheckedAt)||Number(value.expectedCheckedAt)<0)throw Error('Invalid store reviewer message');
 return {...value,reason:value.reason.trim()} as components['schemas']['PipelineStoreReviewNoteRequest'];
}
export function withStoreReviewNotes(stores:Status[]|undefined,notes:StoreReviewNote[]):Status[]|undefined{
 return stores?.map(store=>{
  const note=notes.find(note=>note.store===store.store&&note.version===store.version&&note.build===store.build);
  return store.state==='rejected'&&store.reasonSource!=='store-api'&&note&&reviewerMessage(note.reason)?{...store,reason:note.reason,reasonSource:'operator' as const}:store;
 });
}
