#!/usr/bin/env node
'use strict';
// Current archive-only baseline. Never creates accounts, signs, launches or publishes.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const native=require('./customer-mac-native-guest.cjs');
const {nativeGuestTree}=require('./package-customer-mac-native-guest.cjs');
const schema=require('./customer-mac-native-guest-archive-input.schema.json');
const {admitCanonicalQueues}=require('../vm/mac/customer-factory-qualification/build-supervision.cjs');
const need=value=>{if(!value)throw Error('Actual native archive-only guest required');};
function parse(value){
 need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===schema.required.slice().sort().join(','));
 for(const [name,rule]of Object.entries(schema.properties)){
  const text=value[name];need(typeof text==='string'&&(!rule.const||text===rule.const)&&(!rule.pattern||new RegExp(rule.pattern).test(text))&&(!rule.minLength||text.length>=rule.minLength)&&(!rule.maxLength||text.length<=rule.maxLength));
 }
 need(value.sourceCommit===value.toolingSourceCommit&&path.isAbsolute(value.appPath)&&path.resolve(value.appPath)===value.appPath);
 need(/^release\/customer-native-guest-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\/mac-arm64\/Aglit AI\.app$/.test(path.relative(native.repo,value.appPath)));
 return value;
}
function writeJson(output,leaf,value,mode=0o400){const file=path.join(output,leaf),fd=fs.openSync(file,'wx',mode);try{fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
async function packageArchive(input){
 native.original();const value=parse(input);native.frozen(value.toolingSourceCommit);admitCanonicalQueues(native.repo);
 native.resources(value.appPath);native.publisher(value.appPath);
 native.command('/usr/bin/codesign',['--verify','--deep','--strict','-R','=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',value.appPath]);
 need(native.command('/usr/libexec/PlistBuddy',['-c','Print :CFBundleIdentifier',path.join(value.appPath,'Contents/Info.plist')])==='ai.aglit.desktop');
 const version=native.command('/usr/libexec/PlistBuddy',['-c','Print :CFBundleShortVersionString',path.join(value.appPath,'Contents/Info.plist')]);
 need(version===require('../../packages/desktop-app/package.json').version);
 const admitted=native.buildArchiveInfo(value.appPath,value.sourceCommit),before=nativeGuestTree(value.appPath,value.sourceCommit);
 const central=path.join(os.userInfo().homedir,'.aglit-ai/purgeable-artifacts');native.directory(central);
 const output=path.join(central,'customer-native-guest-archive-'+value.outputId);need(!fs.existsSync(output));fs.mkdirSync(output,{mode:0o700});
 const archive=path.join(output,path.posix.basename(new URL(value.url).pathname));
 native.command('/usr/bin/ditto',['-c','-k','--sequesterRsrc','--keepParent',value.appPath,archive],1048576,900000);
 need(nativeGuestTree(value.appPath,value.sourceCommit)===before);native.frozen(value.toolingSourceCommit);
 fs.chmodSync(archive,0o400);const sync=fs.openSync(archive,'r');try{fs.fsyncSync(sync);}finally{fs.closeSync(sync);}
 const held=native.hashed(archive,2147483648);
 try{
  let privacy;
  try{privacy=JSON.parse(execFileSync('/usr/bin/python3',[path.join(__dirname,'scan-public-native-guest.py'),archive,'mac',value.sourceCommit],{env:native.environment(),stdio:['ignore','pipe','pipe'],timeout:1800000,maxBuffer:65536}));}
  catch(error){const category=/^Native guest privacy rejected: ([a-z-]{1,64})\s*$/.exec(error?.stderr?.toString()??'')?.[1]??'inspection-incomplete';writeJson(output,'privacy-rejection.json',{kind:'aglit-native-guest-private-privacy-rejection-v1',category},0o600);throw Error('Native archive privacy was not admitted');}
  const privacySchema=require('./public-native-guest-privacy.schema.json');
  need(privacy&&Object.keys(privacy).sort().join(',')===privacySchema.required.slice().sort().join(',')&&privacy.kind===privacySchema.properties.kind.const&&privacy.platform==='mac'&&privacy.sourceCommit===value.sourceCommit&&privacy.archiveBytes===held.bytes&&privacy.archiveSha256===held.sha256);
  held.assertCurrent();need(nativeGuestTree(value.appPath,value.sourceCommit)===before);
  native.publisher(value.appPath);const final=native.buildArchiveInfo(value.appPath,value.sourceCommit);need(final.info.fingerprint===admitted.info.fingerprint);native.frozen(value.toolingSourceCommit);held.assertCurrent();
  const descriptor={kind:'aglit-customer-native-guest-archive-v2',platform:'darwin',arch:'arm64',sourceCommit:value.sourceCommit,version,url:value.url,bytes:held.bytes,sha256:held.sha256,publisherTeamId:'8DVJD3J343',bundleId:'ai.aglit.desktop',baselineFingerprint:final.info.fingerprint};
  require('./package-customer-mac.cjs').validate(require('./customer-guest-archive.schema.json'),descriptor);
  writeJson(output,'privacy-receipt.json',privacy);
  writeJson(output,'customer-guest-baseline.json',descriptor);
  writeJson(output,'artifact-receipt.json',{kind:'aglit-customer-mac-native-guest-archive-receipt-v2',sourceCommit:value.sourceCommit,toolingSourceCommit:value.toolingSourceCommit,appPath:value.appPath,archive,sha256:held.sha256,bytes:held.bytes,baselineFingerprint:final.info.fingerprint,treeSha256:crypto.createHash('sha256').update(before).digest('hex'),published:false,installationVerified:false,configurationVerified:false});
  const directory=fs.openSync(output,'r');try{fs.fsyncSync(directory);}finally{fs.closeSync(directory);}
  held.assertCurrent();return{output,sha256:held.sha256,bytes:held.bytes,baselineFingerprint:final.info.fingerprint,published:false};
 }finally{held.close();}
}
module.exports={parse,packageArchive};
if(require.main===module){
 if(process.argv.length!==3||!path.isAbsolute(process.argv[2]))throw Error('One protected archive-only input required');
 native.original();const held=native.held(process.argv[2],16384);let value;
 try{value=parse(require('../vm/mac/customer-factory-qualification/build-contract.cjs').parse(held.bytes.toString('utf8')));held.assertCurrent();}finally{held.close();}
 void packageArchive(value).then(result=>console.log(JSON.stringify(result))).catch(()=>{console.error('Native archive-only guest stopped; private App and partials preserved, no publication or installation.');process.exitCode=1;});
}
