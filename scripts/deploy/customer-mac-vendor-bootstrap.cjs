'use strict';
// A sealed native producer bundle, rather than an untrusted JSON claim, owns
// this resource's compiler/source provenance. Only its two fixed public leaves
// are copied into the separately signed customer Host.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {customerMacPublisherRequirement:publisher,hasHardenedCodeDirectory}=require('./customer-mac-factory-bundle.cjs');
const repo=path.resolve(__dirname,'../..');
const resource='customer-vendor-bootstrap',manifestResource=resource+'.json';
const signatureResources=Object.freeze(['CodeDirectory','CodeRequirements','CodeResources','CodeSignature']);
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const fail=()=>{throw Error('Sealed original vendor bootstrap resources required');};
const stamp=s=>[s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');
function validate(rule,value){
 if(Object.hasOwn(rule,'const')&&value!==rule.const)fail();
 if(rule.type==='string'&&(typeof value!=='string'||rule.pattern&&!new RegExp(rule.pattern).test(value)))fail();
 if(rule.type==='integer'&&(!Number.isSafeInteger(value)||value<rule.minimum||value>rule.maximum))fail();
 if(rule.type==='object'){
  if(!value||typeof value!=='object'||Array.isArray(value)||rule.additionalProperties!==false||Object.keys(value).some(key=>!Object.hasOwn(rule.properties,key))||rule.required.some(key=>!Object.hasOwn(value,key)))fail();
  for(const [key,item]of Object.entries(value))validate(rule.properties[key],item);
 }
 return value;
}
function command(program,args,input){
 const value=spawnSync(program,args,{encoding:'utf8',stdio:[input===undefined?'ignore':'pipe','pipe','pipe'],...(input===undefined?{}:{input}),timeout:30000,maxBuffer:262144});
 if(value.error||value.signal||value.status!==0)fail();return value;
}
function directory(file){
 const before=fs.lstatSync(file,{bigint:true});
 if(!before.isDirectory()||before.isSymbolicLink()||![0n,BigInt(process.getuid())].includes(before.uid)||(before.mode&0o022n)||fs.realpathSync(file)!==file)fail();
 const identity=s=>[s.dev,s.ino,s.uid,s.gid,s.mode].join(':');
 return()=>{if(identity(fs.lstatSync(file,{bigint:true}))!==identity(before)||fs.realpathSync(file)!==file)fail();};
}
function held(file,maximum){
 const before=fs.lstatSync(file,{bigint:true});
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.uid!==BigInt(process.getuid())||(before.mode&0o022n)||before.size<1n||before.size>BigInt(maximum)||fs.realpathSync(file)!==file)fail();
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const data=Buffer.alloc(maximum+1);let at=0;
  while(at<data.length){const n=fs.readSync(fd,data,at,data.length-at,at);if(!n)break;at+=n;}
  const verify=()=>{if(stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(before)||stamp(fs.lstatSync(file,{bigint:true}))!==stamp(before)||fs.realpathSync(file)!==file)fail();};
  verify();if(at!==Number(before.size))fail();return{file,bytes:data.subarray(0,at),verify,close(){fs.closeSync(fd);}};
 }catch(error){fs.closeSync(fd);throw error;}
}
function prefix(bytes,expected){
 if(bytes.length<32||bytes.readUInt32LE(0)!==0xfeedfacf||bytes.readUInt32LE(4)!==16777228||bytes.readUInt32LE(8)!==0||bytes.readUInt32LE(12)!==2)fail();
 const count=bytes.readUInt32LE(16),size=bytes.readUInt32LE(20),normalized=Buffer.from(bytes);let at=32,signature,linkedit;
 if(!count||count>128||!size||size>1048576||32+size>bytes.length)fail();
 for(let i=0;i<count;i++){
  if(at+8>32+size)fail();const kind=bytes.readUInt32LE(at),length=bytes.readUInt32LE(at+4);
  if(length<8||length%8||at+length>32+size)fail();
  if(kind===0x1d){if(signature!==undefined||length!==16)fail();signature=bytes.readUInt32LE(at+8);const n=bytes.readUInt32LE(at+12);if(signature<32+size||signature+n!==bytes.length||n<12)fail();normalized.writeUInt32LE(0,at+12);}
  if(kind===0x19&&bytes.subarray(at+8,at+24).equals(Buffer.from('__LINKEDIT\0\0\0\0\0\0'))){if(linkedit||length!==72)fail();linkedit=true;normalized.writeBigUInt64LE(0n,at+32);normalized.writeBigUInt64LE(0n,at+48);}
  at+=length;
 }
 if(at!==32+size||signature===undefined||!linkedit||hash(normalized.subarray(0,signature))!==expected)fail();
}
function native(file,manifest){
 command('/usr/bin/codesign',['--verify','--strict','--all-architectures','-R',publisher,file]);
 const display=command('/usr/bin/codesign',['--display','--verbose=4',file]);
 if(!hasHardenedCodeDirectory(display.stderr)||!display.stderr.split('\n').includes('Identifier='+manifest.identifier)||!display.stderr.split('\n').includes('TeamIdentifier='+manifest.publisherTeamId)||command('/usr/bin/lipo',['-archs',file]).stdout.trim()!=='arm64')fail();
 const entitlements=command('/usr/bin/codesign',['--display','--entitlements',':-',file]).stdout;
 if(entitlements.trim()){
  const value=JSON.parse(command('/usr/bin/plutil',['-convert','json','-o','-','-'],entitlements).stdout);
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length)fail();
 }
}
function signingIgnore(root,original){
 const inherited=(original==null||original===''?[]:Array.isArray(original)?original:[original]).map(value=>{
  if(typeof value==='function')return value;
  if(typeof value==='string'||value instanceof RegExp){const re=typeof value==='string'?new RegExp(value):new RegExp(value.source,value.flags);return file=>{re.lastIndex=0;return re.test(file);};}
  fail();
 });
 const fixed=path.join(root,resource);
 return file=>path.resolve(file)===fixed||inherited.some(matches=>matches(file));
}
function admitCustomerMacVendorBootstrap(manifestPath){
 if(process.platform!=='darwin'||process.arch!=='arm64'||typeof manifestPath!=='string'||!path.isAbsolute(manifestPath)||path.resolve(manifestPath)!==manifestPath||/[\x00-\x1f\x7f]/.test(manifestPath))fail();
 const bundle=path.dirname(path.dirname(path.dirname(manifestPath))),contents=path.join(bundle,'Contents'),resources=path.join(contents,'Resources'),signature=path.join(contents,'_CodeSignature');
 if(path.basename(bundle)!=='AglitVendorBootstrap.bundle'||manifestPath!==path.join(resources,manifestResource))fail();
 const directories=[],files=[];let closed=false;
 try{
  for(let p=bundle;;p=path.dirname(p)){directories.push(directory(p));if(p===path.dirname(p))break;}
  for(const p of [contents,resources,signature])directories.push(directory(p));
  const entries=(p,names)=>{if(fs.readdirSync(p).sort().join(',')!==names.slice().sort().join(','))fail();};
  entries(bundle,['Contents']);entries(contents,['Info.plist','Resources','_CodeSignature']);entries(resources,[resource,manifestResource,'compilation-receipt.json']);entries(signature,signatureResources);
  for(const [p,max]of [[manifestPath,65536],[path.join(resources,resource),1048576],[path.join(resources,'compilation-receipt.json'),262144],[path.join(contents,'Info.plist'),16384],...signatureResources.map(leaf=>[path.join(signature,leaf),1048576])])files.push(held(p,max));
  for(const check of directories)check();for(const file of files)file.verify();
  command('/usr/bin/codesign',['--verify','--strict','--all-architectures','-R',publisher,bundle]);
  for(const check of directories)check();for(const file of files)file.verify();
  const [manifestFile,helper,compilationFile,infoFile]=files;
  const defs=require('../vm/mac/customer-vendor-bootstrap.schema.json').$defs;
  const manifest=validate(defs.nativeManifest,JSON.parse(manifestFile.bytes));
  const compilation=validate(defs.compilation,JSON.parse(compilationFile.bytes));
  if(helper.bytes.length!==manifest.bytes||hash(helper.bytes)!==manifest.sha256||hash(compilationFile.bytes)!==manifest.compilerReceiptSha256||compilation.sourceCommit!==manifest.sourceCommit||compilation.codePrefixSha256!==manifest.codePrefixSha256||Object.entries(manifest.sourceHashes).some(([key,digest])=>compilation.sourceHashes[key]!==digest)||compilation.target!==manifest.target)fail();
  for(const [relative,digest]of Object.entries(manifest.sourceHashes)){
   const source=held(path.join(repo,relative),1048576);files.push(source);if(hash(source.bytes)!==digest)fail();
  }
  const info=JSON.parse(command('/usr/bin/plutil',['-convert','json','-o','-',infoFile.file]).stdout);
  const expectedInfo={CFBundleIdentifier:manifest.identifier,CFBundlePackageType:'BNDL',CFBundleVersion:'1',CFBundleShortVersionString:'1.0.0',AglitSourceCommit:manifest.sourceCommit};
  if(Object.keys(info).sort().join(',')!==Object.keys(expectedInfo).sort().join(',')||Object.entries(expectedInfo).some(([key,value])=>info[key]!==value))fail();
  const verify=()=>{if(closed)fail();for(const check of directories)check();entries(bundle,['Contents']);entries(contents,['Info.plist','Resources','_CodeSignature']);entries(resources,[resource,manifestResource,'compilation-receipt.json']);entries(signature,signatureResources);for(const file of files)file.verify();};
  const assertSource=()=>{verify();command('/usr/bin/codesign',['--verify','--strict','--all-architectures','-R',publisher,bundle]);native(helper.file,manifest);prefix(helper.bytes,manifest.codePrefixSha256);verify();};
  assertSource();
  return{manifest,resources:[{from:helper.file,to:resource},{from:manifestFile.file,to:manifestResource}],assertSource,signingIgnore,
   verifyCopied(root){for(const [leaf,original]of [[resource,helper],[manifestResource,manifestFile]]){const copied=held(path.join(root,leaf),1048576);try{if(!copied.bytes.equals(original.bytes))fail();copied.verify();}finally{copied.close();}}native(path.join(root,resource),manifest);assertSource();},
   close(){closed=true;for(const file of files.splice(0))file.close();}};
 }catch(error){for(const file of files)file.close();throw error;}
}
module.exports={admitCustomerMacVendorBootstrap,resource,manifestResource};
