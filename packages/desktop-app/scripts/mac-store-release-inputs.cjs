'use strict';
// Canonical private Store descriptor/profile admission, shared by the producer
// and the same-source/new-native-input successor. No build or Store mutation.
const fs=require('node:fs'),path=require('node:path');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const schema=require('../schema/mac-app-store-release.schema.json');
const need=value=>{if(!value)throw Error('Pinned Mac App Store release inputs or original distribution build unavailable');};
function parseRelease(value){
 const closed=(item,keys)=>need(item&&typeof item==='object'&&!Array.isArray(item)&&Object.keys(item).sort().join(',')===keys.slice().sort().join(','));
 const canonical=file=>need(typeof file==='string'&&file.length<=4096&&path.isAbsolute(file)&&path.resolve(file)===file&&!/[\x00-\x1f\x7f]/.test(file));
 closed(value,schema.required);need(value.kind===schema.properties.kind.const&&typeof value.marketingVersion==='string'&&new RegExp(schema.properties.marketingVersion.pattern).test(value.marketingVersion)&&value.marketingVersion.split('.').every(n=>Number(n)<=65535)&&typeof value.buildNumber==='string'&&new RegExp(schema.properties.buildNumber.pattern).test(value.buildNumber)&&typeof value.installerIdentity==='string'&&new RegExp(schema.properties.installerIdentity.pattern).test(value.installerIdentity));
 closed(value.profile,['path','sha256']);canonical(value.profile.path);need(typeof value.profile.sha256==='string'&&/^[a-f0-9]{64}$/.test(value.profile.sha256));canonical(value.nodeHeaders);
 closed(value.appStoreConnect,['issuerId','keyId','keyPath']);const c=value.appStoreConnect;
 need(typeof c.issuerId==='string'&&/^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/.test(c.issuerId)&&typeof c.keyId==='string'&&/^[A-Z0-9]{10}$/.test(c.keyId));canonical(c.keyPath);need(path.basename(c.keyPath)==='AuthKey_'+c.keyId+'.p8');
 return value;
}
const profileStamp=s=>[s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink,s.size,s.birthtimeNs,s.mtimeNs,s.ctimeNs].map(String).join(':');
function readProfile(pin){
 const before=fs.lstatSync(pin.path,{bigint:true}),bytes=require('../../../scripts/deploy/pipeline-operator-config.cjs').readOperatorFile(pin.path,{bound:true,optional:false,maximumBytes:1048576});
 need(files.hash(bytes)===pin.sha256&&profileStamp(before)===profileStamp(fs.lstatSync(pin.path,{bigint:true})));
 return {bytes,stamp:profileStamp(before)};
}
function unchangedProfile(pin,original){const current=readProfile(pin);need(current.stamp===original.stamp&&current.bytes.equals(original.bytes));}
function readMacStoreRelease(sourceRoot,{baseOnly=false}={}){
 const {operatorConfigurationRoots,readOperatorFile}=require('../../../scripts/deploy/pipeline-operator-config.cjs');
 const {operatorPackageRoot}=operatorConfigurationRoots({sourceRoot,packagePath:'packages/host-app'});
 const file=path.join(operatorPackageRoot,'mac-store-release.json');
 const bytes=readOperatorFile(file,{bound:true,optional:false,maximumBytes:65536});
 const original=files.read(file);
 if(!original?.bytes.equals(bytes))throw Error('Mac App Store operator release configuration changed');
 const value=parseRelease(JSON.parse(bytes));
 if(!fs.existsSync(value.appStoreConnect.keyPath)){
  const stored=require('../../../scripts/deploy/app-store-connect-credential.cjs').storedAppStoreCredential('6754395814');
  if(stored&&stored.keyId===value.appStoreConnect.keyId&&stored.issuerId===value.appStoreConnect.issuerId){
   const pem=Buffer.from(stored.privateKey);
   try{require('../../../scripts/dev/deployer-file-secrets.cjs').materializePrivateFile(value.appStoreConnect.keyPath,pem);}
   finally{pem.fill(0);}
  }
 }
 const base={pin:{path:file,sha256:original.sha256},original,value};
 return baseOnly?base:require('./mac-store-release-allocation.cjs').readSaved(sourceRoot,base)??base;
}
module.exports={parseRelease,readMacStoreRelease,readProfile,unchangedProfile};
