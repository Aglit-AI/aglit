'use strict';
// Pure count-only policy. No filesystem, publication, retirement or CLI effects.
const crypto=require('node:crypto');
const {fields,assetNames}=require('./github-package-contract.cjs');
const schema=require('./windows-inactive-publication-retention.schema.json');
const bindingSchema=require('./package-publication-windows-retirement.schema.json');
const LEAF='inactive-retained.json',SOURCE=schema.properties.sourceRevision.const;
const SEALED=schema.$defs.sealedFailedOwner,SEALED_SOURCE=SEALED.properties.sourceRevision.const;
const sealedNames=r=>[...assetNames(r.releaseVersion,'win',r.packageName),'latest.yml','github-release-win.json'];
const TOOLING=['package-publication-stage.cjs','clone-package-publication-asset.py','github-package-release.cjs','pipeline-output-volume.py','package-receipt-files.cjs','package-publication-owner.cjs','package-publication-owner.schema.json','package-publication-windows-owner.ps1','package-native-publication.schema.json','package-publication-windows-retirement.cjs','package-publication-windows-retirement.schema.json','package-publication-windows-retirement.ps1','README-package-publication-windows-retirement.md'];
const OP_KEYS=['kind','version','id','packageName','platform','releaseVersion','requestedSource','sourceRoot','sourceRevision','sourceIdentity','tooling','device','owner','originalDirectory','originalAssets','workspace','output','reservedBytes','state','createdAt','nativeChildren','nativeDescendantClosureVerified','workspaceIdentity','outputIdentity','windowsRetirement'];
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),json=v=>Buffer.from(JSON.stringify(v)+'\n'),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function preseal(r){
 try{return same(Object.keys(r).sort(),OP_KEYS.slice().sort())&&r.kind==='aglit-package-publication-stage-v1'&&r.version===1&&r.platform==='win'&&r.state==='attention'&&r.sourceRevision===SOURCE&&r.requestedSource===SOURCE&&r.nativeDescendantClosureVerified===false&&Array.isArray(r.nativeChildren)&&r.nativeChildren.length===0&&r.device===null&&same(Object.keys(r.owner).sort(),['birth','parentPid','pid','uid'])&&r.owner.birth===null&&r.owner.uid===null&&fields(r.windowsRetirement,bindingSchema)&&r.windowsRetirement.stageId===r.id&&r.windowsRetirement.sourceRevision===SOURCE&&r.windowsRetirement.profile.ownerPid===r.owner.pid&&same(Object.keys(r.tooling).sort(),TOOLING.slice().sort())&&Object.values(r.tooling).every(v=>/^[a-f0-9]{64}$/.test(v))&&Array.isArray(r.originalAssets)&&r.originalAssets.length===3&&same(r.originalAssets.map(v=>v.name),assetNames(r.releaseVersion,'win',r.packageName))&&r.originalAssets.every(v=>same(Object.keys(v).sort(),['name','sha256','size'])&&Number.isSafeInteger(v.size)&&v.size>0&&v.size<=2147483648&&/^[a-f0-9]{64}$/.test(v.sha256))&&r.reservedBytes===r.originalAssets.reduce((n,v)=>n+v.size,65536);}catch{return false;}
}
function sealedFailedOwner(r){
 try{
  if(!same(Object.keys(r).sort(),OP_KEYS.concat(['assets','outputFiles']).sort())||r.kind!=='aglit-package-publication-stage-v1'||r.version!==1||r.platform!=='win'||r.packageName!=='desktop-app'||r.state!=='attention'||r.sourceRevision!==SEALED_SOURCE||r.requestedSource!==SEALED_SOURCE||r.device!==null||r.nativeDescendantClosureVerified!==false)return false;
  if(!same(Object.keys(r.owner).sort(),['birth','parentPid','pid','uid'])||r.owner.birth!==null||r.owner.uid!==null||!Number.isSafeInteger(r.owner.pid)||r.owner.pid<2||!Number.isSafeInteger(r.owner.parentPid)||r.owner.parentPid<2)return false;
  if(!Array.isArray(r.nativeChildren)||r.nativeChildren.length!==1)return false;
  const child=r.nativeChildren[0];if(!same(Object.keys(child).sort(),['error','groupAbsent','isolatedProcessGroup','pid','signal','status'])||!Number.isSafeInteger(child.pid)||child.pid<2||child.status!==1||child.signal!==null||child.error!==false||child.isolatedProcessGroup!==false||child.groupAbsent!==false)return false;
  if(!fields(r.windowsRetirement,bindingSchema)||r.windowsRetirement.stageId!==r.id||r.windowsRetirement.sourceRevision!==SEALED_SOURCE||r.windowsRetirement.profile.ownerPid!==r.owner.pid||!same(Object.keys(r.tooling).sort(),TOOLING.concat(['windows-inactive-publication-retention.cjs','windows-inactive-publication-retention.schema.json']).sort())||!Object.values(r.tooling).every(v=>/^[a-f0-9]{64}$/.test(v))||r.tooling['package-publication-owner.cjs']!=='962546acb2eb83d995903818457657d74405702fcd13746ddce90b218360032c')return false;
  if(!Array.isArray(r.assets)||r.assets.length!==5||!same(r.assets.map(v=>v.name),sealedNames(r))||!r.assets.every(v=>same(Object.keys(v).sort(),['name','sha256','size'])&&Number.isSafeInteger(v.size)&&v.size>0&&v.size<=2147483648&&/^[a-f0-9]{64}$/.test(v.sha256))||!same(r.originalAssets,r.assets.slice(0,3)))return false;
  if(!Array.isArray(r.outputFiles)||r.outputFiles.length!==5||!same(r.outputFiles.map(({name,size,sha256})=>({name,size,sha256})),r.assets)||!r.outputFiles.every(v=>same(Object.keys(v).sort(),['identity','name','sha256','size'])&&Array.isArray(v.identity)&&v.identity.length===10&&v.identity.every(s=>typeof s==='string'&&/^-?[0-9]{1,30}$/.test(s))))return false;
  return r.assets.slice(3).every(v=>v.size<=65536)&&r.reservedBytes===r.originalAssets.reduce((n,v)=>n+v.size,65536);
 }catch{return false;}
}
function receiptSchema(value){return value?.policy===SEALED.properties.policy.const?{...schema,required:schema.required.concat('sealed'),properties:{...schema.properties,...SEALED.properties}}:schema;}
function qualified(bytes,operation,id){
 try{
  if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>65536||!Buffer.isBuffer(operation)||operation.length<1||operation.length>65536)return false;
  const p=JSON.parse(bytes),r=JSON.parse(operation),sealed=sealedFailedOwner(r);if(!fields(p,receiptSchema(p))||!(sealed||preseal(r))||r.id!==id||!json(r).equals(operation)||!json(p).equals(bytes)||sealed!==(p.policy===SEALED.properties.policy.const))return false;
  if(sealed&&(!same(p.sealed.metadata.map(({name,size,sha256})=>({name,size,sha256})),r.assets.slice(3))||new Set(p.sealed.metadata.map(v=>v.name)).size!==2))return false;
  const b=r.windowsRetirement.profile;
  return p.stageId===id&&p.operationSha256===hash(operation)&&p.nativeBindingSha256===hash(json(r.windowsRetirement))&&p.sourceRevision===r.sourceRevision&&p.reservedBytes===r.reservedBytes&&same(p.originalOwner,{pid:b.ownerPid,birth:b.ownerBirth,sid:b.ownerSid,hardwareUuid:b.hardwareUuid,volume:b.volume})&&same(p.directories,{source:b.sourceIdentity,original:b.originalIdentity,workspace:b.workspaceIdentity,output:b.outputIdentity})&&same(p.assets.map(({name,size,sha256})=>({name,size,sha256})),r.originalAssets)&&p.assets.every(v=>v.originalIdentity!==v.copiedIdentity);
 }catch{return false;}
}
module.exports={LEAF,SOURCE,SEALED_SOURCE,preseal,sealedFailedOwner,receiptSchema,qualified};
