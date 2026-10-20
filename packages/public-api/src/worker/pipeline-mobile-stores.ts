import type {components} from '@aglit-ai/types/generated/public-api-types';
import type {KVNamespace} from '@cloudflare/workers-types';
import {parseMobileStoreObservations,parsePackageCdReport} from '../../../pipeline-app/src/package-cd-report.cjs';
import {strictObject} from './pipeline-contract';
type Status=components['schemas']['PipelineMobileStoreStatus'];
export type StoreReviewNote=components['schemas']['PipelineStoreReviewNoteRequest'] & {recordedAt:number;actor:string};
function identity(value:unknown,max:number){return value===null||typeof value==='string'&&value.length>0&&value.length<=max&&!/[\u0000-\u001f]/.test(value);}
function reviewerMessage(value:unknown){return value===null||typeof value==='string'&&value.trim().length>0&&value.length<=4000&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);}
export function parseMobileStores(value:unknown):Status[]{
 const stores=parseMobileStoreObservations(value);
 if(stores.some(store=>Math.abs(Date.now()-store.checkedAt)>120000))throw Error('Invalid mobile store observation freshness');
 return stores;
}
/** The Mac report becomes authoritative only when it advertises the new field.
 * Empty, unavailable and stale canonical observations must not revive an older
 * legacy decision. Reads preserve the original checkedAt and never query stores. */
export async function readMobileStoreObservations(kv:Pick<KVNamespace,'get'>|undefined,legacy:()=>Promise<unknown>):Promise<Status[]|undefined>{
 const text=kv?await kv.get('package-cd:agle'):null;
 if(text!==null){
  const report=parsePackageCdReport(text);
  if(report.mobileStores!==undefined)return report.mobileStores;
 }
 const stores=await legacy();
 return stores===undefined?undefined:parseMobileStoreObservations(stores);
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
