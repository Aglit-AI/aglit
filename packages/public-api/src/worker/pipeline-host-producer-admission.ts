import type {components} from '@aglit-ai/types/generated/public-api-types';
import {strictObject} from './pipeline-contract';
export type HostProducerAdmission=components['schemas']['PipelineHostProducerAdmission'];
const fields=['kind','repository','branch','sourceCommit','sourceTree','platform','deviceIds','buildFlavor','recipeId','policyRevision','recipeSha256','admissionSha256'];
export function parseHostProducerAdmission(value:unknown):HostProducerAdmission{
 strictObject(value,fields);const v=value as HostProducerAdmission;
 if(Object.keys(v).length!==fields.length||v.kind!=='aglit-pipeline-host-producer-admission-ref-v1'||v.repository!=='Aglit-AI/monorepo'||v.branch!=='master'||![v.sourceCommit,v.sourceTree].every(x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x))||!['mac','win'].includes(v.platform)||!['customer-full','managed-existing-vm'].includes(v.buildFlavor)||typeof v.recipeId!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(v.recipeId)||!Number.isSafeInteger(v.policyRevision)||v.policyRevision<1||![v.recipeSha256,v.admissionSha256].every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x))||!Array.isArray(v.deviceIds)||!v.deviceIds.length||v.deviceIds.length>32||new Set(v.deviceIds).size!==v.deviceIds.length||v.deviceIds.some(id=>typeof id!=='string'||!/^[a-f0-9]{16}$/.test(id)))throw Error('Closed native host admission required');
 return v;
}
export async function verifyHostProducerAdmission(value:unknown):Promise<HostProducerAdmission>{
 const ref=parseHostProducerAdmission(value),{admissionSha256,...identity}=ref;
 const canonical=JSON.stringify(identity,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical));
 if(Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')!==admissionSha256)throw Error('Native host admission digest differs');
 return ref;
}
