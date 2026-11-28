'use strict';
// Build-time resource preparation only. The actual signed MAS development app
// independently admits its signature, exact profile and these immutable bytes.
const fs=require('node:fs'),path=require('node:path');
const native=require('../../../scripts/deploy/customer-mac-native-guest.cjs');
const {appInfo}=require('./local-packaged-customer-guest.cjs');
const schema=require('../../host-setup-shared/src/contracts/customer-development-guest-baseline.schema.json');
const need=value=>{if(!value)throw Error('Original local signed guest development resources required');};
function prepare(options){
 need(options&&typeof options==='object'&&!Array.isArray(options)&&Object.keys(options).sort().join(',')==='artifactReceipt,developmentProfileId,output');
 need(typeof options.developmentProfileId==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(options.developmentProfileId));
 for(const key of ['artifactReceipt','output'])need(typeof options[key]==='string'&&path.isAbsolute(options[key])&&path.resolve(options[key])===options[key]);
 need(!fs.existsSync(options.output));native.directory(path.dirname(options.output));const receipt=native.held(options.artifactReceipt,16384);let archive;
 try{
  const value=JSON.parse(receipt.bytes);need(value&&Object.keys(value).sort().join(',')==='appPath,archive,baselineFingerprint,bundleId,bytes,kind,publisherTeamId,sha256,sourceCommit,version'&&value.kind==='aglit-local-packaged-customer-guest-artifact-v1');
  const info=appInfo(value.appPath,value.sourceCommit);need(info.fingerprint===value.baselineFingerprint&&info.version===value.version&&value.bundleId==='ai.aglit.desktop'&&value.publisherTeamId==='8DVJD3J343');
  archive=native.hashed(value.archive,2147483648);need(archive.bytes===value.bytes&&archive.sha256===value.sha256&&path.basename(value.archive)==='customer-development-guest-runtime.zip');
  const descriptor={kind:'aglit-local-development-guest-baseline-v1',platform:'darwin',arch:'arm64',sourceCommit:value.sourceCommit,version:value.version,bytes:value.bytes,sha256:value.sha256,publisherTeamId:value.publisherTeamId,bundleId:value.bundleId,baselineFingerprint:value.baselineFingerprint,developmentProfileId:options.developmentProfileId,archiveResource:'customer-development-guest-runtime.zip'};
  need(Object.keys(descriptor).sort().join(',')===schema.required.slice().sort().join(','));
  for(const [key,rule]of Object.entries(schema.properties)){const x=descriptor[key];need((!Object.hasOwn(rule,'const')||x===rule.const)&&(!rule.pattern||new RegExp(rule.pattern).test(x))&&(rule.type!=='integer'||Number.isSafeInteger(x)&&x>=rule.minimum&&x<=rule.maximum));}
  receipt.assertCurrent();archive.assertCurrent();fs.mkdirSync(options.output,{mode:0o700});
  const destination=path.join(options.output,descriptor.archiveResource);fs.copyFileSync(value.archive,destination,fs.constants.COPYFILE_EXCL);fs.chmodSync(destination,0o400);
  const copy=native.hashed(destination,2147483648);try{need(copy.bytes===descriptor.bytes&&copy.sha256===descriptor.sha256);copy.assertCurrent();}finally{copy.close();}
  const file=path.join(options.output,'customer-development-guest-baseline.json'),fd=fs.openSync(file,'wx',0o400);try{fs.writeFileSync(fd,JSON.stringify(descriptor,null,2)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  receipt.assertCurrent();archive.assertCurrent();const directory=fs.openSync(options.output,'r');try{fs.fsyncSync(directory);}finally{fs.closeSync(directory);}
  return{kind:'aglit-local-mac-store-guest-resources-v1',descriptor,resources:[{from:file,to:'customer-development-guest-baseline.json'},{from:destination,to:descriptor.archiveResource}],published:false,installationVerified:false};
 }finally{archive?.close();receipt.close();}
}
module.exports={prepare};

if(require.main===module){try{need(process.argv.length===3);const held=native.held(process.argv[2],16384);let input;try{input=JSON.parse(held.bytes);held.assertCurrent();}finally{held.close();}console.info(JSON.stringify(prepare(input)));}catch{console.error('Local development guest resource preparation stopped');process.exitCode=1;}}
