'use strict';
// Explicit, offline data migration. Runtime DTO validation remains clean-contract only.
const A=require('@automerge/automerge'),crypto=require('node:crypto');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const id=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value)&&value!=='.'&&value!=='..';
const key=value=>Buffer.from(value).toString('base64url');
function need(value,message){if(!value)throw Error(message);}
function source(value){
 need(value&&typeof value==='object'&&!Array.isArray(value),'Original synchronized connection required');
 const allowed=new Set(['device_id','agent_id','employee_id','folder_id','identity_fingerprint','workspace_id']);
 need(Object.keys(value).every(k=>allowed.has(k)),'Unknown connection metadata preserved');
 const employee=value.agent_id??value.employee_id;
 need(id(employee)&&id(value.folder_id)&&typeof value.device_id==='string'&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value.device_id)&&/^[a-f0-9]{64}$/.test(value.identity_fingerprint),'Invalid original connection');
 need(value.agent_id===undefined||value.employee_id===undefined||value.agent_id===value.employee_id,'Conflicting connection identities preserved');
 need(value.workspace_id===undefined||id(value.workspace_id),'Invalid original workspace');
 const {agent_id,...rest}=value;return {...rest,employee_id:employee};
}
function record(value,{profile,employeeId,folderId,deviceId}){
 need(value?.version===1&&value.profile===profile&&value.employeeId===employeeId&&value.folder?.id===folderId,'Original folder namespace/profile required');
 need(value.folder.enabled===false,'Pause existing folder before its offline contract migration');
 const scope=value.scope;need(scope&&scope.deviceId===deviceId&&typeof scope.ownerId==='string'&&scope.ownerId,'Original device and owner required');
 need(id(employeeId)&&(scope.agentId??scope.employeeId)===employeeId,'Employee namespace relocation requires separate explicit migration');
 const {agentId,...rest}=scope;
 const result={...value,scope:{...rest,employeeId}};
 if(value.folder.source)result.folder={...value.folder,source:source(value.folder.source)};
 return result;
}
function document(bytes){
 let doc=A.load(new Uint8Array(bytes),{actor:hash(Buffer.concat([Buffer.from('aglit-sync-employee-contract-v1\0'),bytes])).slice(0,32)});const updates=[],beforeHeads=A.getHeads(doc),changes=A.getAllChanges(doc);
 for(const [name,value]of Object.entries(doc.members)){
  const versions=Object.values(A.getConflicts(doc.members,name)||{value});
  const normalized=versions.map(version=>{
   need(version instanceof Uint8Array&&version.length<=4096,'Invalid retained member register');
   const old=JSON.parse(Buffer.from(version).toString('utf8')),next=source(old);
   need(key(JSON.stringify([next.device_id,next.employee_id,next.folder_id]))===name,'Retained member key identity changed');
   return next;
  });
  const canonical=value=>JSON.stringify(Object.keys(value).sort().map(k=>[k,value[k]]));
  need(new Set(normalized.map(canonical)).size===1,'Conflicting synchronized member identities preserved');
  const next=normalized[0],encoded=Buffer.from(JSON.stringify(next));
  if(!Buffer.from(value).equals(encoded)||versions.some(version=>Object.hasOwn(JSON.parse(Buffer.from(version)),'agent_id')))updates.push([name,new Uint8Array(encoded)]);
 }
 if(updates.length)doc=A.change(doc,{time:0,message:'Migrate synchronized employee identity contract'},draft=>{for(const [name,value]of updates)draft.members[name]=value;});
 const after=A.getAllChanges(doc),afterHashes=new Set(after.map(hash));
 need(changes.every(change=>afterHashes.has(hash(change))),'Original causal history must remain');
 return {bytes:Buffer.from(A.save(doc)),members:updates.length,beforeHeads,afterHeads:A.getHeads(doc),beforeChanges:changes.length,afterChanges:after.length};
}
module.exports={source,record,document};
