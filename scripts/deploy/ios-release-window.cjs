'use strict';
// Read-only App Store admission. Mutations belong to the exact-build submitter,
// after replacement processing and an explicit older-pending-version plan.
const crypto=require('node:crypto');
const appId='6754395814',base='https://api.appstoreconnect.apple.com/v1';
const id=value=>typeof value==='string'&&/^[A-Za-z0-9-]{1,100}$/.test(value);
const released=new Set(['READY_FOR_DISTRIBUTION','READY_FOR_SALE','REPLACED_WITH_NEW_VERSION','DEVELOPER_REMOVED_FROM_SALE','REMOVED_FROM_SALE']);
const unfinished=new Set(['PREPARE_FOR_SUBMISSION','READY_FOR_REVIEW','DEVELOPER_REJECTED','WAITING_FOR_REVIEW','IN_REVIEW','REJECTED','METADATA_REJECTED','INVALID_BINARY','ACCEPTED','PENDING_DEVELOPER_RELEASE','PENDING_APPLE_RELEASE','PROCESSING_FOR_DISTRIBUTION','PROCESSING_FOR_APP_STORE','PREORDER_READY_FOR_SALE','WAITING_FOR_EXPORT_COMPLIANCE','PENDING_CONTRACT']);
const submitted=new Set(['WAITING_FOR_REVIEW','IN_REVIEW','ACCEPTED','PENDING_DEVELOPER_RELEASE','PENDING_APPLE_RELEASE','PROCESSING_FOR_DISTRIBUTION','PROCESSING_FOR_APP_STORE','READY_FOR_DISTRIBUTION','READY_FOR_SALE']);
const editable=new Set(['PREPARE_FOR_SUBMISSION','DEVELOPER_REJECTED','REJECTED','METADATA_REJECTED','INVALID_BINARY']);
const need=value=>{if(!value)throw Error('App Store release eligibility unavailable');};
function compare(left,right){
 const parts=value=>{need(typeof value==='string'&&/^\d+(?:\.\d+){0,2}$/.test(value));const numbers=value.split('.').map(Number);need(numbers.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=65535));while(numbers.length<3)numbers.push(0);return numbers;};
 const a=parts(left),b=parts(right);for(let i=0;i<3;i++)if(a[i]!==b[i])return a[i]>b[i]?1:-1;return 0;
}
function createReadOnlyClient(config){
 need(String(config.appId)===appId&&typeof config.issuerId==='string'&&typeof config.keyId==='string'&&config.privateKey);
 const now=Math.floor(Date.now()/1000),encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
 const unsigned=encode({alg:'ES256',kid:config.keyId,typ:'JWT'})+'.'+encode({iss:config.issuerId,iat:now,exp:now+300,aud:'appstoreconnect-v1'});
 const token=unsigned+'.'+crypto.sign('sha256',Buffer.from(unsigned),{key:config.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
 const deadline=Date.now()+60000;
 return async route=>{
  const url=new URL(route,base+'/');
  need(url.origin==='https://api.appstoreconnect.apple.com'&&!url.username&&!url.password&&!url.hash&&
    (url.pathname==='/v1/apps/'+appId+'/appStoreVersions'||/^\/v1\/appStoreVersions\/[A-Za-z0-9-]{1,100}\/build$/.test(url.pathname)||/^\/v1\/builds\/[A-Za-z0-9-]{1,100}\/preReleaseVersion$/.test(url.pathname))&&Date.now()<deadline);
  const response=await fetch(url,{method:'GET',headers:{Authorization:'Bearer '+token,'Cache-Control':'no-store'},redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(Math.min(12000,deadline-Date.now()))});
  need(response.ok&&response.body);const reader=response.body.getReader(),chunks=[];let size=0;
  try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;need(size<=1048576);chunks.push(Buffer.from(part.value));}}finally{await reader.cancel().catch(()=>{});}
  let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Error('App Store release eligibility unavailable');}
  return value;
 };
}
async function readReleaseWindow(request,selected,editableVersionId){
 need(typeof request==='function');
 if(selected)need(Object.keys(selected).sort().join(',')==='build,version'&&typeof selected.build==='string'&&/^[1-9][0-9]*$/.test(selected.build));
 if(selected){need(/^\d+\.\d+\.\d+$/.test(selected.version||''));compare(selected.version,selected.version);}
 if(editableVersionId!==undefined)need(selected&&id(editableVersionId));
 let next=base+'/apps/'+appId+'/appStoreVersions?'+new URLSearchParams({'filter[platform]':'IOS','fields[appStoreVersions]':'versionString,appStoreState,appVersionState,platform',limit:'200'}),versions=[];
 for(let page=0;next;page++){
  need(page<10);const url=new URL(next);need(url.origin==='https://api.appstoreconnect.apple.com'&&url.pathname==='/v1/apps/'+appId+'/appStoreVersions'&&!url.username&&!url.password&&!url.hash);
  const result=await request(url.href);need(Array.isArray(result?.data)&&result.data.length<=200);
  versions.push(...result.data);next=result.links?.next||null;need(next===null||typeof next==='string');
 }
 const seen=new Set();let baseline=null,target=null;const active=[];
 for(const version of versions){
  const a=version?.attributes;need(version?.type==='appStoreVersions'&&id(version.id)&&!seen.has(version.id)&&a?.platform==='IOS');seen.add(version.id);
  compare(a.versionString,a.versionString);const state=a.appVersionState??a.appStoreState;
  need(released.has(state)||unfinished.has(state));
  const value={id:version.id,version:a.versionString,state};
  if(released.has(state)){if(!baseline||compare(value.version,baseline.version)>0)baseline=value;}else active.push(value);
  if(selected&&compare(value.version,selected.version)===0){need(!target);target=value;}
 }
 // Same selected submitted build is an exact idempotent observation, including
 // its eventual distribution. A global latest-version badge is insufficient.
 if(target&&submitted.has(target.state)&&active.every(value=>value.id===target.id)){
  const build=(await request(base+'/appStoreVersions/'+target.id+'/build')).data;
  need(build?.type==='builds'&&id(build.id)&&typeof build.attributes?.version==='string');
  if(build.attributes.version===selected.build)return {eligible:true,selected:true,versionId:target.id,buildId:build.id,state:target.state,baseline};
 }
 if(target&&(editableVersionId===undefined||target.id===editableVersionId)&&editable.has(target.state)&&active.every(value=>value.id===target.id)&&(!baseline||compare(selected.version,baseline.version)>0)){
  const build=(await request(base+'/appStoreVersions/'+target.id+'/build')).data;
  // Renaming the editable release slot does not change its attached build's
  // original marketing-version train. Build numbers are ordered within a train.
  need(build===null||build?.type==='builds'&&id(build.id)&&/^[1-9][0-9]*$/.test(build.attributes?.version||''));
  if(build){
   const train=(await request(base+'/builds/'+build.id+'/preReleaseVersion')).data;
   need(train?.type==='preReleaseVersions'&&id(train.id));
   const order=compare(train.attributes?.version,selected.version);
   need(order<0||order===0&&BigInt(build.attributes.version)<=BigInt(selected.build));
  }
  return {eligible:true,selected:false,editableVersionId:target.id,buildId:build?.id??null,baseline};
 }
 if(active.length)return {eligible:false,reason:'existing-app-store-version',baseline,pending:active};
 if(selected&&baseline&&compare(selected.version,baseline.version)<=0)return {eligible:false,reason:'app-store-version-ahead',baseline};
 return {eligible:true,selected:false,baseline};
}
module.exports={createReadOnlyClient,readReleaseWindow,compareVersion:compare};
