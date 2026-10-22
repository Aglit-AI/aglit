'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto'),{execFileSync}=require('node:child_process');
const {oauthProxyLibraryRelease,checkOAuthProxyExecutable}=require('../../../host-setup-shared/src/contracts/oauth-proxy-release.cjs');
const fail=()=>{throw Error('Pinned native OAuth resources required');};
const stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
const directory=file=>{const s=fs.lstatSync(file);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o022)||fs.realpathSync(file)!==file)fail();};
const held=(file,maximum)=>{
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==process.getuid()||s.nlink!==1||(s.mode&0o022)||s.size<1||s.size>maximum||fs.realpathSync(file)!==file)fail();
  const bytes=fs.readFileSync(fd),assertCurrent=()=>{if(stamp(fs.fstatSync(fd))!==stamp(s)||stamp(fs.lstatSync(file))!==stamp(s))fail();};
  assertCurrent();return{bytes,assertCurrent,close:()=>fs.closeSync(fd)};
 }catch(error){fs.closeSync(fd);throw error;}
};
/** Public software inputs only. Account material never enters packaging. */
function admitOAuthProxyResources(source){
 if(process.platform!=='darwin'||process.arch!=='arm64'||typeof source!=='string'||!path.isAbsolute(source)||path.resolve(source)!==source)fail();
 directory(source);
 const executable=held(path.join(source,'cli-proxy-api'),268435456);let license;
 try{
  license=held(path.join(source,'LICENSE'),65536);
  if(checkOAuthProxyExecutable(executable.bytes,'darwin-arm64')!=='vendor'||createHash('sha256').update(license.bytes).digest('hex')!==oauthProxyLibraryRelease.licenseSha256)fail();
 }catch(error){executable.close();license?.close();throw error;}
 const verifyInputs=()=>{directory(source);executable.assertCurrent();license.assertCurrent();};
 const verifyCopied=(resources,signed=false)=>{
  verifyInputs();directory(resources);const root=path.join(resources,'cli-proxy-api');directory(root);
  const copied=held(path.join(root,'cli-proxy-api'),268435456);let copiedLicense;
  try{
   copiedLicense=held(path.join(root,'LICENSE'),65536);
   const admission=checkOAuthProxyExecutable(copied.bytes,'darwin-arm64');
   if(!copiedLicense.bytes.equals(license.bytes))fail();
   if(signed||admission==='publisher-required')execFileSync('/usr/bin/codesign',['--verify','--strict','--all-architectures','-R',oauthProxyLibraryRelease.macPublisherRequirement,path.join(root,'cli-proxy-api')],{timeout:15000,stdio:'pipe'});
   copied.assertCurrent();copiedLicense.assertCurrent();verifyInputs();
  }finally{copied.close();copiedLicense?.close();}
 };
 return{extraResources:['cli-proxy-api','LICENSE'].map(name=>({from:path.join(source,name),to:'cli-proxy-api/'+name})),verifyInputs,verifyCopied,close:()=>{executable.close();license.close();}};
}
module.exports={admitOAuthProxyResources};
