'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const files=require('./package-receipt-files.cjs'),schema=require('./package-output-slots.schema.json');
const MAX=4,UUID=/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function suffix(packageName,index){files.need(['desktop-app','host-app'].includes(packageName)&&Number.isInteger(index)&&index>=0&&index<MAX,'Closed package slot required');const h=crypto.createHash('sha256').update('aglit-native-package-slot-v1:'+packageName+':mac:'+index).digest('hex');return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20,32);}
const claimPath=(parent,packageName,index)=>path.join(parent,'.'+packageName+'-slot-'+index);
function validate(value){files.need(value&&Object.keys(value).sort().join(',')===schema.required.slice().sort().join(',')&&value.kind===schema.properties.kind.const&&value.version===1&&Number.isInteger(value.index)&&value.index>=0&&value.index<MAX&&typeof value.id==='string'&&UUID.test(value.id)&&Number.isSafeInteger(value.ownerPid)&&value.ownerPid>1,'Original package slot reservation required');for(const k of ['capsule','sourceRoot','payloadRoot'])files.need(typeof value[k]==='string'&&path.isAbsolute(value[k])&&path.normalize(value[k])===value[k]&&value[k].length<=4096,'Canonical slot path required');return value;}
function assert(a){
 const s=validate(a.slot);files.need(s.id===a.id&&s.capsule===a.capsule&&s.sourceRoot===a.sourceRoot&&s.payloadRoot===a.payloadRoot&&a.outputSuffix===suffix(a.packageName,s.index)&&a.payloadRoot===path.join(a.parent,'github-build-'+a.outputSuffix),'Fixed native slot allocation differs');
 const held=files.read(path.join(claimPath(a.parent,a.packageName,s.index),'owner.json'));files.need(held&&JSON.stringify(JSON.parse(held.bytes))===JSON.stringify(s),'Original slot claim changed');return held;
}
function dropOwnClaim(claim,slot,created,ownerWritten){
 files.directory(claim,true);const current=fs.lstatSync(claim);files.need(current.dev===created.dev&&current.ino===created.ino&&fs.readdirSync(claim).every(name=>name==='owner.json'),'Own slot claim namespace changed');
 const owner=path.join(claim,'owner.json');if(fs.existsSync(owner)){
  if(ownerWritten){const held=files.read(owner);files.need(held&&JSON.stringify(JSON.parse(held.bytes))===JSON.stringify(slot),'Own slot claim changed');}
  else{const named=fs.lstatSync(owner);files.need(named.isFile()&&!named.isSymbolicLink()&&named.nlink===1&&named.uid===process.getuid()&&!(named.mode&0o077),'Partial own slot record changed');}
  fs.unlinkSync(owner);
 }fs.rmdirSync(claim);files.syncDirectory(path.dirname(claim));
}
function reserve({parent,packageName,id,capsule,sourceRoot,canReuse,inventory}){
 files.need(typeof id==='string'&&UUID.test(id)&&typeof canReuse==='function'&&typeof inventory==='function','Original native slot request required');fs.mkdirSync(parent,{recursive:true,mode:0o700});files.directory(parent,true);
 const baseline=inventory();files.need(baseline&&Number.isSafeInteger(baseline.fixedCount)&&baseline.fixedCount>=0&&baseline.fixedCount<=MAX&&Number.isSafeInteger(baseline.legacyCount)&&baseline.legacyCount>=0,'Native output inventory unavailable');
 files.exclusive(path.join(capsule,'native-output-legacy-baseline.json'),JSON.stringify({kind:'aglit-native-output-legacy-baseline-v1',...baseline,legacyRetirementClaim:false,observedAt:Date.now()})+'\n');
 // Independent atomic per-slot claims: a stopped producer protects its slot,
 // never a global gate or the other three slots. No UUID overflow is allowed.
 for(let index=0;index<MAX;index++){
  const outputSuffix=suffix(packageName,index),payloadRoot=path.join(parent,'github-build-'+outputSuffix),claim=claimPath(parent,packageName,index);
  try{files.exclusiveDirectory(claim);}catch(error){if(error.code==='EEXIST')continue;throw error;}
  const slot={kind:'aglit-package-output-slot-v1',version:1,index,id,capsule,sourceRoot,payloadRoot,ownerPid:process.pid};const created=fs.lstatSync(claim);let accepted=false,ownerWritten=false;
  try{
   validate(slot);files.exclusive(path.join(claim,'owner.json'),JSON.stringify(slot)+'\n');ownerWritten=true;
   if(fs.existsSync(payloadRoot)&&!canReuse(payloadRoot))continue;
   accepted=true;return {outputSuffix,slot};
  }finally{if(!accepted)dropOwnClaim(claim,slot,created,ownerWritten);}
 }
 throw Object.assign(Error('Native package output slots are occupied; preserve current, rollback, pending and active outputs'),{capacityReason:'output-slots'});
}
function release(a){if(!a.slot)return;const held=assert(a);files.need(a.slot.ownerPid===process.pid,'Only original producer releases its slot claim');const claim=claimPath(a.parent,a.packageName,a.slot.index);files.unchanged(path.join(claim,'owner.json'),held);files.need(fs.readdirSync(claim).join(',')==='owner.json','Slot claim namespace changed');fs.unlinkSync(path.join(claim,'owner.json'));fs.rmdirSync(claim);files.syncDirectory(a.parent);}
module.exports={reserve,assert,release,suffix,validate,MAX};
