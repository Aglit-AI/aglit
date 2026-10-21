'use strict';
// Pure count-only policy. No filesystem, publication, retirement or CLI effects.
const crypto=require('node:crypto');
const {fields,assetNames}=require('./github-package-contract.cjs');
const schema=require('./windows-inactive-publication-retention.schema.json');
const bindingSchema=require('./package-publication-windows-retirement.schema.json');
const LEAF='inactive-retained.json',SOURCE=schema.properties.sourceRevision.const;
const TOOLING=['package-publication-stage.cjs','clone-package-publication-asset.py','github-package-release.cjs','pipeline-output-volume.py','package-receipt-files.cjs','package-publication-owner.cjs','package-publication-owner.schema.json','package-publication-windows-owner.ps1','package-native-publication.schema.json','package-publication-windows-retirement.cjs','package-publication-windows-retirement.schema.json','package-publication-windows-retirement.ps1','README-package-publication-windows-retirement.md'];
const OP_KEYS=['kind','version','id','packageName','platform','releaseVersion','requestedSource','sourceRoot','sourceRevision','sourceIdentity','tooling','device','owner','originalDirectory','originalAssets','workspace','output','reservedBytes','state','createdAt','nativeChildren','nativeDescendantClosureVerified','workspaceIdentity','outputIdentity','windowsRetirement'];
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),json=v=>Buffer.from(JSON.stringify(v)+'\n'),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function preseal(r){
 try{return same(Object.keys(r).sort(),OP_KEYS.slice().sort())&&r.kind==='aglit-package-publication-stage-v1'&&r.version===1&&r.platform==='win'&&r.state==='attention'&&r.sourceRevision===SOURCE&&r.requestedSource===SOURCE&&r.nativeDescendantClosureVerified===false&&Array.isArray(r.nativeChildren)&&r.nativeChildren.length===0&&r.device===null&&same(Object.keys(r.owner).sort(),['birth','parentPid','pid','uid'])&&r.owner.birth===null&&r.owner.uid===null&&fields(r.windowsRetirement,bindingSchema)&&r.windowsRetirement.stageId===r.id&&r.windowsRetirement.sourceRevision===SOURCE&&r.windowsRetirement.profile.ownerPid===r.owner.pid&&same(Object.keys(r.tooling).sort(),TOOLING.slice().sort())&&Object.values(r.tooling).every(v=>/^[a-f0-9]{64}$/.test(v))&&Array.isArray(r.originalAssets)&&r.originalAssets.length===3&&same(r.originalAssets.map(v=>v.name),assetNames(r.releaseVersion,'win',r.packageName))&&r.originalAssets.every(v=>same(Object.keys(v).sort(),['name','sha256','size'])&&Number.isSafeInteger(v.size)&&v.size>0&&v.size<=2147483648&&/^[a-f0-9]{64}$/.test(v.sha256))&&r.reservedBytes===r.originalAssets.reduce((n,v)=>n+v.size,65536);}catch{return false;}
}
function qualified(bytes,operation,id){
 try{
  if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>65536||!Buffer.isBuffer(operation)||operation.length<1||operation.length>65536)return false;
  const p=JSON.parse(bytes),r=JSON.parse(operation);if(!fields(p,schema)||!preseal(r)||r.id!==id||!json(r).equals(operation)||!json(p).equals(bytes))return false;
  const b=r.windowsRetirement.profile;
  return p.stageId===id&&p.operationSha256===hash(operation)&&p.nativeBindingSha256===hash(json(r.windowsRetirement))&&p.sourceRevision===r.sourceRevision&&p.reservedBytes===r.reservedBytes&&same(p.originalOwner,{pid:b.ownerPid,birth:b.ownerBirth,sid:b.ownerSid,hardwareUuid:b.hardwareUuid,volume:b.volume})&&same(p.directories,{source:b.sourceIdentity,original:b.originalIdentity,workspace:b.workspaceIdentity,output:b.outputIdentity})&&same(p.assets.map(({name,size,sha256})=>({name,size,sha256})),r.originalAssets)&&p.assets.every(v=>v.originalIdentity!==v.copiedIdentity);
 }catch{return false;}
}
module.exports={LEAF,SOURCE,preseal,qualified};
