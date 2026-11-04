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
const packageSchema=require('./customer-mac-package-guest-archive-input.schema.json');
function parsePackage(value){
 need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===packageSchema.required.slice().sort().join(','));
 for(const [key,rule]of Object.entries(packageSchema.properties)){
  const text=value[key];need(typeof text==='string'&&!/[\x00-\x1f\x7f]/.test(text)&&(!rule.const||text===rule.const)&&(!rule.enum||rule.enum.includes(text))&&(!rule.pattern||new RegExp(rule.pattern).test(text))&&(!rule.minLength||text.length>=rule.minLength)&&(!rule.maxLength||text.length<=rule.maxLength));
 }
 need(path.isAbsolute(value.buildReceipt)&&path.resolve(value.buildReceipt)===value.buildReceipt);
 return value;
}
function parseInput(value){return value?.kind===packageSchema.properties.kind.const?parsePackage(value):parse(value);}
async function packageReleaseArchive(input){
 native.assertNativeBuilder();const value=parsePackage(input);native.frozen(value.toolingSourceCommit);admitCanonicalQueues(native.repo);
 const saved=native.held(value.buildReceipt,32768);let archive,outputLock;
 try{
  const built=JSON.parse(saved.bytes),producer=path.dirname(path.dirname(value.buildReceipt));
  need(path.basename(value.buildReceipt)==='desktop-app-package.json'&&path.basename(path.dirname(value.buildReceipt))==='.deploy-state');
  native.directory(producer);
  need(built&&Object.keys(built).sort().join(',')==='assets,continuous,directory,platform,source,version,windowsSigningPolicy'
   &&built.platform==='mac'&&built.windowsSigningPolicy==='signed'&&typeof built.continuous==='boolean'&&/^[a-f0-9]{40}$/.test(built.source??''));
  const producerGit=(...args)=>native.command('/usr/bin/git',['-C',producer,...args]);
  const assertProducer=()=>need(producerGit('rev-parse','HEAD')===built.source&&!producerGit('status','--porcelain','--untracked-files=no'));
  assertProducer();native.command('/usr/bin/git',['-C',native.repo,'merge-base','--is-ancestor',built.source,value.toolingSourceCommit]);
  need(built.version===require('./package-release-version.cjs').packageVersion(producer,'desktop-app',built.source,built.continuous));
  need(typeof built.directory==='string'&&path.isAbsolute(built.directory)&&path.resolve(built.directory)===built.directory);
  const legacyOutput=/^release\/github-build-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/artifacts$/.test(path.relative(producer,built.directory));
  const allocated=legacyOutput?null:require('./package-output-allocation.cjs').releasedDirectory(built.directory,producer,built.source);
  if(allocated)need(allocated.allocation.packageName==='desktop-app');
  native.directory(built.directory);
  const release=require('./github-package-release.cjs'),names=release.assetNames(built.version,'mac','desktop-app');
  need(Array.isArray(built.assets)&&built.assets.length===names.length&&built.assets.every((row,index)=>row&&Object.keys(row).sort().join(',')==='name,sha256,size'&&row.name===names[index]&&Number.isSafeInteger(row.size)&&row.size>0&&/^[a-f0-9]{64}$/.test(row.sha256??'')));
  const gh=route=>JSON.parse(execFileSync('gh',['api',route],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:120000,maxBuffer:4*1024**2}));
  need(['ahead','identical'].includes(gh('repos/Aglit-AI/monorepo/compare/'+value.toolingSourceCommit+'...master').status));
  const repository=release.repository('desktop-app','mac',value.channel);
  need(gh('repos/'+repository).private===false);
  // No copying/rebuilding or caller-provided inspection receipt. The normal
  // publisher rechecks source, every archive member, native signature and DMG/ZIP equality.
  const inspected=release.inspect(built.directory,'desktop-app','mac',built.version,built.source,'signed');
  if(allocated){
   // Inspection owns its own input scope. After it closes, retain the original
   // output admission lock through public readback and descriptor production.
   outputLock=require('./package-output-use.cjs').lock(allocated.allocation.capsule);
   outputLock.assertHeld();
   const current=require('./package-output-allocation.cjs').releasedDirectory(built.directory,producer,built.source);
   need(current.allocation.id===allocated.allocation.id&&current.allocation.packageName==='desktop-app');
  }
  need(JSON.stringify(built.assets)===JSON.stringify(inspected.assets.map(({name,size,sha256})=>({name,size,sha256}))));
  const publication=release.publication(gh('repos/'+repository+'/releases/tags/'+release.releaseTag('desktop-app',built.version)),inspected);
  need(publication.published===true);
  const asset=inspected.assets.find(row=>row.name.endsWith('.zip')),file=path.join(built.directory,asset.name);
  archive=native.hashed(file,2147483648);need(archive.bytes===asset.size&&archive.sha256===asset.sha256);
  const marker='Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json';
  const script="import json,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1]) as z:\n i=z.getinfo(sys.argv[2]);assert 0<i.file_size<=1048576;print(z.read(i).decode('utf-8'))";
  const info=JSON.parse(native.command('/usr/bin/python3',['-I','-S','-c',script,file,marker],2*1024**2));
  const identity=require('../../packages/desktop-app/scripts/utils/build-info-fingerprint').computeBuildIdentity(info);
  need(info.gitCommit===built.source&&info.dirty===false&&!Object.hasOwn(info,'runtimeReleaseFeedUrl')&&info.version===built.version&&info.fingerprint===identity.fingerprint&&info.buildId===identity.buildId);
  const descriptor={kind:'aglit-customer-native-guest-archive-v2',platform:'darwin',arch:'arm64',sourceCommit:built.source,version:built.version,url:'https://github.com/'+repository+'/releases/download/'+release.releaseTag('desktop-app',built.version)+'/'+asset.name,bytes:archive.bytes,sha256:archive.sha256,publisherTeamId:'8DVJD3J343',bundleId:'ai.aglit.desktop',baselineFingerprint:info.fingerprint};
  require('./package-customer-mac.cjs').validate(require('./customer-guest-archive.schema.json'),descriptor);
  saved.assertCurrent();archive.assertCurrent();assertProducer();outputLock?.assertHeld();native.frozen(value.toolingSourceCommit);
  const central=path.join(os.userInfo().homedir,'.aglit-ai/pipelines/artifacts');native.directory(central);
  const output=path.join(central,'customer-package-guest-archive-'+value.outputId);need(!fs.existsSync(output));fs.mkdirSync(output,{mode:0o700});
  writeJson(output,'inspection-receipt.json',inspected);writeJson(output,'customer-guest-baseline.json',descriptor);
  writeJson(output,'artifact-receipt.json',{kind:'aglit-customer-mac-package-guest-archive-receipt-v1',sourceCommit:built.source,toolingSourceCommit:value.toolingSourceCommit,buildReceipt:value.buildReceipt,buildReceiptSha256:crypto.createHash('sha256').update(saved.bytes).digest('hex'),archive:file,sha256:archive.sha256,bytes:archive.bytes,baselineFingerprint:info.fingerprint,publicationUrl:publication.url,rebuilt:false,publishedByThisOperation:false,installationVerified:false});
  saved.assertCurrent();archive.assertCurrent();assertProducer();outputLock?.assertHeld();native.frozen(value.toolingSourceCommit);
  const directory=fs.openSync(output,'r');try{fs.fsyncSync(directory);}finally{fs.closeSync(directory);}
  return{output,sha256:archive.sha256,bytes:archive.bytes,baselineFingerprint:info.fingerprint,rebuilt:false,publishedByThisOperation:false};
 }finally{try{archive?.close();}finally{try{outputLock?.close();}finally{saved.close();}}}
}
async function packageArchive(input){
 if(input?.kind===packageSchema.properties.kind.const)return packageReleaseArchive(input);
 native.assertNativeBuilder();const value=parse(input);native.frozen(value.toolingSourceCommit);admitCanonicalQueues(native.repo);
 native.resources(value.appPath);native.publisher(value.appPath);
 native.command('/usr/bin/codesign',['--verify','--deep','--strict','-R','=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',value.appPath]);
 need(native.command('/usr/libexec/PlistBuddy',['-c','Print :CFBundleIdentifier',path.join(value.appPath,'Contents/Info.plist')])==='ai.aglit.desktop');
 const version=native.command('/usr/libexec/PlistBuddy',['-c','Print :CFBundleShortVersionString',path.join(value.appPath,'Contents/Info.plist')]);
 need(version===require('../../packages/desktop-app/package.json').version);
 const admitted=native.buildArchiveInfo(value.appPath,value.sourceCommit),before=nativeGuestTree(value.appPath,value.sourceCommit);
 const central=path.join(os.userInfo().homedir,'.aglit-ai/pipelines/artifacts');native.directory(central);
 const output=path.join(central,'customer-native-guest-archive-'+value.outputId);need(!fs.existsSync(output));fs.mkdirSync(output,{mode:0o700});
 const archive=path.join(output,path.posix.basename(new URL(value.url).pathname));
 native.command('/usr/bin/ditto',['-c','-k','--norsrc','--noextattr','--noqtn','--keepParent',value.appPath,archive],1048576,900000);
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
module.exports={parse,parsePackage,packageArchive,packageReleaseArchive};
if(require.main===module){
 if(process.argv.length!==3||!path.isAbsolute(process.argv[2]))throw Error('One protected archive-only input required');
 native.assertNativeBuilder();const held=native.held(process.argv[2],16384);let value;
 try{value=parseInput(require('../vm/mac/customer-factory-qualification/build-contract.cjs').parse(held.bytes.toString('utf8')));held.assertCurrent();}finally{held.close();}
 void packageArchive(value).then(result=>console.log(JSON.stringify(result))).catch(()=>{console.error('Native archive-only guest stopped; private App and partials preserved, no publication or installation.');process.exitCode=1;});
}
