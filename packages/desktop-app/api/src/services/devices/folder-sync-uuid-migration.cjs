'use strict';
// Offline UUID conversion. Authentication and stopped-profile admission belong to the operator.
const A=require('@automerge/automerge'),crypto=require('node:crypto');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const key=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
function need(v,m){if(!v)throw Error(m);}
function identities(rows){
 need(Array.isArray(rows)&&rows.length>0&&rows.length<=256,'Complete bounded verified employee map required');
 const result=new Map(),employees=new Set();
 for(const r of rows){
  need(r&&typeof r.deviceId==='string'&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(r.deviceId)&&uuid.test(r.employeeId)&&/^[a-f0-9]{64}$/.test(r.fingerprint),'Verified device, employee UUID and RSA fingerprint required');
  need(!result.has(r.deviceId)&&!employees.has(r.employeeId),'Ambiguous device or employee identity');
  need(r.verifiedInstalled===true&&typeof r.evidenceSha256==='string'&&/^[a-f0-9]{64}$/.test(r.evidenceSha256),'Installed native identity verification required');
  result.set(r.deviceId,Object.freeze({...r}));employees.add(r.employeeId);
 }
 return result;
}
function connection(v,map){
 need(v&&typeof v==='object'&&!Array.isArray(v),'Original member connection required');
 need(Object.keys(v).every(k=>['device_id','agent_id','employee_id','folder_id','identity_fingerprint','workspace_id'].includes(k)),'Unknown member metadata requires review');
 const r=map.get(v.device_id);need(r&&r.fingerprint===v.identity_fingerprint,'Unmapped or changed original member identity');
 need(typeof v.folder_id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v.folder_id),'Original member folder required');
 need(!(Object.hasOwn(v,'agent_id')&&Object.hasOwn(v,'employee_id')),'Ambiguous original member ownership');
 const old=v.agent_id??v.employee_id;need(old==='root-agent'||old===r.employeeId,'Unexpected original member employee');
 need(!Object.hasOwn(v,'workspace_id'),'Original workspace metadata requires separately reviewed team migration');
 return {device_id:v.device_id,employee_id:r.employeeId,folder_id:v.folder_id,identity_fingerprint:v.identity_fingerprint};
}
function record(v,{profile,folderId,deviceId,employeeId},map){
 need(v?.version===1&&v.profile===profile&&v.folder?.id===folderId&&v.folder.enabled===false,'Original paused folder/profile required');
 need(v.employeeId==='root-agent'||v.employeeId===employeeId,'Unexpected folder namespace owner');
 const s=v.scope;need(s&&s.deviceId===deviceId&&typeof s.ownerId==='string'&&s.ownerId,'Original folder device/account owner required');
 need((s.agentId??s.employeeId)===v.employeeId&&(!s.agentId||!s.employeeId||s.agentId===s.employeeId),'Conflicting original folder scope');
 need(map.get(deviceId)?.employeeId===employeeId,'Installed local identity differs from map');
 need(Object.keys(s).every(k=>['employeeId','agentId','deviceId','ownerId','workspaceId'].includes(k)),'Unknown original scope requires review');
 need(!Object.hasOwn(s,'workspaceId'),'Original workspace metadata requires separately reviewed team migration');
 const result={...v,employeeId,scope:{employeeId,deviceId,ownerId:s.ownerId},folder:{...v.folder}};
 if(v.folder.source)result.folder.source=connection(v.folder.source,map);
 return result;
}
function document(bytes,map){
 let doc=A.load(new Uint8Array(bytes),{actor:hash(Buffer.concat([Buffer.from('aglit-sync-employee-uuid-v1\0'),bytes])).slice(0,32)});
 const changes=A.getAllChanges(doc),updates=new Map(),remove=[];
 const canonical=v=>JSON.stringify(Object.keys(v).sort().map(k=>[k,v[k]]));
 for(const [oldKey,value] of Object.entries(doc.members)){
  const versions=Object.values(A.getConflicts(doc.members,oldKey)||{value});
  const normalized=versions.map(v=>{
   need(v instanceof Uint8Array&&v.length<=4096,'Original member register required');
   const old=JSON.parse(Buffer.from(v).toString('utf8'));
   need(key([old.device_id,old.agent_id??old.employee_id,old.folder_id])===oldKey,'Original member key binding changed');
   return connection(old,map);
  });
  need(new Set(normalized.map(canonical)).size===1,'Divergent original membership registers');
  const next=normalized[0],newKey=key([next.device_id,next.employee_id,next.folder_id]),encoded=Buffer.from(JSON.stringify(next));
  need(!updates.has(newKey)||Buffer.from(updates.get(newKey)).equals(encoded),'Colliding migrated member identities');
  updates.set(newKey,new Uint8Array(encoded));if(oldKey!==newKey)remove.push(oldKey);
 }
 const beforeFiles=hash(Buffer.from(JSON.stringify(doc.files))),beforeBlocks=hash(Buffer.from(JSON.stringify(doc.blocks)));
 if(remove.length||[...updates].some(([k,v])=>!doc.members[k]||!Buffer.from(doc.members[k]).equals(Buffer.from(v))))
  doc=A.change(doc,{time:0,message:'Migrate verified installed employee UUID membership'},draft=>{
   for(const old of remove)delete draft.members[old];for(const [k,v]of updates)draft.members[k]=v;
  });
 const after=new Set(A.getAllChanges(doc).map(hash));
 need(changes.every(c=>after.has(hash(c))),'Original causal history changed');
 need(hash(Buffer.from(JSON.stringify(doc.files)))===beforeFiles&&hash(Buffer.from(JSON.stringify(doc.blocks)))===beforeBlocks,'Original file/block state changed');
 return {bytes:Buffer.from(A.save(doc)),members:updates.size,beforeChanges:changes.length,afterChanges:A.getAllChanges(doc).length};
}
module.exports={identities,connection,record,document};
