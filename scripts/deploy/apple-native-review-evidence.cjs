'use strict';
// Operator-reviewed native captures, bound to one uploaded binary. This check
// admits evidence; it does not infer UI correctness from image bytes.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const files=require('./package-receipt-files.cjs');
const releasePolicy=require('../../packages/host-setup-shared/src/billing/release-policy.json');
const need=(ok,message)=>{if(!ok)throw Error(message);};
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys.split(',').sort().join(',');
const SHA=/^[a-f0-9]{64}$/,ID=/^[A-Za-z0-9-]{1,100}$/;
async function admitNativeReviewEvidence(binding){
 need(exact(binding,'appId,bundleId,source,version,build,buildId,artifactSha256,uploadedAt')&&binding.appId==='6754395814'&&binding.bundleId==='ai.aglit.mobile'&&/^[a-f0-9]{40}$/.test(binding.source)&&/^\d+\.\d+\.\d+$/.test(binding.version)&&/^[1-9][0-9]*$/.test(binding.build)&&ID.test(binding.buildId)&&SHA.test(binding.artifactSha256)&&Number.isSafeInteger(binding.uploadedAt)&&binding.uploadedAt>0,'Exact uploaded iOS binary required for native review evidence');
 const root=path.join(os.homedir(),'.aglit-ai/pipelines/release-artifacts/.app-review-evidence',binding.appId,binding.buildId);
 const file=path.join(root,'review.json');
 let original;
 try{files.directory(root,true);original=files.read(file);}catch{throw Error(releasePolicy.paidAccessEnabled?'App Review held: capture and inspect this uploaded binary\'s native welcome → plans → back flow and recording first':'App Review held: capture and inspect this uploaded free binary\'s native startup, usable app, settings and recording first');}
 need(original,'App Review held: this uploaded binary has no native review evidence');
 const value=JSON.parse(original.bytes);
 const kind=releasePolicy.paidAccessEnabled?'aglit-operator-reviewed-native-purchase-flow-v1':'aglit-operator-reviewed-native-free-flow-v1';
 need(exact(value,'kind,version,binding,capturedAt,assets')&&value.kind===kind&&value.version===1&&original.bytes.equals(Buffer.from(JSON.stringify(value)+'\n'))&&JSON.stringify(value.binding)===JSON.stringify(binding)&&Number.isSafeInteger(value.capturedAt)&&value.capturedAt>=binding.uploadedAt&&value.capturedAt<=Date.now(),'App Review held: native evidence belongs to another source/binary, release policy or capture');
 const roles=releasePolicy.paidAccessEnabled?['welcome','plans','back','recording']:['startup','app','settings','recording'];
 need(Array.isArray(value.assets)&&value.assets.length===roles.length&&value.assets.every((asset,index)=>exact(asset,'role,name,size,sha256,mime')&&asset.role===roles[index]&&typeof asset.name==='string'&&path.basename(asset.name)===asset.name&&/^[a-z0-9][a-z0-9_-]{0,80}\.(?:png|jpg|mp4|mov)$/.test(asset.name)&&Number.isSafeInteger(asset.size)&&asset.size>16&&asset.size<=(asset.role==='recording'?512:32)*1024**2&&SHA.test(asset.sha256))&&new Set(value.assets.map(asset=>asset.name)).size===roles.length,'Four original native flow assets required');
 const held=await files.holdAssets(root,value.assets.map(asset=>asset.name),512*1024**2);
 try{
  for(const [index,asset] of value.assets.entries()){
   const actual=held.assets[index];need(actual.name===asset.name&&actual.size===asset.size&&actual.sha256===asset.sha256,'Native review asset changed');
   const fd=fs.openSync(path.join(root,asset.name),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),header=Buffer.alloc(16);
   try{need(fs.readSync(fd,header,0,header.length,0)===header.length,'Native review asset header unavailable');}finally{fs.closeSync(fd);}
   held.assertUnchanged();
   if(asset.role==='recording')need((asset.mime==='video/mp4'&&asset.name.endsWith('.mp4')||asset.mime==='video/quicktime'&&asset.name.endsWith('.mov'))&&header.subarray(4,8).toString('ascii')==='ftyp','Native recording format differs from its metadata');
   else need(asset.mime==='image/png'&&asset.name.endsWith('.png')&&header.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||asset.mime==='image/jpeg'&&asset.name.endsWith('.jpg')&&header[0]===255&&header[1]===216&&header[2]===255,'Native screenshot format differs from its metadata');
  }
  files.unchanged(file,original);held.assertUnchanged();
  return {evidence:file,sha256:original.sha256,binding};
 }finally{held.close();}
}
module.exports={admitNativeReviewEvidence};
